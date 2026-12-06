# Telegram bot: architecture and decisions

The bot gives the barcode reader a Telegram UI. A user sends a photo, and the bot replies with an Excel file of the decoded codes. A user can also upload an Excel file: the bot then looks up each code in its SN column, and the result file holds the matching rows. This document explains how it is built and why. For setup, see the README's [Telegram bot](../README.md#telegram-bot) section.

## Overview

```
Telegram ──POST /webhook──▶ bot/http.ts ──▶ bot/handler.ts ──▶ Bot API (getFile, download)
             (secret header)    200 at once     whitelist, routing        │
                                                      │                   ▼
                                                      │          bot/image.ts (sharp → RGBA)
                                                      │                   │
                                                      │          src/decode.ts (same passes as the web UI)
                                                      ▼
                          bot/spreadsheet.ts (matchCodes → result .xlsx) + bot/format.ts (caption)
                                                      │
                                                      ▼
                                       sendDocument (sn-YYYYMMDD-HHMM.xlsx)

Excel lookup (per user):

  .xlsx/.xls/.csv document ──▶ bot/spreadsheet.ts (validate, index by SN) ──▶ bot/catalog-store.ts (volume)
  photo ──▶ decode ──▶ matchCodes (catalog or none) ──▶ .xlsx ──▶ sendDocument
  album ──▶ bot/album.ts (wait for all parts) ──▶ decode each ──▶ matchCodes ──▶ one .xlsx ──▶ sendDocument
```

| File | Role |
|---|---|
| `bot/server.ts` | Entry point. Loads config, wires the modules, listens, and shuts down gracefully. |
| `bot/config.ts` | Reads and validates env vars. Throws a typed `ConfigError`. |
| `bot/http.ts` | `POST /webhook` (secret check, body limit, dedup) and `GET /health`. |
| `bot/handler.ts` | `createBot`: access check, commands, the upload button, spreadsheet uploads, single photos and albums. |
| `bot/spreadsheet.ts` | Spreadsheet → `Catalog` indexed by SN; decoded codes → catalog matches (`matchCodes`); result rows → .xlsx (`buildResultWorkbook`). SheetJS. Throws a typed `SpreadsheetError`. |
| `bot/catalog-store.ts` | Each user's uploaded file on disk, plus a parsed in-memory cache. Throws a typed `CatalogStoreError`. |
| `bot/album.ts` | Collects the photos of an album (media group) into one batch. |
| `bot/telegram.ts` | Minimal typed Bot API client. Throws a typed `TelegramApiError`. |
| `bot/image.ts` | Image bytes → RGBA `Img` via sharp. Throws a typed `UnsupportedImageError`. |
| `bot/format.ts` | Ukrainian reply texts and result-file captions, HTML escaping. |
| `bot/queue.ts` | Runs decodes and spreadsheet parsing one at a time. |
| `src/zxing-node.ts` | zxing wasm setup for Node, shared with `scripts/test-samples.ts`. |
| `scripts/set-webhook.ts` | Registers the webhook URL, secret, command menu and the bot's descriptions. |

## Decisions

### Webhook, not long polling
**Decision:** Telegram pushes updates to `POST /webhook`. The bot never polls.
**Why:** The goal is to avoid paying for a backend that runs all the time. With a webhook the service is idle between messages, so the host can stop it. Long polling keeps an open outbound request to Telegram at all times, so the service would never count as idle.

### Hosting: Railway Serverless, not Cloudflare Workers
**Decision:** Deploy the bot as a Node service on Railway with **Serverless** (app sleeping) enabled.
**Why:** Both platforms can run on demand, but the decoder is heavy. Deep scan measured 1.0–1.9 s of CPU per 1280 px photo; quick mode took 30–360 ms.

| | Cloudflare Workers | Railway Serverless |
|---|---|---|
| Plan needed | Paid, $5/mo minimum. The free plan allows 10 ms CPU per request | Hobby, $5/mo minimum, includes $5 of usage |
| Memory | 128 MB per isolate. A 12 MP photo alone is 48 MB as RGBA, before the resized and enhanced copies and the wasm heap | Plenty for one image at a time |
| Image decoding | No canvas or native libraries: pure-JS JPEG decoding and manual EXIF handling | sharp (native libvips) with EXIF auto-rotate |
| Code reuse | Needs Workers-specific wasm loading | Same Node path as `scripts/test-samples.ts` |
| First message after idle | No delay | A few seconds of cold start (see below) |

The costs are about the same. On Workers we would have to downscale images to fit in memory, and that hurts accuracy: the scanline pass samples the *original* pixels to read small barcodes. Railway runs the existing code unchanged.

**Trade-off accepted:** after a period of no traffic the service sleeps, and the first message wakes it. That message is answered a few seconds late. The first request to a sleeping service can even get a 502; Telegram then redelivers the update, so it is still answered, only later.

**Keep it able to sleep:** Railway sleeps a service only when it sends **no outbound traffic** for several minutes. Do not add polling, database connections, telemetry or uptime pingers, or the service will never sleep and will be billed all the time.

### Reply 200 first, decode in the background
**Decision:** `POST /webhook` answers `200` as soon as the update is validated, then processes it.
**Why:** A decode takes seconds. Telegram redelivers an update when its webhook call is slow or fails, which would produce duplicate replies. Updates are also deduplicated by `update_id` (last 1000, in memory). Losing that memory on sleep is harmless, because Telegram does not redeliver an update that was already acknowledged.

### One decode at a time
**Decision:** Decodes run through a serial queue (`bot/queue.ts`). `setWebhook` uses `max_connections: 1`.
**Why:** Decoding is CPU-bound on one thread, so running images in parallel would not finish sooner. It would multiply peak memory, because each image holds several full-size buffers. One at a time keeps memory use flat on a small instance.

### Access: whitelist of Telegram user IDs
**Decision:** `ALLOWED_USER_IDS` holds a list of numeric user IDs. Everyone else gets a refusal that shows their own ID. The bot ignores group chats.
**Why:** The bot is for a known team, and every decode costs CPU time. User IDs never change, unlike `@usernames`. Showing a refused user their ID makes adding them easy: they send it to the admin, who adds it to the variable and redeploys. Group chats are ignored so the bot does not reply to other people's photos.

### Webhook secret
**Decision:** `setWebhook` registers a `secret_token`. The server rejects any call without the matching `X-Telegram-Bot-Api-Secret-Token` header, comparing it in constant time.
**Why:** The webhook URL is public. Without the secret, anyone could post fake updates and make the bot decode arbitrary images.

### Image input: sharp, capped at 4096 px
**Decision:** `bot/image.ts` decodes images with sharp and applies EXIF rotation. Images whose longest side is over 4096 px are scaled down. Input is limited to 100 MP.
**Why:**
- sharp is much faster than pure-JS decoders and supports JPEG, PNG, WebP, TIFF and GIF.
- EXIF rotation matches what the browser does for the web UI.
- The 4096 px cap leaves 12 MP phone photos (4032×3024) untouched, because the scanline pass needs their full resolution, while 48 MP images and huge scans cannot exhaust memory.
- The pixel limit rejects decompression bombs.

HEIC is not supported by sharp's prebuilt binaries. iPhone users should send HEIC pictures as a normal photo, which Telegram converts to JPEG.

### Photo vs file
**Decision:** For a photo the bot takes the largest size Telegram offers. For an image sent as a file it uses the original.
**Why:** Telegram compresses photos to about 1280 px, which loses the detail small barcodes need (see the README notes). The help and "nothing found" texts therefore suggest sending images as files. The Bot API downloads files only up to 20 MB; larger files get a clear reply instead of an error.

### Deep scan always on
**Decision:** The bot always runs every decode pass (`deep: true`).
**Why:** A chat reply is not interactive, so a second of extra work is barely noticed. It finds more codes in photos with several labels, and the user cannot retry with a "deep" toggle the way they can in the web UI.

### No bot framework; minimal Bot API client
**Decision:** `bot/telegram.ts` wraps the 13 Bot API methods the bot uses over `fetch`, with types for only the fields it reads. `sendDocument` posts `multipart/form-data` built with the global `FormData`; every other method posts JSON.
**Why:** A framework (grammY, Telegraf) would add a dependency and its own update model for very little gain at this size. A small client is easy to read and to fake in tests.

### Runtime: `node --import tsx`, no build step
**Decision:** Production runs the TypeScript directly with `node --import tsx bot/server.ts`, so `tsx` is a runtime dependency.
**Why:** The bot imports the decoder from `src/`, which uses extensionless imports (bundler module resolution, as in the Vite build), and plain Node ESM cannot load those. tsx handles that without a bundler, and the source runs exactly as it does in tests. The extra startup time is small next to the cold start.

### Railway configuration in the dashboard, not in a file
**Decision:** There is no `railway.json` or `.railway/railway.ts`. The start command, health check and Serverless are set in the service settings.
**Why:**
- `railway.json` / `railway.toml` (Config as Code) is deprecated, and new services cannot use it.
- Its replacement, Infrastructure as Code (`.railway/railway.ts`), does not document a Serverless or restart-policy setting, so Serverless has to be set in the dashboard anyway.
- Putting part of the configuration in a file and part in the dashboard would make the file misleading.

`npm start` holds the start command in the repo.

### First visit: description above the Start button
**Decision:** `npm run bot:webhook` also sets:
- the bot's **description**: the text in an empty chat, above Telegram's Start button;
- the **short description**: shown on the profile and with shared links.

Both texts are in `bot/format.ts` and explain how to use the bot. The reply to `/start` carries the «📤 Завантажити Excel» keyboard, like every other reply.

**Why:** The Bot API does not let a bot message a user who has not started it, so the bot cannot greet a new user on its own. The description is the only text a new user sees before tapping Start. Users never type `/start`: Telegram's Start button sends it for them.

The texts live in the repo, not in @BotFather, so they are versioned with the code and stay in step with the button's name.

## Excel lookup

A user uploads a spreadsheet with an `SN` column. After that, the result file of every photo and album holds, for each decoded code, every row whose SN equals it, or the code alone when no row does. Without an uploaded file, the result file has just the decoded codes in an `SN` column (see [Every result is an Excel file](#every-result-is-an-excel-file)).

### One file per user
**Decision:** Each Telegram user has their own file. A new upload replaces only that user's file.
**Why:** Users work with different stock lists. A shared file would let one user's upload silently change what everyone else finds.

### Upload button: a reply keyboard, and any spreadsheet is accepted
**Decision:** Every reply carries a persistent reply keyboard with one button, «📤 Завантажити Excel». Tapping it shows the format rules and the current file: name, row count, and upload time in Kyiv time. Any `.xlsx`, `.xls` or `.csv` document is taken as an upload, whether or not the button was tapped first.
**Why:**
- A Telegram button cannot open a file picker. It can only send its text, so the button explains what to do and shows the status.
- Accepting a spreadsheet at any time means the bot keeps no "waiting for a file" state. Such state would be lost when the service sleeps, and a user who sends the file without tapping the button would otherwise be refused.
- The keyboard is attached to every reply, so users who never send `/start` again still get it.

The format is taken from the file extension. The MIME type is used only when the name has no extension, because Windows labels `.csv` files as `application/vnd.ms-excel`.

### Validation and matching rules
**Decision:**
- The first sheet is used. The first row of its used range is the header row, and one header must be `SN`, ignoring case and surrounding spaces.
- Every later non-empty row is a data row. A file without an SN column, or without data rows, is rejected, and the previous file stays in use.
- A decoded code matches an SN when they are equal after trimming spaces and ignoring case. There are no partial matches.
- If an SN appears in several rows, all of them are returned. The upload confirmation reports how many SNs repeat and how many rows have no SN.

**Why:**
- Exact matching never returns a wrong device.
- Repeated SNs are shown, not hidden, so the user notices data problems.
- Rows are matched against the SN only. The other codes on a label (MAC, EAN) are not found, and they appear in the result file as rows with only their SN, after the matched rows.

Details that keep matching reliable:
- A numeric SN cell is matched by its full integer value. Excel may display `241118055490` as `2.41E+11`.
- CSV values are read as text, so leading zeros survive: `00123` stays `00123`.
- CSV is decoded as UTF-8. If the bytes are not valid UTF-8, they are decoded as Windows-1251, which Excel on Ukrainian Windows uses for plain "CSV".

### Library: SheetJS from its CDN
**Decision:** `xlsx` (SheetJS) 0.20.3, installed from `https://cdn.sheetjs.com`, not from the npm registry. The Windows code page tables (`xlsx/dist/cpexcel.full.mjs`) are loaded for legacy `.xls` files.
**Why:**
- SheetJS is the only maintained JavaScript library that reads `.xlsx`, legacy `.xls` and `.csv`, and also writes `.xlsx`. exceljs, for example, cannot read `.xls`.
- SheetJS stopped publishing to npm at 0.18.5, and that version has known vulnerabilities (prototype pollution, ReDoS). Fixed versions are published only on the SheetJS CDN.

To upgrade, install the new tarball URL from the [SheetJS docs](https://docs.sheetjs.com/docs/getting-started/installation/nodejs).

### Storage: files on a Railway volume
**Decision:**
- Uploaded files are kept on disk, byte for byte as the user sent them: `<userId>-<uploadedAtMs>.<ext>`.
- A metadata file `<userId>.json` holds the original name, format and upload time, and points at the current file.
- The directory is `UPLOADS_DIR` if set. Otherwise it is `uploads/` on the Railway volume (`RAILWAY_VOLUME_MOUNT_PATH`, set by Railway when a volume is attached). Locally it is `./uploads`, which is git-ignored.

**Why:**
- A volume keeps the files across redeploys and sleep, with no external service.
- A database or object storage would add a dependency and a credential. A database connection held open would also stop Railway Serverless from putting the service to sleep (see above).
- Keeping the original bytes means the file can be re-parsed after a parser change.

**Replacing a file is atomic:**
1. The new file is written under a new name, via a temporary file and a rename.
2. The metadata is then renamed into place. That rename is the commit.
3. Only then is the old file deleted.

A crash at any point leaves either the old file or the new one in use, never a half-written file.

**Cache:** The parsed catalog is cached in memory per user. After a cold start it is parsed again from disk on first use.

**Railway volume caveats:**
- A service can have one volume.
- Volumes are mounted at runtime, not during the build.
- Redeploying a service with a volume has a short downtime, because Railway does not run two deployments on one volume. Telegram redelivers updates that arrive meanwhile.

### Every result is an Excel file
**Decision:** Every photo and every album is answered with one `.xlsx` document, named `sn-YYYYMMDD-HHMM.xlsx` in Kyiv time, whether or not the user has uploaded a file. Its caption is a short summary. The bot no longer lists codes or rows as chat text.
- **Rows:** one per code read from a photo. A code that matches the uploaded file gets every matching row in full (several if its SN repeats). A code not in the file, or any code when no file is uploaded, gets a row with only its SN. On each photo, the matched rows come first, then the codes not in the file, each group in the order the decoder returned them. A code read twice on one photo is listed once.
- **Columns:**
  - With an uploaded file: its SN column first, then its other columns in the file's order. Cell types (numbers, dates) are kept.
  - Without one: a single `SN` column.
  - Albums add «Фото №» last. A single photo does not, since it would always be 1.
- **SN text:** a code that has no catalog row is written as text, so leading zeros survive.
- **Caption:** how many codes were read; with a file, how many rows were found and how many codes are not in it; for an album, the photo count and which photos had no codes or failed. Without an uploaded file, the caption ends with the note that no file is uploaded. That note used to be a separate message before the reply.
- **No file when nothing was read:** if no code is read from the photo, or from any photo of an album, the bot replies with a text and tips instead of a file. If a single photo cannot be processed (too large, unsupported, an error), the bot replies with that error as before.

**Why:**
- Users copy the codes into other systems. A file they can open, filter and paste from is what they need, and it is the same whether or not a file is uploaded.
- Writing unmatched codes into the file means it always lists everything that was read, so nothing on a label is silently dropped. Matched rows come first, so the useful rows are on top.
- A caption keeps the reply to one message per photo or album. Telegram allows 1024 characters in a caption. This one holds only counts and at most 10 photo numbers, so it always fits.
- An empty file carries no information. A text that says nothing was read, with shooting tips, is more useful.

**Trade-off accepted:** the chat no longer shows the codes as tap-to-copy text; the user has to open the file to see them.

**Deploying:** the bot's description (the first-visit text) changed too, so run `npm run bot:webhook` again after deploying.

### Albums: wait for all photos, reply with one .xlsx
**Decision:**
- Telegram delivers an album as separate updates that share a `media_group_id`. `bot/album.ts` collects them until no new photo has arrived for 1.5 s, then processes the album as one batch.
- Photos are numbered in message order, which is the order Telegram shows.
- The bot replies with one `.xlsx` for the whole album, laid out as in [Every result is an Excel file](#every-result-is-an-excel-file), with «Фото №» as the last column. A catalog row is repeated once for every photo it was found on.
- Photos that could not be processed, or had no codes, are named in the caption by number.
- Photos sent one at a time are not grouped. Each one gets its own file.

**Why:**
- Telegram marks neither the first nor the last part of an album, so a quiet period is the only way to know it is complete. Albums arrive within a fraction of a second, so 1.5 s is safe and barely noticeable.
- Grouping separate sends too would delay every single-photo reply.
- The «Фото №» column shows which photo produced each row.

**Shutdown:** On shutdown, albums still waiting for photos are processed at once, within the existing grace period.

### /stop: confirm, then delete the file and hide the keyboard
**Decision:** `/stop` is listed in the command menu. It replies with a question and two inline buttons, «Так, зупинити» and «Скасувати».
- **Confirm:** deletes the user's uploaded Excel file, deletes the question, and sends a goodbye message that removes the reply keyboard.
- **Cancel:** edits the question to say "cancelled", which also removes the buttons.
- `/start` brings the keyboard back. So does any later reply, since every reply carries it.

**Why:**
- Deleting the file cannot be undone, so one accidental tap in the menu must not do it.
- Inline buttons keep the confirmation stateless. The choice comes back in the button press (`callback_data`), so the bot does not have to remember that it asked, which it would forget when the service sleeps.
- A reply keyboard can only be removed by sending a new message, so the goodbye is a new message, not an edit.

Every button press is acknowledged with `answerCallbackQuery` first, or the user's client keeps showing a spinner on the button. Presses from users outside the whitelist are acknowledged and ignored.

### Blocking the bot deletes the user's file
**Decision:** When a user blocks the bot (Telegram's "Stop bot" / "Block"), Telegram sends a `my_chat_member` update in which the bot's status becomes `kicked`. The bot then deletes that user's uploaded file. It sends no reply, since it cannot message a user who blocked it. Unblocking restores nothing, so the user has to upload again.
**Why:** A user who blocks the bot has stopped using it, so their stock data should not stay on the server.

**Webhook updates:** `setWebhook` now subscribes to `message`, `callback_query` and `my_chat_member`. Telegram sends only the update types listed in `allowed_updates`, so the webhook must be registered again (`npm run bot:webhook`) after deploying this.

**Store:** `CatalogStore.remove` deletes the metadata first, then the data files. An interrupted removal leaves no catalog, never metadata pointing at a missing file.

### Parsing shares the decode queue
**Decision:** Spreadsheet parsing, on upload and when a stored file is re-read after a restart, runs through the same serial queue as decoding.
**Why:** Parsing a large workbook is CPU-bound and holds the whole file in memory, like decoding an image. One job at a time keeps peak memory flat.

## Testing

- `npm run test:bot` runs the `node:test` suites in `bot/*.test.ts`:
  - config validation
  - captions and the bot descriptions
  - handler routing with a fake Telegram client: uploads, single photos, albums, result files with and without an uploaded file, `/stop` with its buttons, and the user blocking the bot
  - spreadsheet parsing (xlsx, xls, UTF-8 and Windows-1251 CSV), SN matching (`matchCodes`), and the result workbook with and without a catalog
  - the file-based catalog store, in a temporary directory
  - album collection
  - the Telegram client's JSON and multipart requests
  - the HTTP listener on a real local socket
  - the queue
  - the 3 sample photos through the real sharp → decoder path
- `npm test` decodes the sample photos through the original jpeg-js path.

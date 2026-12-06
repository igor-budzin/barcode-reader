# Barcode Reader

Finds and decodes barcodes in still images (photos, scans, screenshots) entirely in the browser. Images are never uploaded.

- Reads 1D codes (Code 128, Code 39/93, EAN/UPC, ITF, Codabar, DataBar) and 2D codes (QR, DataMatrix, PDF417, Aztec) via [zxing-wasm](https://github.com/Sec-ant/zxing-wasm).
- Multiple barcodes per image, any rotation, and the EXIF orientation of phone photos.
- Input: file picker (several files at once), drag & drop, paste from the clipboard (Ctrl+V).
- Output: each barcode outlined on the image, with format, text and a Copy button. **Copy all** and **Export CSV** cover the whole batch.
- The interface is in Ukrainian. UI strings live in `index.html`, `src/ui.ts` and `src/main.ts`.
- Also available as a [Telegram bot](#telegram-bot): send it a photo and it replies with an Excel file of the codes. The bot decodes on the server. Upload an Excel file to the bot, and it looks up the codes in the file's SN column.

## Usage

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # static site in dist/; host it on any static server
npm run preview      # serve dist/ locally
npm test             # decode imgs/*.jpg in Node and print results
npm test -- a.jpg    # decode specific JPEG files
npm run test:bot     # Telegram bot unit tests (node:test)
npm run bot          # run the Telegram bot locally (reads .env)
npm run make:test-catalogs  # regenerate the test spreadsheets in imgs/excel/
```

`dist/` is plain static files. The decoder's `.wasm` is bundled and served from the same origin, so no CDN is needed. Serve it over HTTP(S), because module workers do not load from `file://`.

## How decoding works

Decoding runs in a Web Worker (`src/decoder.worker.ts`). Each image goes through the passes in `src/decode.ts`:

| Pass | What it does |
|---|---|
| `default`, `global-histogram`, `fixed-threshold` | zxing on the image (≤2000 px) with each binarizer |
| `enhanced` | zxing after auto-levels and a light sharpen (dim photos, glare) |
| `scanline` | `src/scanline.ts`: locates 1D barcode regions from gradient coherence, samples a profile across the bars at full resolution (averaging along the bars), sharpens and thresholds it, and decodes a clean synthetic image. This pass reads small, blurry, compressed barcodes that zxing alone misses. |
| `upscaled`, `tiles` | zxing on an upscaled copy, and on overlapping 2×2 upscaled tiles |

**Deep scan** (on by default) runs all passes and merges the results, which finds more codes in multi-barcode photos. With it off, decoding stops at the first pass that finds something, which is faster.

For checksum-less formats (Code 39, ITF, Codabar), the scanline pass only reports a code once two independent samples agree. This avoids false positives.

## Telegram bot

Users send the bot a photo, an image file, or an album of several photos. The bot always replies with an `.xlsx` file (`sn-YYYYMMDD-HHMM.xlsx`) that has one row per code read, with a short summary as its caption. Albums get one file for all their photos, with an extra «Фото №» column. If no code is read at all, the bot replies with a text instead.
- **Without an uploaded Excel file**, the result file has only the `SN` column (plus «Фото №» for albums). The caption says that no file is uploaded.
- **Excel lookup:** tap «📤 Завантажити Excel» and send an `.xlsx`, `.xls` or `.csv` file whose first row has an `SN` column. Each user has their own file, and a new upload replaces it. After that, the result file has the uploaded file's columns, SN first:
  - a code found in the SN column gets its full row (every row, if the SN repeats);
  - a code not in it gets a row with only its SN filled.
- **/stop** asks for confirmation with buttons, then deletes the user's Excel file and hides the upload button. `/start` brings the button back. Blocking the bot in Telegram also deletes the user's file.
- It runs the same decoder as the web UI (all passes, deep scan on), on the server.
- Only whitelisted Telegram users can use it. Anyone else is told their user ID, so they can ask for access.
- The bot code is in `bot/`. For the architecture and the reasons behind each choice (webhook, Railway Serverless vs Cloudflare Workers, sharp, access control), see [docs/telegram-bot.md](docs/telegram-bot.md).

The bot is a webhook server. It does nothing until Telegram sends it a message, so Railway can put it to sleep when idle, and you pay only for the time it runs.

### Configuration

| Variable | Required | Meaning |
|---|---|---|
| `BOT_TOKEN` | yes | Token from [@BotFather](https://t.me/BotFather) |
| `WEBHOOK_SECRET` | yes | 16–256 random chars (`A-Z a-z 0-9 _ -`). Telegram sends it with every update, and the server rejects calls without it. Generate one: `node -e "console.log(crypto.randomBytes(32).toString('base64url'))"` |
| `ALLOWED_USER_IDS` | yes | Comma-separated numeric Telegram user IDs |
| `PORT` | no | HTTP port, default `3000` (Railway sets it) |
| `UPLOADS_DIR` | no | Where uploaded Excel files are kept. Default: `uploads/` on the Railway volume if one is attached (`RAILWAY_VOLUME_MOUNT_PATH`), else `./uploads` |

For local runs, copy `.env.example` to `.env`. `.env` is git-ignored.

### Run locally

```sh
npm run bot                                   # http://localhost:3000
cloudflared tunnel --url http://localhost:3000   # or any HTTPS tunnel
npm run bot:webhook -- https://<tunnel-host>  # point Telegram at the tunnel
```

### Deploy to Railway

1. Create a service from this repository.
2. In **Variables**, set `BOT_TOKEN`, `WEBHOOK_SECRET` and `ALLOWED_USER_IDS`.
3. In **Settings**:
   - **Custom Start Command:** `npm start`. Set it explicitly: otherwise the builder may treat this Vite project as a static site.
   - **Healthcheck Path:** `/health`
   - **Serverless:** on. The service sleeps when idle and wakes on the next webhook call.
   - **Networking → Generate Domain**, to get a public HTTPS URL.
   - **Volume:** right-click the service (or ⌘K → *Add Volume*) and attach a volume with mount path `/data`. Uploaded Excel files are kept in `/data/uploads`. Without a volume they are lost on every redeploy.
4. Deploy. Then register the webhook once from your machine, with the same `BOT_TOKEN` and `WEBHOOK_SECRET` in `.env`:
   ```sh
   npm run bot:webhook -- https://<service>.up.railway.app
   npm run bot:webhook -- --info     # check: pending updates, last error
   ```
   This also sets the bot's command menu and its description, the text a new user sees above the **Start** button. Repeat it if the domain, the secret, those texts or the subscribed update types change.

**Add a user:** ask them to message the bot. It replies with their ID. Add that ID to `ALLOWED_USER_IDS`; Railway redeploys automatically.

**Cold start:** the first message after the service has been idle wakes it, and takes a few seconds longer to answer.

## Notes

- `imgs/excel/` holds test spreadsheets for the bot's Excel lookup, generated by `scripts/make-test-catalogs.ts`. `test-catalog.xlsx`, `.xls` and `.csv` contain the same 22 rows, laid out like `imgs/Облік.xlsx`, with the SN of every sample photo. They also hold one duplicated SN (`NY3VKG405067`), one SN with leading zeros, and one row without an SN. `test-no-sn.xlsx` and `test-empty.xlsx` must be rejected on upload.
- `imgs/` holds the sample photos. Expected results: `803AF4A935B0` + `NY3VKG400169` (switch label), `YL0440166241117822` (battery), `24111805549` (power supply).
- The S/N barcode on the FiberHome label encodes only `NY3VKG400169`, not the full printed S/N.
- HEIC photos open only in Safari. Convert them to JPEG for other browsers.
- Messenger-compressed photos lose detail. Originals decode more reliably.

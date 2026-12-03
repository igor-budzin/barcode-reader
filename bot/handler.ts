/**
 * Routes Telegram updates: access check, commands, spreadsheet uploads,
 * single photos and albums, the /stop confirmation buttons, and the user
 * blocking the bot.
 *
 * Dependencies are injected so tests can run the routing with a fake
 * Telegram client, decoder and catalog store.
 */
import type { Found } from "../src/decode";
import { createAlbumCollector } from "./album";
import type { CatalogStore, StoredCatalog } from "./catalog-store";
import {
  ERROR_TEXT,
  HELP_TEXT,
  NOT_AN_IMAGE_TEXT,
  NO_CATALOG_WARNING,
  STOP_CANCELLED_TEXT,
  STOP_CANCEL_BUTTON_TEXT,
  STOP_CONFIRM_BUTTON_TEXT,
  TOO_LARGE_TEXT,
  UNSUPPORTED_IMAGE_TEXT,
  UPLOAD_BUTTON_TEXT,
  UPLOAD_ERROR_TEXT,
  accessDeniedText,
  albumCaption,
  albumNotInCatalogText,
  formatCatalogRows,
  formatResults,
  notInCatalogText,
  spreadsheetErrorText,
  stopConfirmText,
  stoppedText,
  uploadPromptText,
  uploadedText,
  type AlbumPhotoResult,
} from "./format";
import { UnsupportedImageError } from "./image";
import {
  type Catalog,
  type CatalogRow,
  type PhotoMatch,
  type SpreadsheetFormat,
  SpreadsheetError,
  XLSX_MIME,
  buildMatchesWorkbook,
  findRows,
  spreadsheetFormat,
} from "./spreadsheet";
import {
  MAX_DOWNLOAD_BYTES,
  type InlineKeyboardMarkup,
  type ReplyKeyboardMarkup,
  type ReplyMarkup,
  type TelegramClient,
  type TgCallbackQuery,
  type TgChatMemberUpdated,
  type TgMessage,
  type TgUpdate,
} from "./telegram";

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface HandlerDeps {
  readonly telegram: TelegramClient;
  readonly allowedUserIds: ReadonlySet<number>;
  /** Decodes image bytes into barcodes. May throw `UnsupportedImageError`. */
  readonly decode: (bytes: Uint8Array) => Promise<readonly Found[]>;
  /** Parses an uploaded spreadsheet. May throw `SpreadsheetError`. */
  readonly parseSpreadsheet: (bytes: Uint8Array, format: SpreadsheetFormat) => Promise<Catalog>;
  /** Each user's uploaded spreadsheet. */
  readonly catalogs: CatalogStore;
  readonly log: Logger;
  /** How long an album waits for its next photo before it is processed. */
  readonly albumQuietMs?: number;
  readonly now?: () => Date;
}

export interface Bot {
  /** Handles one update. Never rejects for expected failures; those are answered in the chat. */
  handleUpdate(update: TgUpdate): Promise<void>;
  /** Processes albums still waiting for more photos, and waits for them. Used on shutdown. */
  idle(): Promise<void>;
}

/**
 * Telegram sends an album's photos within a fraction of a second of each
 * other; 1.5 s of silence means the album is complete without making the
 * user wait noticeably.
 */
export const DEFAULT_ALBUM_QUIET_MS = 1500;

/** Kept under the chat input for every reply, so the upload button is always one tap away. */
export const MAIN_KEYBOARD: ReplyKeyboardMarkup = {
  keyboard: [[{ text: UPLOAD_BUTTON_TEXT }]],
  resize_keyboard: true,
  is_persistent: true,
};

/** `/stop`, also in the `/stop@BotName` form that command menus can send. */
const STOP_COMMAND = /^\/stop(@\w+)?$/;

/** `callback_data` of the /stop confirmation buttons. */
export const STOP_CONFIRM_DATA = "stop:confirm";
export const STOP_CANCEL_DATA = "stop:cancel";

const STOP_CONFIRM_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: STOP_CONFIRM_BUTTON_TEXT, callback_data: STOP_CONFIRM_DATA },
      { text: STOP_CANCEL_BUTTON_TEXT, callback_data: STOP_CANCEL_DATA },
    ],
  ],
};

/** The image a message carries, if any. */
type ImageSource =
  | { readonly kind: "image"; readonly fileId: string; readonly size: number | undefined }
  | { readonly kind: "not-image" }
  | { readonly kind: "none" };

interface AlbumItem {
  readonly chatId: number;
  readonly userId: number;
  readonly messageId: number;
  readonly fileId: string;
  readonly size: number | undefined;
}

/** What processing one photo produced; `failed` carries the reply for that photo. */
type PhotoOutcome =
  | { readonly kind: "decoded"; readonly results: readonly Found[] }
  | { readonly kind: "failed"; readonly text: string };

/** Replies to a message; the main keyboard is attached unless other markup is given. */
type Reply = (text: string, markup?: ReplyMarkup) => Promise<void>;

export function createBot(deps: HandlerDeps): Bot {
  const { telegram, log } = deps;
  const now = deps.now ?? (() => new Date());

  const replyTo =
    (chatId: number, messageId: number): Reply =>
    (text, markup = MAIN_KEYBOARD) =>
      telegram.sendMessage({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
        reply_markup: markup,
      });

  // Shows "typing…" while work runs. Cosmetic: never fail on it.
  const showAction = (chatId: number, action: "typing" | "upload_document") =>
    telegram.sendChatAction(chatId, action).catch(() => undefined);

  const albums = createAlbumCollector<AlbumItem>(deps.albumQuietMs ?? DEFAULT_ALBUM_QUIET_MS, (items) =>
    handleAlbum(items).catch((err: unknown) => log.error("album failed", { error: describe(err) })),
  );

  async function handleUpdate(update: TgUpdate): Promise<void> {
    if (update.callback_query) return handleButtonPress(update.callback_query);
    if (update.my_chat_member) return handleMembership(update.my_chat_member);

    const message = update.message;
    // Only direct chats: in groups the bot would answer other people's photos.
    if (!message?.from || message.chat.type !== "private") return;

    const chatId = message.chat.id;
    const userId = message.from.id;
    const reply = replyTo(chatId, message.message_id);

    if (!deps.allowedUserIds.has(userId)) {
      log.info("access denied", { userId });
      await reply(accessDeniedText(userId));
      return;
    }

    if (message.text === UPLOAD_BUTTON_TEXT) {
      await reply(uploadPromptText(await currentCatalog(userId)));
      return;
    }
    if (message.text !== undefined && STOP_COMMAND.test(message.text)) {
      await reply(stopConfirmText((await currentCatalog(userId))?.meta), STOP_CONFIRM_KEYBOARD);
      return;
    }

    const format = message.document && spreadsheetFormat(message.document.file_name, message.document.mime_type);
    if (message.document && format) {
      await handleUpload(message, format, userId, reply);
      return;
    }

    const source = imageSource(message);
    if (source.kind === "none") {
      await reply(HELP_TEXT);
      return;
    }
    if (source.kind === "not-image") {
      await reply(NOT_AN_IMAGE_TEXT);
      return;
    }
    if (message.media_group_id !== undefined) {
      albums.add(`${chatId}:${message.media_group_id}`, {
        chatId,
        userId,
        messageId: message.message_id,
        fileId: source.fileId,
        size: source.size,
      });
      return;
    }
    await handlePhoto(chatId, userId, source.fileId, source.size, reply);
  }

  /** The /stop confirmation buttons. */
  async function handleButtonPress(query: TgCallbackQuery): Promise<void> {
    // Always acknowledge first, or the client shows a spinner on the button.
    await telegram.answerCallbackQuery(query.id).catch(() => undefined);
    const message = query.message;
    if (!message || message.chat.type !== "private" || !deps.allowedUserIds.has(query.from.id)) return;
    const chatId = message.chat.id;
    const userId = query.from.id;

    if (query.data === STOP_CANCEL_DATA) {
      // Editing without reply_markup also removes the buttons.
      await telegram.editMessageText({ chat_id: chatId, message_id: message.message_id, text: STOP_CANCELLED_TEXT });
      return;
    }
    if (query.data !== STOP_CONFIRM_DATA) return;

    const fileDeleted = await deps.catalogs.remove(userId);
    log.info("stopped", { userId, fileDeleted });
    // The question is answered; drop it. Fails only for messages over 48 hours old, which is harmless.
    await telegram.deleteMessage(chatId, message.message_id).catch(() => undefined);
    // A reply keyboard can only be removed by a new message, not by editing one.
    await telegram.sendMessage({
      chat_id: chatId,
      text: stoppedText(fileDeleted),
      parse_mode: "HTML",
      reply_markup: { remove_keyboard: true },
    });
  }

  /** The user blocked the bot ("Stop bot" in Telegram): their uploaded file is deleted. */
  async function handleMembership(change: TgChatMemberUpdated): Promise<void> {
    if (change.chat.type !== "private" || change.new_chat_member.status !== "kicked") return;
    const userId = change.from.id;
    const fileDeleted = await deps.catalogs.remove(userId);
    log.info("blocked by user", { userId, fileDeleted });
  }

  /** A catalog that cannot be loaded is logged and treated as missing, so decoding still works. */
  async function currentCatalog(userId: number): Promise<StoredCatalog | undefined> {
    try {
      return await deps.catalogs.get(userId);
    } catch (err) {
      log.error("failed to load catalog", { userId, error: describe(err) });
      return undefined;
    }
  }

  async function handleUpload(message: TgMessage, format: SpreadsheetFormat, userId: number, reply: Reply) {
    const document = message.document!;
    if (document.file_size !== undefined && document.file_size > MAX_DOWNLOAD_BYTES) {
      await reply(TOO_LARGE_TEXT);
      return;
    }
    await showAction(message.chat.id, "typing");
    try {
      const bytes = await telegram.downloadFile(document.file_id);
      const catalog = await deps.parseSpreadsheet(bytes, format);
      const fileName = document.file_name ?? `table.${format}`;
      const stored = await deps.catalogs.save(userId, { bytes, fileName, format }, catalog);
      log.info("catalog uploaded", { userId, format, bytes: bytes.byteLength, rows: catalog.rows.length });
      await reply(uploadedText(stored));
    } catch (err) {
      if (err instanceof SpreadsheetError) {
        log.info("catalog rejected", { userId, reason: err.reason });
        await reply(spreadsheetErrorText(err.reason));
        return;
      }
      log.error("failed to save catalog", { userId, error: describe(err) });
      await reply(UPLOAD_ERROR_TEXT);
    }
  }

  async function handlePhoto(chatId: number, userId: number, fileId: string, size: number | undefined, reply: Reply) {
    const stored = await currentCatalog(userId);
    if (!stored) await reply(NO_CATALOG_WARNING);

    await showAction(chatId, "typing");
    const outcome = await processPhoto(userId, fileId, size);
    if (outcome.kind === "failed") {
      await reply(outcome.text);
      return;
    }
    for (const text of photoReply(outcome.results, stored?.catalog)) await reply(text);
  }

  async function handleAlbum(items: readonly AlbumItem[]): Promise<void> {
    // Telegram shows an album in message order; number the photos the same way.
    const photos = [...items].sort((a, b) => a.messageId - b.messageId);
    const { chatId, userId, messageId: firstId } = photos[0];
    const stored = await currentCatalog(userId);
    log.info("album", { userId, photos: photos.length });

    if (!stored) {
      await replyTo(chatId, firstId)(NO_CATALOG_WARNING);
      for (const photo of photos) {
        await showAction(chatId, "typing");
        const outcome = await processPhoto(userId, photo.fileId, photo.size);
        const reply = replyTo(chatId, photo.messageId);
        if (outcome.kind === "failed") await reply(outcome.text);
        else for (const text of formatResults(outcome.results)) await reply(text);
      }
      return;
    }

    const outcomes: PhotoOutcome[] = [];
    for (const photo of photos) {
      await showAction(chatId, "typing");
      outcomes.push(await processPhoto(userId, photo.fileId, photo.size));
    }

    const { catalog } = stored;
    const matches: PhotoMatch[] = [];
    let matchedPhotos = 0;
    outcomes.forEach((outcome, i) => {
      if (outcome.kind !== "decoded") return;
      const rows = matchingRows(catalog, outcome.results);
      if (rows.length > 0) matchedPhotos++;
      for (const row of rows) matches.push({ photo: i + 1, row });
    });
    const failed = outcomes.filter((o) => o.kind === "failed").length;
    const reply = replyTo(chatId, firstId);

    if (matches.length === 0) {
      const summary = outcomes.map((o): AlbumPhotoResult => (o.kind === "decoded" ? o : { kind: "failed" }));
      for (const text of albumNotInCatalogText(summary)) await reply(text);
      return;
    }

    await showAction(chatId, "upload_document");
    await telegram.sendDocument({
      chat_id: chatId,
      document: { fileName: resultFileName(now()), mimeType: XLSX_MIME, bytes: buildMatchesWorkbook(catalog, matches) },
      caption: albumCaption(matches.length, matchedPhotos, photos.length, failed),
      parse_mode: "HTML",
      reply_parameters: { message_id: firstId, allow_sending_without_reply: true },
      reply_markup: MAIN_KEYBOARD,
    });
  }

  /** Downloads and decodes one image. Expected failures become the reply text for that photo. */
  async function processPhoto(userId: number, fileId: string, size: number | undefined): Promise<PhotoOutcome> {
    if (size !== undefined && size > MAX_DOWNLOAD_BYTES) return { kind: "failed", text: TOO_LARGE_TEXT };
    try {
      const bytes = await telegram.downloadFile(fileId);
      const started = performance.now();
      const results = await deps.decode(bytes);
      log.info("decoded", {
        userId,
        bytes: bytes.byteLength,
        found: results.length,
        ms: Math.round(performance.now() - started),
      });
      return { kind: "decoded", results };
    } catch (err) {
      if (err instanceof UnsupportedImageError) return { kind: "failed", text: UNSUPPORTED_IMAGE_TEXT };
      log.error("failed to process image", { userId, error: describe(err) });
      return { kind: "failed", text: ERROR_TEXT };
    }
  }

  return {
    handleUpdate,
    idle: () => albums.flush(),
  };
}

/**
 * The reply for one photo. Without a catalog: the decoded codes, as before.
 * With one: the matching rows, or the codes when none of them is in it.
 */
function photoReply(results: readonly Found[], catalog: Catalog | undefined): string[] {
  if (!catalog || results.length === 0) return formatResults(results);
  const rows = matchingRows(catalog, results);
  return rows.length > 0 ? formatCatalogRows(catalog, rows) : notInCatalogText(results);
}

/** Catalog rows matching any of a photo's codes, each row once, in code order. */
function matchingRows(catalog: Catalog, results: readonly Found[]): CatalogRow[] {
  const rows = new Set<CatalogRow>();
  for (const result of results) for (const row of findRows(catalog, result.text)) rows.add(row);
  return [...rows];
}

/** E.g. `sn-20261203-2045.xlsx`, in Kyiv time like the rest of the bot's dates. */
export function resultFileName(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `sn-${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}.xlsx`;
}

/** Picks the image to decode: the original for a file, the largest size for a photo. */
export function imageSource(message: TgMessage): ImageSource {
  if (message.document) {
    const { mime_type, file_id, file_size } = message.document;
    return mime_type?.startsWith("image/")
      ? { kind: "image", fileId: file_id, size: file_size }
      : { kind: "not-image" };
  }
  if (message.photo && message.photo.length > 0) {
    const largest = message.photo.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    return { kind: "image", fileId: largest.file_id, size: largest.file_size };
  }
  return { kind: "none" };
}

export function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

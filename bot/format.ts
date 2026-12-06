/**
 * Reply texts (Ukrainian, Telegram HTML parse mode).
 *
 * Every user- or barcode-supplied string goes through `escapeHtml`, because
 * Telegram rejects the whole message on malformed HTML.
 */
import type { CatalogMeta, StoredCatalog } from "./catalog-store";
import type { Catalog, SpreadsheetErrorReason } from "./spreadsheet";

/** Telegram's limit for a document caption, after entity parsing; raw HTML is longer, so this is safe. */
export const MAX_CAPTION_LENGTH = 1024;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Text of the reply-keyboard button; a tap sends exactly this text. */
export const UPLOAD_BUTTON_TEXT = "📤 Завантажити Excel";

/** Telegram's limits for the texts below. */
export const MAX_DESCRIPTION_LENGTH = 512;
export const MAX_SHORT_DESCRIPTION_LENGTH = 120;

/**
 * Shown in the empty chat when someone opens the bot for the first time,
 * above Telegram's Start button. A bot cannot message a user before they
 * tap Start, so this is the only first-visit text. Plain text, no HTML.
 */
export const BOT_DESCRIPTION = [
  "Зчитую штрихкоди з фото (Code 128, EAN, QR, DataMatrix та інші) і шукаю їх у вашій Excel-таблиці.",
  "",
  "Як почати:",
  "1. Натисніть «Почати» внизу.",
  "2. Надішліть фото зі штрихкодом — відповім Excel-файлом із зчитаними SN.",
  `3. Щоб шукати коди в таблиці, натисніть «${UPLOAD_BUTTON_TEXT}» і надішліть файл .xlsx, .xls або .csv зі стовпцем SN.`,
  "",
  "Доступ — лише для дозволених користувачів.",
].join("\n");

/** Shown on the bot's profile and when its link is shared. Plain text. */
export const BOT_SHORT_DESCRIPTION = "Зчитую штрихкоди з фото та шукаю їх в Excel-таблиці за стовпцем SN.";

export const HELP_TEXT = [
  "<b>Зчитувач штрихкодів</b>",
  "",
  "Надішліть фото з одним або кількома штрихкодами (Code 128, EAN, QR, DataMatrix та інші) або альбом з кількох фото — я відповім Excel-файлом зі стовпцем <b>SN</b>, по рядку на кожен зчитаний код.",
  "",
  `<b>Пошук в Excel.</b> Натисніть «${UPLOAD_BUTTON_TEXT}» і надішліть таблицю зі стовпцем <b>SN</b>. Тоді у файлі-відповіді для знайдених кодів будуть повні рядки з вашої таблиці.`,
  "",
  "Порада: надсилайте зображення <b>як файл</b> (📎 → Файл). Звичайні фото Telegram стискає, і дрібні штрихкоди можуть не прочитатися.",
  "",
  "/stop — зупинити бота й видалити свій Excel-файл.",
].join("\n");

const SHOOTING_TIP =
  "Спробуйте надіслати зображення <b>як файл</b>, без стиснення, або сфотографуйте штрихкод ближче та різкіше.";

export const NOTHING_FOUND_TEXT = ["Штрихкодів не знайдено.", "", SHOOTING_TIP].join("\n");

export const NOT_AN_IMAGE_TEXT =
  "Надішліть зображення (JPEG, PNG, WebP) — фото або файлом. Таблиці приймаються у форматах .xlsx, .xls і .csv.";

export const UNSUPPORTED_IMAGE_TEXT =
  "Не вдалося відкрити зображення. Підтримуються JPEG, PNG, WebP, TIFF і GIF. HEIC-фото з iPhone надсилайте як звичайне фото.";

export const TOO_LARGE_TEXT = "Файл завеликий: Telegram дозволяє ботам завантажувати файли до 20 МБ.";

export const ERROR_TEXT = "Сталася помилка під час обробки зображення. Спробуйте ще раз.";

export const UPLOAD_ERROR_TEXT = "Сталася помилка під час збереження файлу. Спробуйте ще раз.";

export function accessDeniedText(userId: number): string {
  return [
    "У вас немає доступу до цього бота.",
    "",
    `Ваш Telegram ID: <code>${userId}</code> — передайте його адміністратору, щоб отримати доступ.`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Result file
// ---------------------------------------------------------------------------

/** Closes the result caption when no Excel file is uploaded. */
export const NO_CATALOG_NOTE = [
  "⚠️ Excel-файл ще не завантажено, тому у файлі лише SN.",
  `Натисніть «${UPLOAD_BUTTON_TEXT}», щоб шукати коди у вашій таблиці за стовпцем SN.`,
].join("\n");

/** What the result file of a photo or album holds. */
export interface ResultSummary {
  /** Codes read: distinct per photo, summed over an album's photos. */
  readonly codes: number;
  /** The catalog lookup; `undefined` when no catalog is uploaded. */
  readonly lookup:
    | {
        /** Catalog rows in the file. */
        readonly rows: number;
        /** Codes not in the catalog, in the file with only their SN. */
        readonly missing: number;
      }
    | undefined;
  /** Set for an album. Photo numbers are 1-based, in album order. */
  readonly album?: {
    readonly photos: number;
    readonly withoutCodes: readonly number[];
    readonly failed: readonly number[];
  };
}

/** Caption of the result file sent for a photo or an album. Counts only, so it stays far below `MAX_CAPTION_LENGTH`. */
export function resultCaption(summary: ResultSummary): string {
  const { codes, lookup, album } = summary;
  const lines: string[] = [];
  if (album) lines.push(`Фото в альбомі: ${album.photos}`);
  lines.push(`Зчитано штрихкодів: <b>${codes}</b>`);
  if (lookup) {
    lines.push(`Знайдено у вашій таблиці рядків: <b>${lookup.rows}</b>`);
    if (lookup.missing > 0) lines.push(`Немає у таблиці (у файлі лише SN): <b>${lookup.missing}</b>`);
  }
  if (album && album.withoutCodes.length > 0) lines.push(`Без штрихкодів: ${photoList(album.withoutCodes)}`);
  if (album && album.failed.length > 0) lines.push(`Не вдалося обробити: ${photoList(album.failed)}`);
  if (!lookup) lines.push("", NO_CATALOG_NOTE);
  return lines.join("\n");
}

/** No code was read from any photo of an album, so no file is sent. */
export function albumNothingFoundText(failed: readonly number[]): string {
  const lines = ["На жодному фото штрихкодів не знайдено."];
  if (failed.length > 0) lines.push(`Не вдалося обробити: ${photoList(failed)}`);
  lines.push("", SHOOTING_TIP);
  return lines.join("\n");
}

/** E.g. "фото 2, 5". */
function photoList(photos: readonly number[]): string {
  return `фото ${photos.join(", ")}`;
}

// ---------------------------------------------------------------------------
// Excel catalog
// ---------------------------------------------------------------------------

const KYIV_TIME = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", dateStyle: "short", timeStyle: "short" });

/** Upload time as Kyiv local time, e.g. "03.12.26, 20:45". */
export function formatUploadTime(iso: string): string {
  return KYIV_TIME.format(new Date(iso));
}

/** Reply to the upload button: how to upload, and which file is loaded now. */
export function uploadPromptText(current: StoredCatalog | undefined): string {
  return [
    "<b>Завантаження Excel-файлу</b>",
    "",
    "Надішліть таблицю (.xlsx, .xls або .csv) <b>як файл</b> (📎 → Файл).",
    "Перший рядок першого аркуша — заголовки; серед них має бути стовпець <b>SN</b>.",
    "Новий файл замінить попередній.",
    "",
    current ? catalogStatus(current.meta, current.catalog) : "⚠️ Файл ще не завантажено.",
  ].join("\n");
}

/** Confirmation after a successful upload. */
export function uploadedText(stored: StoredCatalog): string {
  const { catalog } = stored;
  const lines = ["✅ Файл збережено.", "", catalogStatus(stored.meta, catalog)];
  if (catalog.rowsWithoutSn > 0) lines.push(`Рядків без SN (їх не буде знайдено): ${catalog.rowsWithoutSn}`);
  if (catalog.duplicateSns > 0) lines.push(`SN, що повторюються: ${catalog.duplicateSns} — покажу всі їхні рядки`);
  lines.push("", "Тепер надішліть фото зі штрихкодом або альбом з кількох фото.");
  return lines.join("\n");
}

function catalogStatus(meta: CatalogMeta, catalog: Catalog): string {
  return [
    `Поточний файл: <b>${escapeHtml(meta.fileName)}</b>`,
    `Рядків: ${catalog.rows.length}`,
    `Завантажено: ${formatUploadTime(meta.uploadedAt)}`,
  ].join("\n");
}

const SPREADSHEET_ERROR_TEXTS: Readonly<Record<SpreadsheetErrorReason, string>> = {
  unreadable: "Не вдалося прочитати файл. Перевірте, що це справжня таблиця .xlsx, .xls або .csv.",
  "no-sn-column":
    "У першому рядку першого аркуша немає стовпця <b>SN</b>. Додайте заголовок SN над стовпцем із серійними номерами й надішліть файл ще раз.",
  "no-rows": "У таблиці немає рядків з даними під заголовками.",
};

/** Why an upload was rejected; the previous file stays in use. */
export function spreadsheetErrorText(reason: SpreadsheetErrorReason): string {
  return `❌ ${SPREADSHEET_ERROR_TEXTS[reason]}\n\nФайл не збережено, попередній (якщо був) залишився без змін.`;
}

// ---------------------------------------------------------------------------
// /stop
// ---------------------------------------------------------------------------

export const STOP_CONFIRM_BUTTON_TEXT = "Так, зупинити";
export const STOP_CANCEL_BUTTON_TEXT = "Скасувати";

/** Asks to confirm /stop, naming what will be deleted. */
export function stopConfirmText(current: CatalogMeta | undefined): string {
  const effect = current
    ? `Ваш Excel-файл <b>${escapeHtml(current.fileName)}</b> буде видалено, а кнопку «${UPLOAD_BUTTON_TEXT}» — приховано.`
    : `Кнопку «${UPLOAD_BUTTON_TEXT}» буде приховано. Excel-файл не завантажено, тож видаляти нічого.`;
  return `<b>Зупинити бота?</b>\n\n${effect}`;
}

/** After a confirmed /stop. */
export function stoppedText(fileDeleted: boolean): string {
  return [
    `⏹ Бота зупинено.${fileDeleted ? " Ваш Excel-файл видалено." : ""}`,
    "",
    "Щоб почати знову, надішліть /start.",
  ].join("\n");
}

export const STOP_CANCELLED_TEXT = "Скасовано. Усе працює як раніше.";

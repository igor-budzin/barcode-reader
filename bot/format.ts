/**
 * Reply texts (Ukrainian, Telegram HTML parse mode).
 *
 * Every user- or barcode-supplied string goes through `escapeHtml`, because
 * Telegram rejects the whole message on malformed HTML.
 */
import type { Found } from "../src/decode";
import type { CatalogMeta, StoredCatalog } from "./catalog-store";
import { type Catalog, type CatalogRow, type SpreadsheetErrorReason, snFirstOrder } from "./spreadsheet";

/** Telegram's limit is 4096 characters after entity parsing; raw HTML is longer, so this is safe. */
export const MAX_MESSAGE_LENGTH = 4096;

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
  "2. Надішліть фото зі штрихкодом — відповім його вмістом.",
  `3. Щоб шукати коди в таблиці, натисніть «${UPLOAD_BUTTON_TEXT}» і надішліть файл .xlsx, .xls або .csv зі стовпцем SN.`,
  "",
  "Доступ — лише для дозволених користувачів.",
].join("\n");

/** Shown on the bot's profile and when its link is shared. Plain text. */
export const BOT_SHORT_DESCRIPTION = "Зчитую штрихкоди з фото та шукаю їх в Excel-таблиці за стовпцем SN.";

export const HELP_TEXT = [
  "<b>Зчитувач штрихкодів</b>",
  "",
  "Надішліть фото з одним або кількома штрихкодами (Code 128, EAN, QR, DataMatrix та інші) — я відповім їхнім вмістом.",
  "",
  `<b>Пошук в Excel.</b> Натисніть «${UPLOAD_BUTTON_TEXT}» і надішліть таблицю зі стовпцем <b>SN</b>. Тоді на фото я відповім рядком з таблиці, а на альбом з кількох фото — Excel-файлом зі знайденими рядками.`,
  "",
  "Порада: надсилайте зображення <b>як файл</b> (📎 → Файл). Звичайні фото Telegram стискає, і дрібні штрихкоди можуть не прочитатися.",
  "",
  "/stop — зупинити бота й видалити свій Excel-файл.",
].join("\n");

export const NOTHING_FOUND_TEXT = [
  "Штрихкодів не знайдено.",
  "",
  "Спробуйте надіслати зображення <b>як файл</b>, без стиснення, або сфотографуйте штрихкод ближче та різкіше.",
].join("\n");

export const NOT_AN_IMAGE_TEXT =
  "Надішліть зображення (JPEG, PNG, WebP) — фото або файлом. Таблиці приймаються у форматах .xlsx, .xls і .csv.";

export const UNSUPPORTED_IMAGE_TEXT =
  "Не вдалося відкрити зображення. Підтримуються JPEG, PNG, WebP, TIFF і GIF. HEIC-фото з iPhone надсилайте як звичайне фото.";

export const TOO_LARGE_TEXT = "Файл завеликий: Telegram дозволяє ботам завантажувати файли до 20 МБ.";

export const ERROR_TEXT = "Сталася помилка під час обробки зображення. Спробуйте ще раз.";

export const UPLOAD_ERROR_TEXT = "Сталася помилка під час збереження файлу. Спробуйте ще раз.";

export const NO_CATALOG_WARNING = [
  "⚠️ Excel-файл ще не завантажено, тому показую лише штрихкоди.",
  `Натисніть «${UPLOAD_BUTTON_TEXT}», щоб шукати їх у таблиці за стовпцем SN.`,
].join("\n");

export function accessDeniedText(userId: number): string {
  return [
    "У вас немає доступу до цього бота.",
    "",
    `Ваш Telegram ID: <code>${userId}</code> — передайте його адміністратору, щоб отримати доступ.`,
  ].join("\n");
}

/**
 * Formats decoded barcodes as one or more messages. Each value is in
 * `<code>` so a tap copies it; with several codes, a final block lists all
 * values for copying at once.
 */
export function formatResults(results: readonly Found[]): string[] {
  if (results.length === 0) return [NOTHING_FOUND_TEXT];

  const lines = [`Знайдено штрихкодів: <b>${results.length}</b>`, ""];
  results.forEach((r, i) => {
    lines.push(`${i + 1}. <code>${escapeHtml(r.text)}</code>  <i>${escapeHtml(r.format)}</i>`);
  });
  if (results.length > 1) {
    lines.push("", "Усі значення:", `<pre>${escapeHtml(results.map((r) => r.text).join("\n"))}</pre>`);
  }
  return splitMessage(lines);
}

/**
 * Packs lines into messages of at most `MAX_MESSAGE_LENGTH` characters,
 * breaking only between lines so no HTML tag is cut. A single line longer
 * than the limit (a huge QR payload) is shortened.
 */
export function splitMessage(lines: readonly string[], limit = MAX_MESSAGE_LENGTH): string[] {
  const messages: string[] = [];
  let current = "";
  for (const raw of lines) {
    const line = raw.length > limit ? shorten(raw, limit) : raw;
    const next = current === "" ? line : `${current}\n${line}`;
    if (next.length > limit) {
      messages.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current !== "") messages.push(current);
  return messages;
}

/** Plain-text fallback for an over-long line: tags stripped, so the cut cannot break HTML. */
function shorten(line: string, limit: number): string {
  const suffix = " …";
  const plain = line.replace(/<[^>]*>/g, "");
  // Avoid cutting through an entity such as &amp;.
  return plain.slice(0, limit - suffix.length).replace(/&[a-z]*$/, "") + suffix;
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

/**
 * The catalog rows found for one photo, one block per row: the SN first
 * (tap to copy), then every non-empty cell as "Header: value".
 */
export function formatCatalogRows(catalog: Catalog, rows: readonly CatalogRow[]): string[] {
  const order = snFirstOrder(catalog);
  const lines = [`Знайдено у файлі рядків: <b>${rows.length}</b>`];
  for (const row of rows) {
    lines.push("");
    for (const column of order) {
      const text = row.texts[column].trim();
      if (column === catalog.snColumn) {
        lines.push(`<b>${escapeHtml(catalog.headers[column])}</b>: <code>${escapeHtml(row.sn)}</code>`);
      } else if (text !== "") {
        lines.push(`<b>${escapeHtml(catalog.headers[column])}</b>: ${escapeHtml(text)}`);
      }
    }
  }
  return splitMessage(lines);
}

/** None of a photo's codes is in the catalog: say so and show what was read. */
export function notInCatalogText(results: readonly Found[]): string[] {
  return splitMessage([
    "Цих штрихкодів немає у файлі (стовпець SN):",
    "",
    ...results.map((r) => `<code>${escapeHtml(r.text)}</code>`),
  ]);
}

/** What one album photo produced. */
export type AlbumPhotoResult =
  | { readonly kind: "decoded"; readonly results: readonly Found[] }
  | { readonly kind: "failed" };

/** No photo of an album matched the catalog: list what each photo produced. */
export function albumNotInCatalogText(photos: readonly AlbumPhotoResult[]): string[] {
  const lines = ["Жодного штрихкоду з цих фото немає у файлі (стовпець SN).", ""];
  photos.forEach((photo, i) => {
    const label = `Фото ${i + 1}:`;
    if (photo.kind === "failed") lines.push(`${label} не вдалося обробити`);
    else if (photo.results.length === 0) lines.push(`${label} штрихкодів не знайдено`);
    else lines.push(`${label} ${photo.results.map((r) => `<code>${escapeHtml(r.text)}</code>`).join(", ")}`);
  });
  return splitMessage(lines);
}

/** Caption of the result workbook sent for an album. */
export function albumCaption(rows: number, matchedPhotos: number, totalPhotos: number, failedPhotos: number): string {
  const lines = [`Знайдено рядків: <b>${rows}</b> (фото зі збігами: ${matchedPhotos} з ${totalPhotos})`];
  if (failedPhotos > 0) lines.push(`Не вдалося обробити фото: ${failedPhotos}`);
  return lines.join("\n");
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

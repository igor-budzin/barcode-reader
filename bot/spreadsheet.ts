/**
 * Reads a user's spreadsheet (.xlsx, .xls, .csv) into a `Catalog` indexed
 * by its SN column, looks decoded codes up in it, and writes the result
 * rows out as .xlsx (with or without a catalog).
 *
 * Uses SheetJS, the only maintained library that reads all three formats.
 * It is installed from the SheetJS CDN, because the npm registry copy
 * (0.18.5) is unmaintained and has known vulnerabilities.
 *
 * Layout rules: the first sheet is used; its first row is the header row
 * and must contain a column named `SN` (case and surrounding spaces are
 * ignored). Every later non-empty row is a data row.
 */
import * as XLSX from "xlsx";
import * as cptable from "xlsx/dist/cpexcel.full.mjs";

// Legacy .xls files store text in Windows code pages; SheetJS needs the tables to read them.
XLSX.set_cptable(cptable);

/** A spreadsheet format the bot accepts. */
export type SpreadsheetFormat = "xlsx" | "xls" | "csv";

/** A cell as stored in the file: kept typed so the result workbook keeps numbers and dates. */
export type CellValue = string | number | boolean | Date | null;

export interface CatalogRow {
  /** Typed cell values, in the file's column order. */
  readonly values: readonly CellValue[];
  /** Cell text as Excel displays it, in the file's column order; `""` for empty cells. */
  readonly texts: readonly string[];
  /** The SN as text (integers without exponent notation); `""` when the cell is empty. */
  readonly sn: string;
}

export interface Catalog {
  /** Header texts in the file's column order. Empty headers are named after the column letter. */
  readonly headers: readonly string[];
  /** Index of the SN column in `headers` and in each row. */
  readonly snColumn: number;
  /** Non-empty data rows, in file order. */
  readonly rows: readonly CatalogRow[];
  /** Rows keyed by normalized SN (`normalizeSn`). */
  readonly index: ReadonlyMap<string, readonly CatalogRow[]>;
  /** Number of distinct SNs that appear in more than one row. */
  readonly duplicateSns: number;
  /** Number of data rows whose SN cell is empty. */
  readonly rowsWithoutSn: number;
}

/** Why a spreadsheet was rejected. */
export type SpreadsheetErrorReason = "unreadable" | "no-sn-column" | "no-rows";

/** The file cannot be used as a catalog. The user is told `reason`; nothing is stored. */
export class SpreadsheetError extends Error {
  readonly _tag = "SpreadsheetError";
  constructor(
    readonly reason: SpreadsheetErrorReason,
    options?: ErrorOptions,
  ) {
    super(`Spreadsheet rejected: ${reason}`, options);
    this.name = "SpreadsheetError";
  }
}

/** Header (after `normalizeHeader`) that marks the SN column. */
const SN_HEADER = "sn";

const MIME_FORMATS: Readonly<Record<string, SpreadsheetFormat>> = {
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "text/csv": "csv",
};

/** MIME type of the .xlsx files the bot sends. */
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * The format of an uploaded document, or `undefined` when it is not a
 * spreadsheet. The file extension wins over the MIME type, because Windows
 * labels .csv files `application/vnd.ms-excel`.
 */
export function spreadsheetFormat(fileName: string | undefined, mimeType: string | undefined): SpreadsheetFormat | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(fileName ?? "")?.[1]?.toLowerCase();
  if (extension === "xlsx" || extension === "xls" || extension === "csv") return extension;
  if (extension !== undefined) return undefined;
  return mimeType === undefined ? undefined : MIME_FORMATS[mimeType];
}

/** How SNs and decoded barcodes are compared: surrounding spaces and letter case are ignored. */
export function normalizeSn(text: string): string {
  return text.trim().toUpperCase();
}

/** Rows whose SN equals the decoded `code` (see `normalizeSn`). */
export function findRows(catalog: Catalog, code: string): readonly CatalogRow[] {
  return catalog.index.get(normalizeSn(code)) ?? [];
}

/**
 * Parses spreadsheet bytes into a catalog.
 *
 * @throws {SpreadsheetError} when the file cannot be read, has no SN column, or has no data rows.
 */
export function parseCatalog(bytes: Uint8Array, format: SpreadsheetFormat): Catalog {
  const sheet = firstSheet(bytes, format);
  const ref = sheet?.["!ref"];
  if (!sheet || !ref) throw new SpreadsheetError("no-sn-column");

  const range = XLSX.utils.decode_range(ref);
  const data = sheet["!data"] ?? [];
  const width = range.e.c - range.s.c + 1;
  const cellAt = (r: number, c: number): XLSX.CellObject | undefined => data[r]?.[range.s.c + c];

  const headers = Array.from({ length: width }, (_, c) => {
    const text = cellText(cellAt(range.s.r, c)).trim();
    return text === "" ? `Стовпець ${XLSX.utils.encode_col(range.s.c + c)}` : text;
  });
  const snColumn = headers.findIndex((h) => normalizeHeader(h) === SN_HEADER);
  if (snColumn === -1) throw new SpreadsheetError("no-sn-column");

  const rows: CatalogRow[] = [];
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const values: CellValue[] = [];
    const texts: string[] = [];
    for (let c = 0; c < width; c++) {
      const cell = cellAt(r, c);
      values.push(cellValue(cell));
      texts.push(cellText(cell));
    }
    if (texts.every((t) => t.trim() === "")) continue;
    rows.push({ values, texts, sn: snText(cellAt(r, snColumn)) });
  }
  if (rows.length === 0) throw new SpreadsheetError("no-rows");

  const index = new Map<string, CatalogRow[]>();
  let rowsWithoutSn = 0;
  for (const row of rows) {
    const key = normalizeSn(row.sn);
    if (key === "") {
      rowsWithoutSn++;
      continue;
    }
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  let duplicateSns = 0;
  for (const bucket of index.values()) if (bucket.length > 1) duplicateSns++;

  return { headers, snColumn, rows, index, duplicateSns, rowsWithoutSn };
}

/** A decoded code, with the catalog row it matched. */
export interface CodeMatch {
  /** The code as decoded. It is the SN of a result row that has no catalog row. */
  readonly code: string;
  /** The matched catalog row; `undefined` when the code is not in the catalog, or there is no catalog. */
  readonly row: CatalogRow | undefined;
}

/**
 * Looks up the codes read from one photo. Each matched catalog row is one
 * entry (an SN repeated in the catalog gives several), and each code not in
 * the catalog is one entry with no row. Matched entries come first, then
 * the unmatched ones, each group in code order. A code read twice counts
 * once. Without a catalog every code is unmatched.
 */
export function matchCodes(catalog: Catalog | undefined, codes: readonly string[]): CodeMatch[] {
  const matched: CodeMatch[] = [];
  const unmatched: CodeMatch[] = [];
  const seen = new Set<string>();
  for (const code of codes) {
    const key = normalizeSn(code);
    if (seen.has(key)) continue;
    seen.add(key);
    const rows = catalog ? findRows(catalog, code) : [];
    if (rows.length === 0) unmatched.push({ code, row: undefined });
    for (const row of rows) matched.push({ code, row });
  }
  return [...matched, ...unmatched];
}

/** One row of the result workbook. */
export interface ResultRow extends CodeMatch {
  /** 1-based position of the photo in an album; `undefined` for a single photo. */
  readonly photo?: number;
}

export interface ResultWorkbookOptions {
  /** Adds the «Фото №» column. Used for albums. */
  readonly photoColumn: boolean;
}

/** Header of the SN column when there is no catalog to take it from. */
export const SN_COLUMN_HEADER = "SN";

/** Header of the column that says which album photo a row was found on. */
export const PHOTO_COLUMN_HEADER = "Фото №";

/**
 * Writes the result rows as an .xlsx workbook.
 *
 * Columns: with a catalog, its SN column first and then its other columns
 * in the uploaded file's order; without one, the SN column alone. Then
 * «Фото №» if `options.photoColumn` is set. A row with a catalog row keeps
 * that row's cell types (numbers, dates). A row without one has only its
 * SN, written as text so leading zeros survive.
 */
export function buildResultWorkbook(
  catalog: Catalog | undefined,
  rows: readonly ResultRow[],
  options: ResultWorkbookOptions,
): Uint8Array {
  const order = catalog ? snFirstOrder(catalog) : [0];
  const headers = [
    ...(catalog ? order.map((c) => catalog.headers[c]) : [SN_COLUMN_HEADER]),
    ...(options.photoColumn ? [PHOTO_COLUMN_HEADER] : []),
  ];
  // Values and display texts side by side: the texts size the columns.
  const values: CellValue[][] = [headers];
  const texts: string[][] = [headers];
  for (const { code, row, photo } of rows) {
    const rowValues: CellValue[] = row ? order.map((c) => row.values[c]) : [code, ...order.slice(1).map(() => null)];
    const rowTexts = row ? order.map((c) => row.texts[c]) : [code, ...order.slice(1).map(() => "")];
    if (options.photoColumn) {
      rowValues.push(photo ?? null);
      rowTexts.push(photo === undefined ? "" : String(photo));
    }
    values.push(rowValues);
    texts.push(rowTexts);
  }

  const sheet = XLSX.utils.aoa_to_sheet(values, { cellDates: true });
  sheet["!cols"] = headers.map((_, c) => ({ wch: Math.min(Math.max(...texts.map((t) => t[c].length)) + 2, 60) }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Знайдено");
  const out: ArrayBuffer = XLSX.write(book, { type: "array", bookType: "xlsx", compression: true });
  return new Uint8Array(out);
}

/** Column indexes with the SN column first and the rest in file order. */
export function snFirstOrder(catalog: Catalog): readonly number[] {
  const others = catalog.headers.map((_, c) => c).filter((c) => c !== catalog.snColumn);
  return [catalog.snColumn, ...others];
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function firstSheet(bytes: Uint8Array, format: SpreadsheetFormat): XLSX.WorkSheet | undefined {
  let book: XLSX.WorkBook;
  try {
    book =
      format === "csv"
        ? // `raw` keeps every CSV value as text, so SNs such as 00123 keep their leading zeros.
          XLSX.read(decodeCsv(bytes), { type: "string", raw: true, dense: true })
        : XLSX.read(bytes, { type: "array", cellDates: true, dense: true });
  } catch (cause) {
    throw new SpreadsheetError("unreadable", { cause });
  }
  const name = book.SheetNames[0];
  return name === undefined ? undefined : book.Sheets[name];
}

/**
 * CSV has no declared encoding. Excel saves "CSV UTF-8" or, on Ukrainian
 * Windows, plain CSV in Windows-1251; anything that is not valid UTF-8 is
 * read as Windows-1251.
 */
function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

function normalizeHeader(text: string): string {
  return text.trim().toLowerCase();
}

function cellValue(cell: XLSX.CellObject | undefined): CellValue {
  if (!cell || cell.t === "z" || cell.v === undefined) return null;
  if (cell.t === "e") return cellText(cell);
  return cell.v;
}

function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.t === "z" || cell.v === undefined) return "";
  return XLSX.utils.format_cell(cell);
}

/** SN text: whole numbers in full (Excel may display 12+ digits as 2.41E+11), otherwise the displayed text. */
function snText(cell: XLSX.CellObject | undefined): string {
  if (cell?.t === "n" && typeof cell.v === "number" && Number.isSafeInteger(cell.v)) return String(cell.v);
  return cellText(cell).trim();
}

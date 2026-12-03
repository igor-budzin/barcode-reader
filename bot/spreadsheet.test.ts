import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as XLSX from "xlsx";
import {
  PHOTO_COLUMN_HEADER,
  SpreadsheetError,
  buildMatchesWorkbook,
  findRows,
  parseCatalog,
  spreadsheetFormat,
  type CellValue,
  type SpreadsheetErrorReason,
} from "./spreadsheet";

const utf8 = (text: string) => new TextEncoder().encode(text);

/** Builds a one-sheet workbook in `bookType` from an array of rows. */
function workbook(rows: CellValue[][], bookType: "xlsx" | "biff8"): Uint8Array {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), "Sheet1");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType }) as ArrayBuffer);
}

function rejects(reason: SpreadsheetErrorReason) {
  return (err: unknown) => err instanceof SpreadsheetError && err.reason === reason;
}

describe("spreadsheetFormat", () => {
  it("prefers the file extension, case-insensitively", () => {
    assert.equal(spreadsheetFormat("Stock.XLSX", undefined), "xlsx");
    assert.equal(spreadsheetFormat("old.xls", undefined), "xls");
    // Windows labels CSV files as Excel.
    assert.equal(spreadsheetFormat("export.csv", "application/vnd.ms-excel"), "csv");
  });

  it("falls back to the MIME type only without an extension", () => {
    assert.equal(spreadsheetFormat("export", "text/csv"), "csv");
    assert.equal(spreadsheetFormat("report.pdf", "text/csv"), undefined);
    assert.equal(spreadsheetFormat("photo.jpg", "image/jpeg"), undefined);
    assert.equal(spreadsheetFormat(undefined, undefined), undefined);
  });
});

describe("parseCatalog", () => {
  it("finds the SN column by header, ignoring case and spaces", () => {
    const catalog = parseCatalog(workbook([["Model", " sn ", "Qty"], ["Switch", "NY3VKG400169", 1]], "xlsx"), "xlsx");
    assert.equal(catalog.snColumn, 1);
    assert.deepEqual(catalog.headers, ["Model", "sn", "Qty"]);
    assert.equal(findRows(catalog, " ny3vkg400169 ")[0]?.texts[0], "Switch");
  });

  it("reads legacy .xls files", () => {
    const catalog = parseCatalog(workbook([["SN", "Назва"], ["A1", "Комутатор"]], "biff8"), "xls");
    assert.equal(findRows(catalog, "A1")[0]?.texts[1], "Комутатор");
  });

  it("matches numeric SNs written in full, not in exponent notation", () => {
    const catalog = parseCatalog(workbook([["SN"], [241118055490]], "xlsx"), "xlsx");
    assert.equal(findRows(catalog, "241118055490").length, 1);
  });

  it("keeps leading zeros and Cyrillic text in UTF-8 CSV", () => {
    const catalog = parseCatalog(utf8("﻿SN;Опис\n00123;Батарея\n"), "csv");
    assert.equal(catalog.rows[0].sn, "00123");
    assert.equal(catalog.rows[0].texts[1], "Батарея");
  });

  it("reads Windows-1251 CSV", () => {
    // "SN,Опис\nX1,Блок" in Windows-1251.
    const bytes = new Uint8Array([
      0x53, 0x4e, 0x2c, 0xce, 0xef, 0xe8, 0xf1, 0x0a, 0x58, 0x31, 0x2c, 0xc1, 0xeb, 0xee, 0xea, 0x0a,
    ]);
    const catalog = parseCatalog(bytes, "csv");
    assert.deepEqual(catalog.headers, ["SN", "Опис"]);
    assert.equal(catalog.rows[0].texts[1], "Блок");
  });

  it("skips empty rows, and counts rows without an SN and duplicated SNs", () => {
    const catalog = parseCatalog(utf8("SN,Place\nA,1\n,,\n,2\nA,3\nB,4\n"), "csv");
    assert.equal(catalog.rows.length, 4);
    assert.equal(catalog.rowsWithoutSn, 1);
    assert.equal(catalog.duplicateSns, 1);
    assert.deepEqual(
      findRows(catalog, "a").map((r) => r.texts[1]),
      ["1", "3"],
    );
  });

  it("names empty header cells after their column", () => {
    const catalog = parseCatalog(utf8("SN,,Qty\nA,x,1\n"), "csv");
    assert.deepEqual(catalog.headers, ["SN", "Стовпець B", "Qty"]);
  });

  it("rejects a file without an SN column", () => {
    assert.throws(() => parseCatalog(utf8("Serial,Model\n1,x\n"), "csv"), rejects("no-sn-column"));
  });

  it("rejects an empty file", () => {
    assert.throws(() => parseCatalog(utf8(""), "csv"), rejects("no-sn-column"));
  });

  it("rejects a header with no data rows", () => {
    assert.throws(() => parseCatalog(utf8("SN,Model\n"), "csv"), rejects("no-rows"));
  });

  it("rejects bytes that are not a workbook", () => {
    assert.throws(
      () => parseCatalog(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x13]), "xlsx"),
      (err: unknown) => err instanceof SpreadsheetError,
    );
  });
});

describe("buildMatchesWorkbook", () => {
  it("puts SN first, keeps the other columns in order and their types, and adds the photo number", () => {
    const date = new Date(Date.UTC(2026, 0, 15));
    const catalog = parseCatalog(
      workbook(
        [
          ["Model", "Qty", "SN", "Arrived"],
          ["Switch", 2, "NY3", date],
          ["PSU", 1, "Z9", date],
        ],
        "xlsx",
      ),
      "xlsx",
    );
    const bytes = buildMatchesWorkbook(catalog, [
      { photo: 2, row: catalog.rows[1] },
      { photo: 1, row: catalog.rows[0] },
    ]);
    const book = XLSX.read(bytes, { type: "array", cellDates: true });
    const rows = XLSX.utils.sheet_to_json<CellValue[]>(book.Sheets[book.SheetNames[0]], { header: 1 });
    assert.deepEqual(rows[0], ["SN", "Model", "Qty", "Arrived", PHOTO_COLUMN_HEADER]);
    assert.deepEqual(rows[1].slice(0, 3), ["Z9", "PSU", 1]);
    assert.equal(rows[1][4], 2);
    assert.ok(rows[1][3] instanceof Date);
    assert.deepEqual(rows[2].slice(0, 3), ["NY3", "Switch", 2]);
  });
});

/**
 * Writes test spreadsheets for the bot's Excel lookup to imgs/excel/.
 * They follow the layout of imgs/Облік.xlsx (Адреса, Модель, SN, Тип,
 * Статус), and their SNs are the codes printed on the sample photos in imgs/.
 *
 *   npm run make:test-catalogs
 *
 * Files:
 *   test-catalog.xlsx   main file: every sample photo's SN plus edge cases
 *   test-catalog.xls    the same rows in legacy Excel 97-2003 format
 *   test-catalog.csv    the same rows as semicolon CSV (UTF-8 with BOM, as Excel saves it)
 *   test-no-sn.xlsx     invalid: "Серійний номер" instead of an SN header
 *   test-empty.xlsx     invalid: header row only
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as XLSX from "xlsx";

type Cell = string | number | Date | null;

const OUT_DIR = resolve(import.meta.dirname, "..", "imgs", "excel");
/** Ukrainian date style; the dots are escaped, or the formatter reads ".m" as fractional seconds. */
const DATE_FORMAT = "dd\\.mm\\.yyyy";
const HEADERS = ["Адреса", "Модель", "SN", "Тип", "Статус", "Дата перевірки"];

const SWITCH = "S4820-26T-X-AC";
const SWITCH_BAT = "S4820-26T-X-AC-BAT";
const PSU = "БЖ/SC-12/120W";
const BATTERY = "АКБ 12V 7Ah";
const date = (day: number) => new Date(Date.UTC(2026, 10, day));

/**
 * SNs come from the sample photos (see the comments). PSU SNs are stored as
 * numbers, as Excel does when they are typed in, to exercise numeric matching.
 */
const ROWS: Cell[][] = [
  // imgs/photo_2026-11-23_* (the original samples)
  ["MDU_LVV00027_1023", SWITCH, "NY3VKG400169", "Switch", "Встановлений", date(23)],
  ["MDU_LVV00027_1023", BATTERY, "YL0440166241117822", "АКБ", "Встановлений", date(23)],
  ["MDU_LVV00027_1023", PSU, 24111805549, "БЖ", "Встановлений", date(23)],
  // imgs/photo_2026-12-03_20-33-* ; switch labels also carry a MAC (803AF4A…), which is not in the file
  ["MDU_LVV00031_0412", PSU, 24102001858, "БЖ", "Демонтований", date(24)], // -09
  ["MDU_LVV00031_0412", BATTERY, "YL0440166241120076", "АКБ", "Демонтований", date(24)], // -26
  ["MDU_LVV00031_0412", SWITCH, "NY3VKG405067", "Switch", "Демонтований", date(24)], // -28
  ["MDU_LVV00044_0907", PSU, 24121906733, "БЖ", "Встановлений", date(25)], // -29
  ["MDU_LVV00044_0907", BATTERY, "YL0440166241128522", "АКБ", "Встановлений", date(25)], // -30
  ["MDU_LVV00044_0907", SWITCH_BAT, "NY3VKG500506", "Switch", "Встановлений", date(25)], // -32
  ["MDU_LVV00052_1130", PSU, 24102004591, "БЖ", "На складі", date(26)], // -33
  ["MDU_LVV00052_1130", BATTERY, "YL0440166241110203", "АКБ", "На складі", date(26)], // -35
  ["MDU_LVV00052_1130", SWITCH, "NY3VKG404363", "Switch", "На складі", date(26)], // -36
  ["MDU_LVV00058_0215", PSU, 24102001667, "БЖ", "Встановлений", date(27)], // -37
  ["MDU_LVV00058_0215", BATTERY, "YL0440166241122483", "АКБ", "Встановлений", date(27)], // -39
  ["MDU_LVV00058_0215", SWITCH_BAT, "NY3VKG500983", "Switch", "Встановлений", date(27)], // -40
  ["MDU_LVV00058_0215", BATTERY, "YL0440166241123185", "АКБ", "Встановлений", date(27)], // -41 (battery)
  ["MDU_LVV00058_0215", PSU, 24121004444, "БЖ", "Встановлений", date(27)], // -41 (PSU, same photo)
  // Duplicate SN: the -28 switch was dismantled at one address and installed at another.
  ["MDU_LVV00063_0601", SWITCH, "NY3VKG405067", "Switch", "Встановлений", date(28)],
  // Rows that no sample photo matches.
  ["MDU_LVV00070_0318", SWITCH, "NY3VKG409999", "Switch", "На складі", date(28)],
  ["MDU_LVV00070_0318", PSU, 24120000001, "БЖ", "На складі", date(28)],
  // Leading zeros must survive (in the CSV especially).
  ["MDU_LVV00070_0318", "Патч-корд", "00012345", "Інше", "На складі", null],
  // A row without an SN: counted in the upload summary, never matched.
  ["MDU_LVV00070_0318", "Кронштейн", null, "Інше", "На складі", null],
];

function writeBook(fileName: string, rows: Cell[][], bookType: XLSX.BookType): void {
  const sheet = XLSX.utils.aoa_to_sheet(rows, { cellDates: true, dateNF: DATE_FORMAT });
  sheet["!cols"] = [{ wch: 20 }, { wch: 22 }, { wch: 22 }, { wch: 8 }, { wch: 14 }, { wch: 15 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
  const data = XLSX.write(book, { type: "buffer", bookType, compression: true }) as Buffer;
  writeFileSync(join(OUT_DIR, fileName), data);
  console.log(`${fileName.padEnd(20)} ${rows.length - 1} data rows`);
}

function writeCsv(fileName: string, rows: Cell[][]): void {
  const sheet = XLSX.utils.aoa_to_sheet(rows, { cellDates: true, dateNF: DATE_FORMAT });
  // Ukrainian Excel saves CSV with ";" because "," is the decimal separator.
  const text = XLSX.utils.sheet_to_csv(sheet, { FS: ";" });
  writeFileSync(join(OUT_DIR, fileName), "﻿" + text, "utf8");
  console.log(`${fileName.padEnd(20)} ${rows.length - 1} data rows`);
}

mkdirSync(OUT_DIR, { recursive: true });
const table = [HEADERS, ...ROWS];
writeBook("test-catalog.xlsx", table, "xlsx");
writeBook("test-catalog.xls", table, "biff8");
writeCsv("test-catalog.csv", table);
writeBook("test-no-sn.xlsx", [HEADERS.map((h) => (h === "SN" ? "Серійний номер" : h)), ...ROWS.slice(0, 3)], "xlsx");
writeBook("test-empty.xlsx", [HEADERS], "xlsx");
console.log(`Written to ${OUT_DIR}`);

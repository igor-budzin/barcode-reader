import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOT_DESCRIPTION,
  BOT_SHORT_DESCRIPTION,
  MAX_CAPTION_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_SHORT_DESCRIPTION_LENGTH,
  NO_CATALOG_NOTE,
  albumNothingFoundText,
  escapeHtml,
  resultCaption,
} from "./format";

describe("escapeHtml", () => {
  it("escapes the characters Telegram HTML treats specially", () => {
    assert.equal(escapeHtml(`a<b>&"c"`), `a&lt;b&gt;&amp;"c"`);
  });
});

describe("resultCaption", () => {
  it("without a catalog: the code count, closed by the no-catalog note", () => {
    const caption = resultCaption({ codes: 2, lookup: undefined });
    assert.equal(caption, `Зчитано штрихкодів: <b>2</b>\n\n${NO_CATALOG_NOTE}`);
  });

  it("with a catalog: rows found and codes missing from it", () => {
    const caption = resultCaption({ codes: 3, lookup: { rows: 2, missing: 1 } });
    assert.match(caption, /Знайдено у вашій таблиці рядків: <b>2<\/b>/);
    assert.match(caption, /Немає у таблиці \(у файлі лише SN\): <b>1<\/b>/);
    assert.doesNotMatch(caption, /не завантажено/);
  });

  it("leaves out the missing line when every code is in the catalog", () => {
    assert.doesNotMatch(resultCaption({ codes: 1, lookup: { rows: 1, missing: 0 } }), /Немає у таблиці/);
  });

  it("for an album: the photo count, and which photos had no codes or failed", () => {
    const caption = resultCaption({
      codes: 4,
      lookup: { rows: 4, missing: 0 },
      album: { photos: 5, withoutCodes: [2], failed: [4, 5] },
    });
    assert.match(caption, /^Фото в альбомі: 5\n/);
    assert.match(caption, /Без штрихкодів: фото 2/);
    assert.match(caption, /Не вдалося обробити: фото 4, 5/);
  });

  it("stays within Telegram's caption limit for the largest album", () => {
    const all = Array.from({ length: 10 }, (_, i) => i + 1);
    const caption = resultCaption({
      codes: 999,
      lookup: undefined,
      album: { photos: 10, withoutCodes: all, failed: all },
    });
    assert.ok(caption.length <= MAX_CAPTION_LENGTH, `${caption.length} chars`);
  });
});

describe("albumNothingFoundText", () => {
  it("names the photos that failed, if any", () => {
    assert.match(albumNothingFoundText([1, 3]), /Не вдалося обробити: фото 1, 3/);
    assert.doesNotMatch(albumNothingFoundText([]), /Не вдалося/);
  });
});

describe("bot descriptions", () => {
  it("fit Telegram's limits and contain no HTML (they are plain text)", () => {
    assert.ok(BOT_DESCRIPTION.length <= MAX_DESCRIPTION_LENGTH, `${BOT_DESCRIPTION.length} chars`);
    assert.ok(BOT_SHORT_DESCRIPTION.length <= MAX_SHORT_DESCRIPTION_LENGTH, `${BOT_SHORT_DESCRIPTION.length} chars`);
    assert.doesNotMatch(BOT_DESCRIPTION + BOT_SHORT_DESCRIPTION, /<\/?[a-z]/);
  });
});

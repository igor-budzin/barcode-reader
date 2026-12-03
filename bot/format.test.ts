import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Found } from "../src/decode";
import {
  BOT_DESCRIPTION,
  BOT_SHORT_DESCRIPTION,
  MAX_DESCRIPTION_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_SHORT_DESCRIPTION_LENGTH,
  NOTHING_FOUND_TEXT,
  escapeHtml,
  formatResults,
  splitMessage,
} from "./format";

const found = (text: string, format = "Code128"): Found => ({
  text,
  format,
  pass: "default",
  corners: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ],
});

describe("escapeHtml", () => {
  it("escapes the characters Telegram HTML treats specially", () => {
    assert.equal(escapeHtml(`a<b>&"c"`), `a&lt;b&gt;&amp;"c"`);
  });
});

describe("formatResults", () => {
  it("returns the hint when nothing is found", () => {
    assert.deepEqual(formatResults([]), [NOTHING_FOUND_TEXT]);
  });

  it("lists one code without the copy-all block", () => {
    const [text, ...rest] = formatResults([found("803AF4A935B0")]);
    assert.equal(rest.length, 0);
    assert.match(text, /<code>803AF4A935B0<\/code>/);
    assert.doesNotMatch(text, /<pre>/);
  });

  it("adds a copy-all block for several codes", () => {
    const [text] = formatResults([found("803AF4A935B0"), found("NY3VKG400169")]);
    assert.match(text, /<b>2<\/b>/);
    assert.match(text, /<pre>803AF4A935B0\nNY3VKG400169<\/pre>/);
  });

  it("escapes barcode content", () => {
    const [text] = formatResults([found("<script>&", "QRCode")]);
    assert.match(text, /<code>&lt;script&gt;&amp;<\/code>/);
  });

  it("keeps every message within Telegram's limit", () => {
    const many = Array.from({ length: 16 }, (_, i) => found(`${i}`.repeat(900), "QRCode"));
    const messages = formatResults(many);
    assert.ok(messages.length > 1);
    for (const m of messages) assert.ok(m.length <= MAX_MESSAGE_LENGTH, `message of ${m.length} chars`);
  });
});

describe("splitMessage", () => {
  it("breaks only between lines", () => {
    assert.deepEqual(splitMessage(["aaaa", "bbbb", "cc"], 9), ["aaaa\nbbbb", "cc"]);
  });

  it("shortens a single over-long line to plain text", () => {
    const [only] = splitMessage([`<pre>${"x".repeat(50)}</pre>`], 20);
    assert.equal(only.length, 20);
    assert.doesNotMatch(only, /</);
  });

  it("does not leave a cut entity", () => {
    const [only] = splitMessage([`${"x".repeat(15)}&amp;&amp;`], 20);
    assert.doesNotMatch(only, /&[a-z]*\s…$/);
  });
});

describe("bot descriptions", () => {
  it("fit Telegram's limits and contain no HTML (they are plain text)", () => {
    assert.ok(BOT_DESCRIPTION.length <= MAX_DESCRIPTION_LENGTH, `${BOT_DESCRIPTION.length} chars`);
    assert.ok(BOT_SHORT_DESCRIPTION.length <= MAX_SHORT_DESCRIPTION_LENGTH, `${BOT_SHORT_DESCRIPTION.length} chars`);
    assert.doesNotMatch(BOT_DESCRIPTION + BOT_SHORT_DESCRIPTION, /<\/?[a-z]/);
  });
});

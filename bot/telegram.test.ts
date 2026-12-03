import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TelegramApiError, TelegramBotApi } from "./telegram";

const TOKEN = "123:token";

/** A fetch that records requests and answers like the Bot API. */
function fakeFetch(answer: object = { ok: true, result: true }) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("TelegramBotApi", () => {
  it("sends JSON for ordinary methods", async () => {
    const { calls, fetchFn } = fakeFetch();
    await new TelegramBotApi(TOKEN, fetchFn).sendMessage({ chat_id: 1, text: "hi" });
    assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { chat_id: 1, text: "hi" });
  });

  it("uploads a document as multipart, with objects as JSON fields", async () => {
    const { calls, fetchFn } = fakeFetch();
    await new TelegramBotApi(TOKEN, fetchFn).sendDocument({
      chat_id: 42,
      document: { fileName: "sn.xlsx", mimeType: "application/test", bytes: new Uint8Array([1, 2, 3]) },
      caption: "<b>3</b>",
      parse_mode: "HTML",
      reply_parameters: { message_id: 7 },
    });
    const form = calls[0].init?.body;
    assert.ok(form instanceof FormData);
    assert.equal(form.get("chat_id"), "42");
    assert.equal(form.get("caption"), "<b>3</b>");
    assert.deepEqual(JSON.parse(String(form.get("reply_parameters"))), { message_id: 7 });
    const file = form.get("document");
    assert.ok(file instanceof File);
    assert.equal(file.name, "sn.xlsx");
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3]);
    assert.equal(calls[0].init?.headers, undefined);
  });

  it("throws a typed error when the API refuses", async () => {
    const { fetchFn } = fakeFetch({ ok: false, error_code: 400, description: "Bad Request: file is empty" });
    await assert.rejects(
      new TelegramBotApi(TOKEN, fetchFn).sendMessage({ chat_id: 1, text: "" }),
      (err: unknown) => err instanceof TelegramApiError && err.errorCode === 400,
    );
  });
});

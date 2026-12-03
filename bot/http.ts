/**
 * HTTP request handling for the webhook server, separate from the entry
 * point so tests can drive it without a real socket or Telegram.
 *
 *   POST /webhook  Telegram updates; checked against the secret token
 *   GET  /health   liveness for the hosting platform
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { TgUpdate } from "./telegram";

export const WEBHOOK_PATH = "/webhook";
export const HEALTH_PATH = "/health";
const SECRET_HEADER = "x-telegram-bot-api-secret-token";
/** Updates are small JSON documents; files are fetched separately. */
const MAX_BODY_BYTES = 1024 * 1024;

export interface WebhookDeps {
  readonly webhookSecret: string;
  /**
   * Called for each accepted update after the 200 response is sent.
   * Must not throw synchronously; errors of the returned promise are the
   * caller's to handle.
   */
  readonly onUpdate: (update: TgUpdate) => void;
}

/** Remembers recent update IDs, so Telegram's redelivery of an update is processed once. */
export function createRecentIds(capacity: number) {
  const ids = new Set<number>();
  return {
    /** Returns `true` the first time an ID is seen. */
    add(id: number): boolean {
      if (ids.has(id)) return false;
      ids.add(id);
      if (ids.size > capacity) ids.delete(ids.values().next().value as number);
      return true;
    },
  };
}

export function createRequestListener(deps: WebhookDeps) {
  const seen = createRecentIds(1000);
  const expectedSecret = Buffer.from(deps.webhookSecret);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === HEALTH_PATH && (req.method === "GET" || req.method === "HEAD")) {
      return send(res, 200, "ok");
    }
    if (path !== WEBHOOK_PATH) return send(res, 404, "not found");
    if (req.method !== "POST") return send(res, 405, "method not allowed");
    if (!secretMatches(req.headers[SECRET_HEADER], expectedSecret)) return send(res, 401, "unauthorized");

    let update: TgUpdate;
    try {
      update = parseUpdate(await readBody(req, MAX_BODY_BYTES));
    } catch {
      return send(res, 400, "bad request");
    }

    // Answer first: decoding takes seconds, and Telegram redelivers updates
    // whose webhook call is slow or fails.
    send(res, 200, "ok");
    if (seen.add(update.update_id)) deps.onUpdate(update);
  };
}

function secretMatches(header: string | string[] | undefined, expected: Buffer): boolean {
  if (typeof header !== "string") return false;
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

class BodyTooLargeError extends Error {
  readonly _tag = "BodyTooLargeError";
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > limit) throw new BodyTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseUpdate(body: string): TgUpdate {
  const value: unknown = JSON.parse(body);
  if (typeof value !== "object" || value === null || typeof (value as { update_id?: unknown }).update_id !== "number") {
    throw new TypeError("not a Telegram update");
  }
  return value as TgUpdate;
}

function send(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(body);
}

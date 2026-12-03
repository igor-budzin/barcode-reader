import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { createRecentIds, createRequestListener } from "./http";
import type { TgUpdate } from "./telegram";

const SECRET = "test-secret-0123456789";

describe("webhook HTTP listener", () => {
  let server: Server;
  let base: string;
  let received: TgUpdate[] = [];

  before(async () => {
    const listener = createRequestListener({ webhookSecret: SECRET, onUpdate: (u) => received.push(u) });
    server = createServer((req, res) => void listener(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    received = [];
  });

  const post = (body: string, secret: string | null = SECRET) =>
    fetch(`${base}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) },
      body,
    });

  it("serves the health check", async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
  });

  it("accepts an update with the right secret", async () => {
    const res = await post(JSON.stringify({ update_id: 42, message: { message_id: 1 } }));
    assert.equal(res.status, 200);
    assert.deepEqual(received.map((u) => u.update_id), [42]);
  });

  it("rejects a missing or wrong secret", async () => {
    assert.equal((await post(`{"update_id":1}`, null)).status, 401);
    assert.equal((await post(`{"update_id":1}`, "wrong-secret-0123456789")).status, 401);
    assert.equal(received.length, 0);
  });

  it("rejects malformed bodies", async () => {
    assert.equal((await post("not json")).status, 400);
    assert.equal((await post(`{"no_update_id":true}`)).status, 400);
    assert.equal(received.length, 0);
  });

  it("processes a redelivered update once", async () => {
    await post(JSON.stringify({ update_id: 7 }));
    await post(JSON.stringify({ update_id: 7 }));
    assert.equal(received.length, 1);
  });

  it("returns 404 and 405 for other routes and methods", async () => {
    assert.equal((await fetch(`${base}/other`)).status, 404);
    assert.equal((await fetch(`${base}/webhook`)).status, 405);
  });
});

describe("createRecentIds", () => {
  it("forgets the oldest ID past capacity", () => {
    const ids = createRecentIds(2);
    assert.equal(ids.add(1), true);
    assert.equal(ids.add(1), false);
    ids.add(2);
    ids.add(3);
    assert.equal(ids.add(1), true);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { join, resolve } from "node:path";
import { ConfigError, loadConfig, parseUserIds, resolveUploadsDir } from "./config";

const VALID = {
  BOT_TOKEN: "123456789:AAEhBP0av28N6k8cY2t1x_valid-token-xyz",
  WEBHOOK_SECRET: "0123456789abcdef_-XYZ",
  ALLOWED_USER_IDS: "111, 222",
};

describe("loadConfig", () => {
  it("parses a valid environment with the default port", () => {
    const config = loadConfig(VALID);
    assert.equal(config.botToken, VALID.BOT_TOKEN);
    assert.equal(config.webhookSecret, VALID.WEBHOOK_SECRET);
    assert.deepEqual([...config.allowedUserIds], [111, 222]);
    assert.equal(config.port, 3000);
  });

  it("reads PORT", () => {
    assert.equal(loadConfig({ ...VALID, PORT: "8080" }).port, 8080);
  });

  for (const [name, env] of [
    ["BOT_TOKEN", { ...VALID, BOT_TOKEN: undefined }],
    ["BOT_TOKEN", { ...VALID, BOT_TOKEN: "not-a-token" }],
    ["WEBHOOK_SECRET", { ...VALID, WEBHOOK_SECRET: "short" }],
    ["WEBHOOK_SECRET", { ...VALID, WEBHOOK_SECRET: "has spaces in it, not allowed" }],
    ["ALLOWED_USER_IDS", { ...VALID, ALLOWED_USER_IDS: " " }],
    ["PORT", { ...VALID, PORT: "70000" }],
  ] as const) {
    it(`rejects a bad ${name}`, () => {
      assert.throws(
        () => loadConfig(env),
        (err: unknown) => err instanceof ConfigError && err.variable === name,
      );
    });
  }
});

describe("parseUserIds", () => {
  it("accepts commas, spaces and newlines", () => {
    assert.deepEqual([...parseUserIds("1,2 3\n4,,")], [1, 2, 3, 4]);
  });

  it("rejects non-numeric entries such as @usernames", () => {
    assert.throws(() => parseUserIds("123,@someone"), ConfigError);
  });
});

describe("resolveUploadsDir", () => {
  const cwd = resolve("/app");

  it("defaults to uploads/ in the working directory", () => {
    assert.equal(resolveUploadsDir({}, cwd), join(cwd, "uploads"));
  });

  it("uses uploads/ on the Railway volume when one is attached", () => {
    assert.equal(resolveUploadsDir({ RAILWAY_VOLUME_MOUNT_PATH: "/data" }, cwd), join("/data", "uploads"));
  });

  it("lets UPLOADS_DIR override both", () => {
    assert.equal(
      resolveUploadsDir({ UPLOADS_DIR: "files", RAILWAY_VOLUME_MOUNT_PATH: "/data" }, cwd),
      join(cwd, "files"),
    );
  });
});

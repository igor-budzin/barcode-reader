/**
 * Entry point of the Telegram bot: wires config, Telegram client, decoder
 * and HTTP server together.
 *
 *   npm start           (production; Railway runs this)
 *   npm run bot         (same, locally; reads .env if present)
 *
 * The server only reacts to webhook calls and makes no background network
 * traffic, so Railway's Serverless mode can put it to sleep when idle.
 */
import { createServer } from "node:http";
import { decodeImage } from "../src/decode";
import { prepareZXingNode, readBarcodesNode } from "../src/zxing-node";
import { createFileCatalogStore } from "./catalog-store";
import { ConfigError, loadConfig } from "./config";
import { createBot, describe, type Logger } from "./handler";
import { createRequestListener } from "./http";
import { toImg } from "./image";
import { createSerialQueue } from "./queue";
import { type SpreadsheetFormat, parseCatalog } from "./spreadsheet";
import { TelegramBotApi } from "./telegram";

/** One JSON object per line: readable in Railway's log viewer and filterable. */
const log: Logger = {
  info: (message, fields) => console.log(JSON.stringify({ level: "info", message, ...fields })),
  error: (message, fields) => console.error(JSON.stringify({ level: "error", message, ...fields })),
};

/** How long a shutdown waits for queued images and albums before exiting anyway. */
const SHUTDOWN_GRACE_MS = 20_000;

function main(): void {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error("invalid configuration", { variable: err.variable, error: err.message });
      process.exit(1);
    }
    throw err;
  }

  prepareZXingNode();
  const telegram = new TelegramBotApi(config.botToken);
  const queue = createSerialQueue();

  const decode = (bytes: Uint8Array) =>
    queue.run(async () => (await decodeImage(await toImg(bytes), readBarcodesNode, { deep: true })).results);
  // Parsing a large workbook is also CPU- and memory-heavy, so it shares the decode queue.
  const parseSpreadsheet = (bytes: Uint8Array, format: SpreadsheetFormat) =>
    queue.run(async () => parseCatalog(bytes, format));
  const catalogs = createFileCatalogStore({ dir: config.uploadsDir, parse: parseSpreadsheet });

  const bot = createBot({
    telegram,
    allowedUserIds: config.allowedUserIds,
    decode,
    parseSpreadsheet,
    catalogs,
    log,
  });

  const listener = createRequestListener({
    webhookSecret: config.webhookSecret,
    onUpdate: (update) => {
      bot.handleUpdate(update).catch((err: unknown) =>
        log.error("update failed", { updateId: update.update_id, error: describe(err) }),
      );
    },
  });

  const server = createServer((req, res) => {
    listener(req, res).catch((err: unknown) => {
      log.error("request failed", { error: describe(err) });
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  server.listen(config.port, () => {
    log.info("listening", {
      port: config.port,
      allowedUsers: config.allowedUserIds.size,
      uploadsDir: config.uploadsDir,
    });
  });

  const shutdown = (signal: string) => {
    log.info("shutting down", { signal, queued: queue.size });
    server.close();
    const timeout = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
    timeout.unref();
    // Albums still waiting for photos are processed now; their decodes go through the queue.
    void bot
      .idle()
      .then(() => queue.idle())
      .then(() => process.exit(0));
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

main();

import { join, resolve } from "node:path";

/**
 * Bot configuration from environment variables, validated once at startup.
 * Any missing or malformed value is a `ConfigError`, so the process fails
 * fast instead of misbehaving on the first message.
 */

/** A required environment variable is missing or invalid. */
export class ConfigError extends Error {
  readonly _tag = "ConfigError";
  constructor(
    /** Name of the offending environment variable. */
    readonly variable: string,
    message: string,
  ) {
    super(`${variable}: ${message}`);
    this.name = "ConfigError";
  }
}

/** What every bot entry point needs to talk to the Bot API. */
export interface TelegramCredentials {
  /** Token from @BotFather. */
  readonly botToken: string;
  /** Sent by Telegram in `X-Telegram-Bot-Api-Secret-Token` on every webhook call. */
  readonly webhookSecret: string;
}

export interface BotConfig extends TelegramCredentials {
  /** Telegram user IDs allowed to use the bot. */
  readonly allowedUserIds: ReadonlySet<number>;
  /** HTTP port for the webhook server. */
  readonly port: number;
  /** Absolute path of the directory holding users' uploaded spreadsheets. */
  readonly uploadsDir: string;
}

type Env = Readonly<Record<string, string | undefined>>;

const BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{30,}$/;
/** Telegram's rule for `secret_token`: 1–256 of A-Z, a-z, 0-9, `_`, `-`. */
const WEBHOOK_SECRET_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
const DEFAULT_PORT = 3000;

export function readTelegramCredentials(env: Env): TelegramCredentials {
  const botToken = required(env, "BOT_TOKEN");
  if (!BOT_TOKEN_PATTERN.test(botToken)) {
    throw new ConfigError("BOT_TOKEN", "expected the <id>:<secret> token from @BotFather");
  }
  const webhookSecret = required(env, "WEBHOOK_SECRET");
  if (!WEBHOOK_SECRET_PATTERN.test(webhookSecret)) {
    throw new ConfigError("WEBHOOK_SECRET", "expected 16–256 characters of A-Z, a-z, 0-9, _ or -");
  }
  return { botToken, webhookSecret };
}

export function loadConfig(env: Env): BotConfig {
  return {
    ...readTelegramCredentials(env),
    allowedUserIds: parseUserIds(required(env, "ALLOWED_USER_IDS")),
    port: parsePort(env.PORT),
    uploadsDir: resolveUploadsDir(env),
  };
}

/**
 * Where uploaded spreadsheets are kept:
 * 1. `UPLOADS_DIR`, if set;
 * 2. `uploads/` on the Railway volume, whose mount path Railway provides as
 *    `RAILWAY_VOLUME_MOUNT_PATH` when a volume is attached;
 * 3. `uploads/` in the working directory (local runs).
 */
export function resolveUploadsDir(env: Env, cwd = process.cwd()): string {
  const explicit = env.UPLOADS_DIR?.trim();
  if (explicit) return resolve(cwd, explicit);
  const volume = env.RAILWAY_VOLUME_MOUNT_PATH?.trim();
  if (volume) return join(volume, "uploads");
  return resolve(cwd, "uploads");
}

/** Parses a comma- or whitespace-separated list of numeric Telegram user IDs. */
export function parseUserIds(raw: string): ReadonlySet<number> {
  const ids = new Set<number>();
  for (const part of raw.split(/[\s,]+/)) {
    if (part === "") continue;
    if (!/^\d+$/.test(part)) {
      throw new ConfigError("ALLOWED_USER_IDS", `"${part}" is not a numeric Telegram user ID`);
    }
    ids.add(Number(part));
  }
  if (ids.size === 0) throw new ConfigError("ALLOWED_USER_IDS", "list at least one user ID");
  return ids;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError("PORT", `"${raw}" is not a valid port`);
  }
  return port;
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(name, "is not set");
  return value;
}

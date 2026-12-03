/**
 * Points the Telegram bot at the deployed webhook and sets its command menu
 * and its descriptions (the text a new user sees before tapping Start).
 * Run once per deployment URL (not on every deploy).
 *
 *   npm run bot:webhook -- https://your-service.up.railway.app
 *   npm run bot:webhook -- --info      show the current webhook status
 *   npm run bot:webhook -- --delete    remove the webhook
 *
 * Needs BOT_TOKEN and WEBHOOK_SECRET (same values as the server), from the
 * environment or a local .env file.
 */
import { ConfigError, readTelegramCredentials } from "../bot/config";
import { BOT_DESCRIPTION, BOT_SHORT_DESCRIPTION } from "../bot/format";
import { WEBHOOK_PATH } from "../bot/http";
import { TelegramApiError, TelegramBotApi } from "../bot/telegram";

const USAGE = "Usage: npm run bot:webhook -- <https://public-base-url> | --info | --delete";

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg) throw new UsageError(USAGE);

  const { botToken, webhookSecret } = readTelegramCredentials(process.env);
  const api = new TelegramBotApi(botToken);

  if (arg === "--delete") {
    await api.deleteWebhook();
    console.log("Webhook removed.");
  } else if (arg !== "--info") {
    const url = webhookUrl(arg);
    await api.setWebhook({
      url,
      secret_token: webhookSecret,
      // callback_query: the /stop confirmation buttons; my_chat_member: the user blocking the bot.
      allowed_updates: ["message", "callback_query", "my_chat_member"],
      // The server decodes one image at a time; more parallel calls would only queue.
      max_connections: 1,
    });
    await api.setMyCommands([
      { command: "start", description: "Як користуватися ботом" },
      { command: "help", description: "Підказки щодо фото" },
      { command: "stop", description: "Зупинити бота й видалити Excel-файл" },
    ]);
    await api.setMyDescription(BOT_DESCRIPTION);
    await api.setMyShortDescription(BOT_SHORT_DESCRIPTION);
    console.log(`Webhook set to ${url}`);
  }

  const info = await api.getWebhookInfo();
  console.log(JSON.stringify(info, null, 2));
}

class UsageError extends Error {
  readonly _tag = "UsageError";
}

function webhookUrl(base: string): string {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new UsageError(`Not a URL: ${base}\n${USAGE}`);
  }
  if (url.protocol !== "https:") throw new UsageError("Telegram requires an https:// webhook URL.");
  url.pathname = url.pathname.replace(/\/+$/, "") + WEBHOOK_PATH;
  return url.toString();
}

main().catch((err: unknown) => {
  if (err instanceof UsageError || err instanceof ConfigError || err instanceof TelegramApiError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
});

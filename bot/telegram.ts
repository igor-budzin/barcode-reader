/**
 * Minimal typed Telegram Bot API client over `fetch`.
 *
 * Only the methods the bot uses are wrapped; the types below
 * describe only the fields the bot reads. See https://core.telegram.org/bots/api.
 */

// ---------------------------------------------------------------------------
// Bot API types (subset)
// ---------------------------------------------------------------------------

export interface TgUser {
  readonly id: number;
  readonly is_bot: boolean;
  readonly first_name: string;
  readonly username?: string;
}

export interface TgChat {
  readonly id: number;
  readonly type: "private" | "group" | "supergroup" | "channel";
}

export interface TgPhotoSize {
  readonly file_id: string;
  readonly file_unique_id: string;
  readonly width: number;
  readonly height: number;
  readonly file_size?: number;
}

export interface TgDocument {
  readonly file_id: string;
  readonly file_unique_id: string;
  readonly file_name?: string;
  readonly mime_type?: string;
  readonly file_size?: number;
}

export interface TgMessage {
  readonly message_id: number;
  readonly from?: TgUser;
  readonly chat: TgChat;
  readonly date: number;
  readonly text?: string;
  readonly caption?: string;
  /** Sizes of a compressed photo, smallest first. */
  readonly photo?: readonly TgPhotoSize[];
  readonly document?: TgDocument;
  /** Shared by the messages of one album. */
  readonly media_group_id?: string;
}

/** A press on an inline keyboard button. */
export interface TgCallbackQuery {
  readonly id: string;
  readonly from: TgUser;
  /** The message the button was attached to; absent if it is too old. */
  readonly message?: TgMessage;
  readonly data?: string;
}

export interface TgChatMember {
  /** `kicked` for the bot itself means the user blocked it. */
  readonly status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";
  readonly user: TgUser;
}

/** The bot's own membership changed; in a private chat: the user blocked or unblocked it. */
export interface TgChatMemberUpdated {
  readonly chat: TgChat;
  readonly from: TgUser;
  readonly date: number;
  readonly old_chat_member: TgChatMember;
  readonly new_chat_member: TgChatMember;
}

export interface TgUpdate {
  readonly update_id: number;
  readonly message?: TgMessage;
  readonly callback_query?: TgCallbackQuery;
  readonly my_chat_member?: TgChatMemberUpdated;
}

export interface TgFile {
  readonly file_id: string;
  readonly file_unique_id: string;
  readonly file_size?: number;
  /** Present when the file can be downloaded (≤ 20 MB). */
  readonly file_path?: string;
}

export interface TgWebhookInfo {
  readonly url: string;
  readonly pending_update_count: number;
  readonly last_error_date?: number;
  readonly last_error_message?: string;
  readonly max_connections?: number;
  readonly allowed_updates?: readonly string[];
}

export interface TgBotCommand {
  readonly command: string;
  readonly description: string;
}

export interface ReplyParameters {
  readonly message_id: number;
  readonly allow_sending_without_reply?: boolean;
}

/** A custom keyboard shown in place of the phone keyboard; a tap sends the button text. */
export interface ReplyKeyboardMarkup {
  readonly keyboard: readonly (readonly { readonly text: string }[])[];
  readonly resize_keyboard?: boolean;
  /** Keep the keyboard shown after use instead of collapsing it. */
  readonly is_persistent?: boolean;
}

/** Removes a custom keyboard. */
export interface ReplyKeyboardRemove {
  readonly remove_keyboard: true;
}

/** Buttons under a message; a press sends a callback query with the button's data. */
export interface InlineKeyboardMarkup {
  readonly inline_keyboard: readonly (readonly { readonly text: string; readonly callback_data: string }[])[];
}

export type ReplyMarkup = ReplyKeyboardMarkup | ReplyKeyboardRemove | InlineKeyboardMarkup;

export interface EditMessageTextParams {
  readonly chat_id: number;
  readonly message_id: number;
  readonly text: string;
  readonly parse_mode?: "HTML";
  /** Omit to remove the message's inline buttons. */
  readonly reply_markup?: InlineKeyboardMarkup;
}

export interface SendMessageParams {
  readonly chat_id: number;
  readonly text: string;
  readonly parse_mode?: "HTML";
  readonly reply_parameters?: ReplyParameters;
  readonly link_preview_options?: { readonly is_disabled: boolean };
  readonly reply_markup?: ReplyMarkup;
}

export interface SendDocumentParams {
  readonly chat_id: number;
  readonly document: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array };
  readonly caption?: string;
  readonly parse_mode?: "HTML";
  readonly reply_parameters?: ReplyParameters;
  readonly reply_markup?: ReplyKeyboardMarkup;
}

export interface SetWebhookParams {
  readonly url: string;
  readonly secret_token: string;
  readonly allowed_updates: readonly string[];
  readonly max_connections?: number;
  readonly drop_pending_updates?: boolean;
}

/** Largest file the Bot API lets a bot download. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The Bot API answered `ok: false`, or the request did not reach it. */
export class TelegramApiError extends Error {
  readonly _tag = "TelegramApiError";
  constructor(
    readonly method: string,
    /** HTTP-like error code from Telegram; `undefined` for network failures. */
    readonly errorCode: number | undefined,
    readonly description: string,
    options?: ErrorOptions,
  ) {
    super(`Telegram ${method} failed${errorCode === undefined ? "" : ` (${errorCode})`}: ${description}`, options);
    this.name = "TelegramApiError";
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** What the update handler needs. Kept narrow so tests can fake it. */
export interface TelegramClient {
  sendMessage(params: SendMessageParams): Promise<void>;
  /** Uploads a file to the chat. */
  sendDocument(params: SendDocumentParams): Promise<void>;
  sendChatAction(chatId: number, action: "typing" | "upload_document"): Promise<void>;
  /** Replaces the text of a message the bot sent, removing its inline buttons unless new ones are given. */
  editMessageText(params: EditMessageTextParams): Promise<void>;
  /** Deletes a message the bot sent (possible for 48 hours). */
  deleteMessage(chatId: number, messageId: number): Promise<void>;
  /** Acknowledges a button press, so the client stops showing a progress indicator. */
  answerCallbackQuery(callbackQueryId: string): Promise<void>;
  /** Downloads a file by `file_id`. */
  downloadFile(fileId: string): Promise<Uint8Array>;
}

type FetchFn = typeof fetch;

interface ApiResponse<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

const API_ROOT = "https://api.telegram.org";

export class TelegramBotApi implements TelegramClient {
  readonly #token: string;
  readonly #fetch: FetchFn;

  constructor(token: string, fetchFn: FetchFn = fetch) {
    this.#token = token;
    this.#fetch = fetchFn;
  }

  async sendMessage(params: SendMessageParams): Promise<void> {
    await this.#call("sendMessage", params);
  }

  async sendDocument(params: SendDocumentParams): Promise<void> {
    const { document, ...fields } = params;
    // A file upload has to be multipart; every other field is sent as text, objects as JSON.
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      if (value !== undefined) form.append(name, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    form.append("document", new Blob([document.bytes.slice()], { type: document.mimeType }), document.fileName);
    await this.#call("sendDocument", form);
  }

  async sendChatAction(chatId: number, action: "typing" | "upload_document"): Promise<void> {
    await this.#call("sendChatAction", { chat_id: chatId, action });
  }

  async editMessageText(params: EditMessageTextParams): Promise<void> {
    await this.#call("editMessageText", params);
  }

  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    await this.#call("deleteMessage", { chat_id: chatId, message_id: messageId });
  }

  async answerCallbackQuery(callbackQueryId: string): Promise<void> {
    await this.#call("answerCallbackQuery", { callback_query_id: callbackQueryId });
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    const file = await this.#call<TgFile>("getFile", { file_id: fileId });
    if (!file.file_path) throw new TelegramApiError("getFile", undefined, "file is not downloadable");
    // The URL contains the bot token: never log it.
    const url = `${API_ROOT}/file/bot${this.#token}/${file.file_path}`;
    let response: Response;
    try {
      response = await this.#fetch(url);
    } catch (cause) {
      throw new TelegramApiError("downloadFile", undefined, "network error", { cause });
    }
    if (!response.ok) throw new TelegramApiError("downloadFile", response.status, response.statusText);
    return new Uint8Array(await response.arrayBuffer());
  }

  async setWebhook(params: SetWebhookParams): Promise<void> {
    await this.#call("setWebhook", params);
  }

  async deleteWebhook(): Promise<void> {
    await this.#call("deleteWebhook", {});
  }

  getWebhookInfo(): Promise<TgWebhookInfo> {
    return this.#call<TgWebhookInfo>("getWebhookInfo", {});
  }

  async setMyCommands(commands: readonly TgBotCommand[]): Promise<void> {
    await this.#call("setMyCommands", { commands });
  }

  /** Text shown in an empty chat with the bot, above the Start button. Plain text, up to 512 characters. */
  async setMyDescription(description: string): Promise<void> {
    await this.#call("setMyDescription", { description });
  }

  /** Text shown on the bot's profile and with shared links. Plain text, up to 120 characters. */
  async setMyShortDescription(shortDescription: string): Promise<void> {
    await this.#call("setMyShortDescription", { short_description: shortDescription });
  }

  /** Calls a Bot API method with a JSON body, or a multipart body when `params` is `FormData`. */
  async #call<T = true>(method: string, params: object | FormData): Promise<T> {
    // fetch sets the multipart content type, with its boundary, itself.
    const init: RequestInit =
      params instanceof FormData
        ? { method: "POST", body: params }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params) };
    let response: Response;
    try {
      response = await this.#fetch(`${API_ROOT}/bot${this.#token}/${method}`, init);
    } catch (cause) {
      throw new TelegramApiError(method, undefined, "network error", { cause });
    }
    let body: ApiResponse<T>;
    try {
      body = (await response.json()) as ApiResponse<T>;
    } catch (cause) {
      throw new TelegramApiError(method, response.status, "response is not JSON", { cause });
    }
    if (!body.ok || body.result === undefined) {
      throw new TelegramApiError(method, body.error_code ?? response.status, body.description ?? "unknown error");
    }
    return body.result;
  }
}

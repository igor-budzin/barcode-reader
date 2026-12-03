import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Found } from "../src/decode";
import type { CatalogStore, StoredCatalog } from "./catalog-store";
import {
  ERROR_TEXT,
  HELP_TEXT,
  NOTHING_FOUND_TEXT,
  NOT_AN_IMAGE_TEXT,
  NO_CATALOG_WARNING,
  STOP_CANCELLED_TEXT,
  TOO_LARGE_TEXT,
  UNSUPPORTED_IMAGE_TEXT,
  UPLOAD_BUTTON_TEXT,
} from "./format";
import {
  MAIN_KEYBOARD,
  STOP_CANCEL_DATA,
  STOP_CONFIRM_DATA,
  createBot,
  imageSource,
  resultFileName,
  type HandlerDeps,
} from "./handler";
import { UnsupportedImageError } from "./image";
import { PHOTO_COLUMN_HEADER, parseCatalog, type Catalog } from "./spreadsheet";
import type {
  EditMessageTextParams,
  SendDocumentParams,
  SendMessageParams,
  TelegramClient,
  TgMessage,
  TgUpdate,
} from "./telegram";
import * as XLSX from "xlsx";

const ALLOWED = 111;
const STRANGER = 999;

function message(overrides: Partial<TgMessage> & { fromId?: number } = {}): TgUpdate {
  const { fromId = ALLOWED, ...rest } = overrides;
  return {
    update_id: 1,
    message: {
      message_id: 10,
      from: { id: fromId, is_bot: false, first_name: "Test" },
      chat: { id: fromId, type: "private" },
      date: 0,
      ...rest,
    },
  };
}

const csv = (text: string) => new TextEncoder().encode(text);
const CATALOG_CSV = "Model,SN,Qty\nFiberHome switch,NY3VKG400169,1\nBattery,YL0440166241117822,2\nPSU,24111805549,3\n";
const CATALOG = parseCatalog(csv(CATALOG_CSV), "csv");

/** An in-memory `CatalogStore`. */
function memoryStore(initial?: Catalog): CatalogStore & { saved: string[] } {
  const stored = new Map<number, StoredCatalog>();
  const meta = (fileName: string) =>
    ({ fileName, format: "csv", uploadedAt: "2026-12-03T18:00:00.000Z", storedFile: "x" }) as const;
  if (initial) stored.set(ALLOWED, { meta: meta("catalog.csv"), catalog: initial });
  const saved: string[] = [];
  return {
    saved,
    get: async (userId) => stored.get(userId),
    save: async (userId, file, catalog) => {
      saved.push(file.fileName);
      const entry = { meta: meta(file.fileName), catalog };
      stored.set(userId, entry);
      return entry;
    },
    remove: async (userId) => stored.delete(userId),
  };
}

interface SetupOptions {
  readonly decode?: HandlerDeps["decode"];
  readonly catalog?: Catalog;
  /** Bytes returned for every download. */
  readonly file?: Uint8Array;
  readonly onDownload?: (fileId: string) => void;
}

function setup(options: SetupOptions = {}) {
  const { decode = async () => [], catalog, file = new Uint8Array([1, 2, 3]), onDownload } = options;
  const sent: SendMessageParams[] = [];
  const documents: SendDocumentParams[] = [];
  const downloads: string[] = [];
  const errors: string[] = [];
  const edits: EditMessageTextParams[] = [];
  const deleted: number[] = [];
  const answered: string[] = [];
  const telegram: TelegramClient = {
    sendMessage: async (params) => {
      sent.push(params);
    },
    sendDocument: async (params) => {
      documents.push(params);
    },
    sendChatAction: async () => undefined,
    downloadFile: async (fileId) => {
      downloads.push(fileId);
      onDownload?.(fileId);
      return file;
    },
    editMessageText: async (params) => {
      edits.push(params);
    },
    deleteMessage: async (_chatId, messageId) => {
      deleted.push(messageId);
    },
    answerCallbackQuery: async (id) => {
      answered.push(id);
    },
  };
  const catalogs = memoryStore(catalog);
  const deps: HandlerDeps = {
    telegram,
    allowedUserIds: new Set([ALLOWED]),
    decode,
    parseSpreadsheet: async (bytes, format) => parseCatalog(bytes, format),
    catalogs,
    log: { info: () => undefined, error: (m) => errors.push(m) },
    albumQuietMs: 5,
  };
  const bot = createBot(deps);
  return {
    deps,
    bot,
    handle: (update: TgUpdate) => bot.handleUpdate(update),
    sent,
    documents,
    downloads,
    errors,
    edits,
    deleted,
    answered,
    catalogs,
    texts: () => sent.map((s) => s.text),
  };
}

const code = (text: string): Found => ({
  text,
  format: "Code128",
  pass: "default",
  corners: [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ],
});

describe("handleUpdate", () => {
  it("refuses users outside the whitelist and tells them their ID", async () => {
    const t = setup();
    await t.handle(message({ fromId: STRANGER, photo: [{ file_id: "p", file_unique_id: "u", width: 1, height: 1 }] }));
    assert.equal(t.downloads.length, 0);
    assert.match(t.texts()[0], new RegExp(`<code>${STRANGER}</code>`));
  });

  it("ignores group chats", async () => {
    const t = setup();
    const update = message({ text: "/start" });
    await t.handle({ ...update, message: { ...update.message!, chat: { id: -5, type: "group" } } });
    assert.equal(t.sent.length, 0);
  });

  it("answers /start and plain text with help", async () => {
    const t = setup();
    await t.handle(message({ text: "/start" }));
    await t.handle(message({ text: "hello" }));
    assert.deepEqual(t.texts(), [HELP_TEXT, HELP_TEXT]);
  });

  it("decodes the largest photo size and replies to the message", async () => {
    const t = setup({ catalog: CATALOG, decode: async () => [code("803AF4A935B0")] });
    await t.handle(
      message({
        photo: [
          { file_id: "small", file_unique_id: "s", width: 90, height: 120 },
          { file_id: "large", file_unique_id: "l", width: 960, height: 1280 },
          { file_id: "medium", file_unique_id: "m", width: 320, height: 427 },
        ],
      }),
    );
    assert.deepEqual(t.downloads, ["large"]);
    assert.match(t.texts()[0], /803AF4A935B0/);
    assert.equal(t.sent[0].reply_parameters?.message_id, 10);
    assert.equal(t.sent[0].parse_mode, "HTML");
  });

  it("decodes an image document (original quality)", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(message({ document: { file_id: "doc", file_unique_id: "d", mime_type: "image/jpeg" } }));
    assert.deepEqual(t.downloads, ["doc"]);
    assert.deepEqual(t.texts(), [NOTHING_FOUND_TEXT]);
  });

  it("rejects non-image documents without downloading", async () => {
    const t = setup();
    await t.handle(message({ document: { file_id: "doc", file_unique_id: "d", mime_type: "application/pdf" } }));
    assert.equal(t.downloads.length, 0);
    assert.deepEqual(t.texts(), [NOT_AN_IMAGE_TEXT]);
  });

  it("rejects files over the Bot API download limit", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(
      message({ document: { file_id: "doc", file_unique_id: "d", mime_type: "image/png", file_size: 21 * 1024 * 1024 } }),
    );
    assert.equal(t.downloads.length, 0);
    assert.deepEqual(t.texts(), [TOO_LARGE_TEXT]);
  });

  it("explains unsupported images", async () => {
    const t = setup({
      catalog: CATALOG,
      decode: async () => {
        throw new UnsupportedImageError();
      },
    });
    await t.handle(message({ document: { file_id: "doc", file_unique_id: "d", mime_type: "image/heic" } }));
    assert.deepEqual(t.texts(), [UNSUPPORTED_IMAGE_TEXT]);
    assert.equal(t.errors.length, 0);
  });

  it("logs unexpected failures and apologises", async () => {
    const t = setup({
      catalog: CATALOG,
      decode: async () => {
        throw new Error("out of memory");
      },
    });
    await t.handle(message({ document: { file_id: "doc", file_unique_id: "d", mime_type: "image/png" } }));
    assert.deepEqual(t.texts(), [ERROR_TEXT]);
    assert.equal(t.errors.length, 1);
  });

  it("attaches the upload keyboard to replies", async () => {
    const t = setup();
    await t.handle(message({ text: "/start" }));
    assert.deepEqual(t.sent[0].reply_markup, MAIN_KEYBOARD);
  });
});

describe("Excel upload", () => {
  const upload = (fileName: string, overrides: Partial<NonNullable<TgMessage["document"]>> = {}) =>
    message({ document: { file_id: "sheet", file_unique_id: "s", file_name: fileName, ...overrides } });

  it("shows instructions and that no file is loaded yet on the button", async () => {
    const t = setup();
    await t.handle(message({ text: UPLOAD_BUTTON_TEXT }));
    assert.match(t.texts()[0], /стовпець <b>SN<\/b>/);
    assert.match(t.texts()[0], /Файл ще не завантажено/);
  });

  it("shows the current file on the button", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(message({ text: UPLOAD_BUTTON_TEXT }));
    assert.match(t.texts()[0], /Поточний файл: <b>catalog\.csv<\/b>/);
    assert.match(t.texts()[0], /Рядків: 3/);
  });

  it("saves a valid spreadsheet and confirms it", async () => {
    const t = setup({ file: csv(CATALOG_CSV) });
    await t.handle(upload("stock.csv"));
    assert.deepEqual(t.catalogs.saved, ["stock.csv"]);
    assert.match(t.texts()[0], /✅/);
    assert.match(t.texts()[0], /stock\.csv/);
    assert.ok((await t.catalogs.get(ALLOWED))?.catalog.index.has("NY3VKG400169"));
  });

  it("replaces the previous file", async () => {
    const t = setup({ catalog: CATALOG, file: csv("SN\nNEW1\n") });
    await t.handle(upload("new.csv"));
    const current = await t.catalogs.get(ALLOWED);
    assert.equal(current?.meta.fileName, "new.csv");
    assert.equal(current?.catalog.rows.length, 1);
  });

  it("rejects a file without an SN column and keeps the old one", async () => {
    const t = setup({ catalog: CATALOG, file: csv("Model,Serial\nX,1\n") });
    await t.handle(upload("bad.csv"));
    assert.deepEqual(t.catalogs.saved, []);
    assert.match(t.texts()[0], /немає стовпця <b>SN<\/b>/);
    assert.equal((await t.catalogs.get(ALLOWED))?.catalog, CATALOG);
  });

  it("recognises spreadsheets by MIME type when the name has no extension", async () => {
    const t = setup({ file: csv(CATALOG_CSV) });
    await t.handle(upload("export", { mime_type: "text/csv" }));
    assert.deepEqual(t.catalogs.saved, ["export"]);
  });

  it("rejects spreadsheets over the download limit without downloading", async () => {
    const t = setup();
    await t.handle(upload("big.xlsx", { file_size: 21 * 1024 * 1024 }));
    assert.equal(t.downloads.length, 0);
    assert.deepEqual(t.texts(), [TOO_LARGE_TEXT]);
  });
});

describe("single photo", () => {
  const photo = () => message({ photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] });

  it("warns that no file is uploaded, then sends the codes as before", async () => {
    const t = setup({ decode: async () => [code("NY3VKG400169")] });
    await t.handle(photo());
    assert.equal(t.texts()[0], NO_CATALOG_WARNING);
    assert.match(t.texts()[1], /<code>NY3VKG400169<\/code>/);
  });

  it("replies with the matching row, SN first, matching case-insensitively", async () => {
    const t = setup({ catalog: CATALOG, decode: async () => [code("803AF4A935B0"), code("ny3vkg400169")] });
    await t.handle(photo());
    assert.equal(t.sent.length, 1);
    const lines = t.texts()[0].split("\n");
    assert.deepEqual(lines.slice(2), [
      "<b>SN</b>: <code>NY3VKG400169</code>",
      "<b>Model</b>: FiberHome switch",
      "<b>Qty</b>: 1",
    ]);
  });

  it("returns every row of a duplicated SN", async () => {
    const t = setup({
      catalog: parseCatalog(csv("SN,Place\nA1,shelf 1\nA1,shelf 2\n"), "csv"),
      decode: async () => [code("A1")],
    });
    await t.handle(photo());
    assert.match(t.texts()[0], /shelf 1[\s\S]*shelf 2/);
  });

  it("lists the decoded codes when none is in the file", async () => {
    const t = setup({ catalog: CATALOG, decode: async () => [code("UNKNOWN")] });
    await t.handle(photo());
    assert.match(t.texts()[0], /немає у файлі/);
    assert.match(t.texts()[0], /<code>UNKNOWN<\/code>/);
  });
});

describe("album", () => {
  const albumPhoto = (id: string, messageId: number) =>
    message({
      message_id: messageId,
      media_group_id: "g1",
      photo: [{ file_id: id, file_unique_id: id, width: 1, height: 1 }],
    });
  const codesByFile: Readonly<Record<string, Found[]>> = {
    a: [code("NY3VKG400169")],
    b: [code("NOT-IN-FILE")],
    c: [code("24111805549"), code("NY3VKG400169")],
  };

  /** Decodes by the last downloaded file, so each photo carries its own codes. */
  function albumSetup(catalog?: Catalog) {
    let last = "";
    return setup({
      catalog,
      onDownload: (fileId) => {
        last = fileId;
      },
      decode: async () => codesByFile[last] ?? [],
    });
  }

  const sendAlbum = async (t: ReturnType<typeof setup>) => {
    // Out of order on purpose: photos are numbered by message ID.
    await t.handle(albumPhoto("c", 13));
    await t.handle(albumPhoto("a", 11));
    await t.handle(albumPhoto("b", 12));
    await t.bot.idle();
  };

  it("sends one workbook with the matched rows, SN first and the photo number last", async () => {
    const t = albumSetup(CATALOG);
    await sendAlbum(t);
    assert.equal(t.sent.length, 0);
    assert.equal(t.documents.length, 1);
    const doc = t.documents[0];
    assert.match(doc.document.fileName, /^sn-\d{8}-\d{4}\.xlsx$/);
    assert.match(doc.caption ?? "", /Знайдено рядків: <b>3<\/b> \(фото зі збігами: 2 з 3\)/);
    assert.equal(doc.reply_parameters?.message_id, 11);

    const book = XLSX.read(doc.document.bytes, { type: "array" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1 });
    assert.deepEqual(rows, [
      ["SN", "Model", "Qty", PHOTO_COLUMN_HEADER],
      ["NY3VKG400169", "FiberHome switch", "1", 1],
      ["24111805549", "PSU", "3", 3],
      ["NY3VKG400169", "FiberHome switch", "1", 3],
    ]);
  });

  it("waits for the album instead of answering each photo", async () => {
    const t = albumSetup(CATALOG);
    await t.handle(albumPhoto("a", 11));
    assert.equal(t.downloads.length, 0);
    await t.bot.idle();
    assert.equal(t.documents.length, 1);
  });

  it("lists each photo's codes when nothing matches", async () => {
    const t = albumSetup(parseCatalog(csv("SN\nZZZ\n"), "csv"));
    await sendAlbum(t);
    assert.equal(t.documents.length, 0);
    assert.match(t.texts()[0], /Фото 1: <code>NY3VKG400169<\/code>/);
    assert.match(t.texts()[0], /Фото 2: <code>NOT-IN-FILE<\/code>/);
  });

  it("without a file, warns once and answers each photo with its codes", async () => {
    const t = albumSetup();
    await sendAlbum(t);
    assert.equal(t.documents.length, 0);
    assert.equal(t.texts()[0], NO_CATALOG_WARNING);
    assert.deepEqual(
      t.sent.slice(1).map((s) => s.reply_parameters?.message_id),
      [11, 12, 13],
    );
  });
});

describe("resultFileName", () => {
  it("uses Kyiv local time", () => {
    assert.equal(resultFileName(new Date("2026-12-03T18:45:00Z")), "sn-20261203-2045.xlsx");
  });
});

describe("imageSource", () => {
  it("returns none for a text message", () => {
    assert.deepEqual(imageSource(message({ text: "x" }).message!), { kind: "none" });
  });
});

describe("/stop", () => {
  const CONFIRM_MESSAGE_ID = 50;
  const press = (data: string, fromId = ALLOWED): TgUpdate => ({
    update_id: 2,
    callback_query: {
      id: "q1",
      from: { id: fromId, is_bot: false, first_name: "Test" },
      data,
      message: { message_id: CONFIRM_MESSAGE_ID, chat: { id: fromId, type: "private" }, date: 0 },
    },
  });

  it("asks for confirmation with inline buttons, naming the file", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(message({ text: "/stop" }));
    assert.match(t.texts()[0], /Зупинити бота\?/);
    assert.match(t.texts()[0], /<b>catalog\.csv<\/b> буде видалено/);
    const markup = t.sent[0].reply_markup;
    assert.ok(markup && "inline_keyboard" in markup);
    assert.deepEqual(
      markup.inline_keyboard[0].map((b) => b.callback_data),
      [STOP_CONFIRM_DATA, STOP_CANCEL_DATA],
    );
    assert.ok(await t.catalogs.get(ALLOWED), "nothing is deleted before confirmation");
  });

  it("accepts the /stop@BotName form", async () => {
    const t = setup();
    await t.handle(message({ text: "/stop@barcode_bot" }));
    assert.match(t.texts()[0], /Зупинити бота\?/);
    assert.match(t.texts()[0], /видаляти нічого/);
  });

  it("on confirm: deletes the file, drops the question and hides the keyboard", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(press(STOP_CONFIRM_DATA));
    assert.deepEqual(t.answered, ["q1"]);
    assert.equal(await t.catalogs.get(ALLOWED), undefined);
    assert.deepEqual(t.deleted, [CONFIRM_MESSAGE_ID]);
    assert.match(t.texts()[0], /Бота зупинено\. Ваш Excel-файл видалено\./);
    assert.deepEqual(t.sent[0].reply_markup, { remove_keyboard: true });
  });

  it("on cancel: keeps the file and replaces the question", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(press(STOP_CANCEL_DATA));
    assert.deepEqual(t.answered, ["q1"]);
    assert.ok(await t.catalogs.get(ALLOWED));
    assert.deepEqual(t.edits, [{ chat_id: ALLOWED, message_id: CONFIRM_MESSAGE_ID, text: STOP_CANCELLED_TEXT }]);
    assert.equal(t.sent.length, 0);
  });

  it("ignores presses from users outside the whitelist, but acknowledges them", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(press(STOP_CONFIRM_DATA, STRANGER));
    assert.deepEqual(t.answered, ["q1"]);
    assert.equal(t.sent.length + t.edits.length + t.deleted.length, 0);
  });

  it("brings the keyboard back on /start", async () => {
    const t = setup();
    await t.handle(press(STOP_CONFIRM_DATA));
    await t.handle(message({ text: "/start" }));
    assert.deepEqual(t.sent[1].reply_markup, MAIN_KEYBOARD);
  });
});

describe("user blocks the bot", () => {
  const membership = (status: "kicked" | "member", chatType: "private" | "group" = "private"): TgUpdate => ({
    update_id: 3,
    my_chat_member: {
      chat: { id: ALLOWED, type: chatType },
      from: { id: ALLOWED, is_bot: false, first_name: "Test" },
      date: 0,
      old_chat_member: { status: "member", user: { id: 1, is_bot: true, first_name: "Bot" } },
      new_chat_member: { status, user: { id: 1, is_bot: true, first_name: "Bot" } },
    },
  });

  it("deletes the user's file silently", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(membership("kicked"));
    assert.equal(await t.catalogs.get(ALLOWED), undefined);
    assert.equal(t.sent.length, 0);
  });

  it("keeps the file on unblock and in group chats", async () => {
    const t = setup({ catalog: CATALOG });
    await t.handle(membership("member"));
    await t.handle(membership("kicked", "group"));
    assert.ok(await t.catalogs.get(ALLOWED));
  });
});

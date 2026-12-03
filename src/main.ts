import "./style.css";
import type { Found } from "./decode";
import type { DecodeRequest, DecodeResponse } from "./decoder.worker";
import { copyText, createCard, passLabel, plural, type Card } from "./ui";

interface Entry {
  id: number;
  name: string;
  file: File;
  card: Card;
  imageUrl: string;
  results?: Found[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dropzone = $<HTMLElement>("dropzone");
const fileInput = $<HTMLInputElement>("file-input");
const deepScan = $<HTMLInputElement>("deep-scan");
const resultsEl = $<HTMLElement>("results");
const summaryEl = $<HTMLElement>("summary");
const copyAllBtn = $<HTMLButtonElement>("copy-all");
const exportBtn = $<HTMLButtonElement>("export-csv");
const clearBtn = $<HTMLButtonElement>("clear");
const dragOverlay = $<HTMLElement>("drag-overlay");

const worker = new Worker(new URL("./decoder.worker.ts", import.meta.url), { type: "module" });
const entries: Entry[] = [];
const queue: Entry[] = [];
let nextId = 1;
let busy = false;

// ---------------------------------------------------------------------------
// Input: file picker, drag & drop, clipboard paste
// ---------------------------------------------------------------------------

fileInput.addEventListener("change", () => {
  addFiles(fileInput.files);
  fileInput.value = "";
});

dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});

let dragDepth = 0;
const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  dragOverlay.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = "copy";
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOverlay.hidden = true;
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dragOverlay.hidden = true;
  addFiles(e.dataTransfer?.files);
});

window.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  addFiles(
    files.map((f, i) =>
      // Screenshots arrive as "image.png"; give them a recognisable name.
      /^image\.\w+$/.test(f.name)
        ? new File([f], `вставлено-${stamp}${files.length > 1 ? `-${i + 1}` : ""}.${f.type.split("/")[1] ?? "png"}`, {
            type: f.type,
          })
        : f,
    ),
  );
});

function addFiles(list: FileList | File[] | null | undefined) {
  const files = [...(list ?? [])];
  for (const file of files) {
    const imageUrl = URL.createObjectURL(file);
    const card = createCard(file.name, imageUrl);
    const entry: Entry = { id: nextId++, name: file.name, file, card, imageUrl };
    entries.push(entry);
    resultsEl.prepend(card.root);
    if (!file.type.startsWith("image/") && file.type !== "") {
      card.showError(`Файл типу «${file.type}» не є зображенням.`);
      entry.results = [];
      continue;
    }
    queue.push(entry);
  }
  updateToolbar();
  void pump();
}

// ---------------------------------------------------------------------------
// Decoding queue (one image at a time in the worker)
// ---------------------------------------------------------------------------

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const entry = queue.shift()!;
    await decodeEntry(entry);
    updateToolbar();
  }
  busy = false;
}

async function decodeEntry(entry: Entry): Promise<void> {
  const { card } = entry;
  card.setStatus("Розпізнавання…");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(entry.file, { imageOrientation: "from-image" });
  } catch {
    card.showError("Браузер не може відкрити цей формат зображення (наприклад, HEIC поза Safari). Перетворіть файл на JPEG або PNG.");
    entry.results = [];
    return;
  }

  await new Promise<void>((resolve) => {
    const onMessage = (event: MessageEvent<DecodeResponse>) => {
      const msg = event.data;
      if (msg.id !== entry.id) return;
      if (msg.type === "pass") {
        card.setStatus(`Розпізнавання… (${passLabel(msg.report.name)})`);
        return;
      }
      worker.removeEventListener("message", onMessage);
      if (msg.type === "done") {
        entry.results = msg.results;
        card.showResults(msg.results, msg.width, msg.height, msg.passes);
      } else {
        entry.results = [];
        card.showError(msg.message);
      }
      resolve();
    };
    worker.addEventListener("message", onMessage);
    const request: DecodeRequest = { id: entry.id, bitmap, deep: deepScan.checked };
    worker.postMessage(request, [bitmap]);
  });
}

worker.addEventListener("error", (e) => {
  console.error("Decoder worker failed", e);
  summaryEl.textContent = "Не вдалося завантажити декодер. Перезавантажте сторінку.";
});

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

function allRows() {
  return entries.flatMap((e) =>
    (e.results ?? []).map((r, i) => ({ file: e.name, index: i + 1, format: r.format, text: r.text })),
  );
}

function updateToolbar() {
  const done = entries.filter((e) => e.results).length;
  const rows = allRows();
  const pending = entries.length - done;
  summaryEl.textContent = entries.length
    ? `${entries.length} ${plural(entries.length, "зображення", "зображення", "зображень")} · ` +
      `${rows.length} ${plural(rows.length, "штрихкод", "штрихкоди", "штрихкодів")}` +
      (pending ? ` · в обробці: ${pending}` : "")
    : "";
  copyAllBtn.disabled = exportBtn.disabled = rows.length === 0;
  clearBtn.disabled = entries.length === 0 || pending > 0;
}

copyAllBtn.addEventListener("click", () => {
  void copyText(allRows().map((r) => r.text).join("\n"), copyAllBtn);
});

exportBtn.addEventListener("click", () => {
  const header = ["файл", "номер", "формат", "значення"];
  const lines = [header, ...allRows().map((r) => [r.file, String(r.index), r.format, r.text])].map((cols) =>
    cols.map(csvCell).join(","),
  );
  // BOM so Excel opens UTF-8 correctly.
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `штрихкоди-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

function csvCell(value: string): string {
  // Neutralise spreadsheet formulas, then quote.
  const safe = /^[=+@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

clearBtn.addEventListener("click", () => {
  for (const e of entries) URL.revokeObjectURL(e.imageUrl);
  entries.length = 0;
  resultsEl.replaceChildren();
  updateToolbar();
});

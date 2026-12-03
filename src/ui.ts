import type { Found, PassReport } from "./decode";

const SVG_NS = "http://www.w3.org/2000/svg";

const PASS_LABELS: Record<string, string> = {
  default: "стандартний",
  "global-histogram": "глобальна гістограма",
  "fixed-threshold": "фіксований поріг",
  enhanced: "підсилений контраст",
  scanline: "аналіз ліній",
  upscaled: "збільшене зображення",
  tiles: "фрагменти",
};

export const passLabel = (name: string) => PASS_LABELS[name] ?? name;

/** Ukrainian plural form: plural(n, "штрихкод", "штрихкоди", "штрихкодів"). */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export interface Card {
  root: HTMLElement;
  setStatus(text: string): void;
  showResults(results: Found[], width: number, height: number, passes: PassReport[]): void;
  showError(message: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function copyText(text: string, button?: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    if (button) flash(button, "Скопійовано");
  } catch {
    if (button) flash(button, "Не вдалося скопіювати");
  }
}

function flash(button: HTMLButtonElement, label: string) {
  const original = button.dataset.label ?? button.textContent ?? "";
  button.dataset.label = original;
  button.textContent = label;
  window.setTimeout(() => (button.textContent = original), 1200);
}

export function createCard(fileName: string, imageUrl: string): Card {
  const root = el("article", "card");
  const header = el("header", "card-header");
  const name = el("h2", "card-title", fileName);
  name.title = fileName;
  const status = el("span", "status pending", "Очікує…");
  header.append(name, status);

  const figure = el("div", "figure");
  const img = el("img");
  img.src = imageUrl;
  img.alt = fileName;
  const overlay = document.createElementNS(SVG_NS, "svg");
  overlay.classList.add("overlay");
  overlay.setAttribute("aria-hidden", "true");
  figure.append(img, overlay);

  const body = el("div", "card-body");
  root.append(header, figure, body);

  const setStatus = (text: string, kind = "pending") => {
    status.textContent = text;
    status.className = `status ${kind}`;
  };

  return {
    root,
    setStatus: (text) => setStatus(text),

    showResults(results, width, height, passes) {
      const total = passes.reduce((sum, p) => sum + p.ms, 0);
      setStatus(
        results.length
          ? `Знайдено ${results.length} ${plural(results.length, "штрихкод", "штрихкоди", "штрихкодів")}`
          : "Нічого не знайдено",
        results.length ? "ok" : "empty",
      );
      drawOverlay(overlay, results, width, height);
      body.replaceChildren();

      if (!results.length) {
        body.append(
          el(
            "p",
            "hint",
            "Штрихкод не розпізнано. Спробуйте чіткіше фото, зняте ближче й за кращого освітлення, або оригінальний файл замість копії, стиснутої месенджером.",
          ),
        );
      } else {
        const list = el("ol", "barcodes");
        results.forEach((r, i) => {
          const item = el("li", "barcode");
          item.append(el("span", "index", String(i + 1)));
          const info = el("div", "info");
          info.append(el("span", "format", r.format), el("code", "text", r.text));
          const copy = el("button", "button small", "Копіювати");
          copy.addEventListener("click", () => copyText(r.text, copy));
          item.append(info, copy);
          item.addEventListener("mouseenter", () => highlight(overlay, i, true));
          item.addEventListener("mouseleave", () => highlight(overlay, i, false));
          list.append(item);
        });
        body.append(list);
      }

      const details = el("details", "passes");
      const seconds = (total / 1000).toLocaleString("uk-UA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      details.append(el("summary", undefined, `${width}×${height} пікс. · ${seconds} с`));
      const table = el("ul");
      for (const p of passes) {
        table.append(el("li", undefined, `${passLabel(p.name)}: ${p.found ? `+${p.found}` : "–"} (${p.ms} мс)`));
      }
      details.append(table);
      body.append(details);
    },

    showError(message) {
      setStatus("Помилка", "error");
      body.replaceChildren(el("p", "error-text", message));
    },
  };
}

function drawOverlay(svg: SVGSVGElement, results: Found[], width: number, height: number) {
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();
  const size = Math.max(width, height);
  const radius = Math.max(10, size * 0.018);
  results.forEach((r, i) => {
    const g = document.createElementNS(SVG_NS, "g");
    g.classList.add("hit");
    g.dataset.index = String(i);
    const poly = document.createElementNS(SVG_NS, "polygon");
    poly.setAttribute("points", r.corners.map((p) => `${p.x},${p.y}`).join(" "));
    const cx = r.corners.reduce((s, p) => s + p.x, 0) / 4;
    const cy = r.corners.reduce((s, p) => s + p.y, 0) / 4;
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", String(cy));
    circle.setAttribute("r", String(radius));
    const label = document.createElementNS(SVG_NS, "text");
    label.setAttribute("x", String(cx));
    label.setAttribute("y", String(cy));
    label.setAttribute("font-size", String(radius * 1.2));
    label.textContent = String(i + 1);
    g.append(poly, circle, label);
    svg.append(g);
  });
}

function highlight(svg: SVGSVGElement, index: number, on: boolean) {
  svg.querySelector(`g[data-index="${index}"]`)?.classList.toggle("active", on);
}

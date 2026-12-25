/*
 * Hiển thị câu trả lời của AI (Claude hoặc Codex): Markdown + công thức (KaTeX) + chip số trang.
 * HTML thô trong câu trả lời bị escape thành chữ, và kết quả luôn qua DOMPurify.
 */
import DOMPurify from "dompurify";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Marked } from "marked";
import {
  CITATION_MARKER_RE,
  type CitationRef,
  citationLabel,
  renderAnswer,
} from "@paper-reader/core/citations";
import { t } from "../../../shared/i18n.ts";
import { answerToMarkdown as notesToMarkdown, renderOptions, uiCitationWords } from "../../../shared/notes.ts";
import { iconSvg } from "../Icon.tsx";
import { splitPaperRefs } from "../../../shared/paperRefs.ts";
import type { AnswerBlock, DocMode } from "../../../shared/types.ts";

const MATH_TOKEN = "ⓜ";
const CODE_TOKEN = "ⓒ";

interface MathPiece {
  tex: string;
  display: boolean;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
  },
});

/** Tách công thức ra trước khi chạy Markdown để `_` và `*` trong công thức không bị hiểu sai. */
export function protectMath(markdown: string): { text: string; maths: MathPiece[] } {
  const codes: string[] = [];
  let text = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, (code) => {
    codes.push(code);
    return `${CODE_TOKEN}${codes.length - 1}${CODE_TOKEN}`;
  });
  const maths: MathPiece[] = [];
  const keep = (tex: string, display: boolean) => {
    maths.push({ tex: tex.trim(), display });
    return `${MATH_TOKEN}${maths.length - 1}${MATH_TOKEN}`;
  };
  text = text
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => keep(tex, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) => keep(tex, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, tex: string) => keep(tex, false))
    .replace(/\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$(?!\d)/g, (_m, tex: string) => keep(tex, false));
  text = text.replace(new RegExp(`${CODE_TOKEN}(\\d+)${CODE_TOKEN}`, "g"), (_m, i: string) => codes[Number(i)] ?? "");
  return { text, maths };
}

const MATH_RE = new RegExp(`${MATH_TOKEN}(\\d+)${MATH_TOKEN}`, "g");

export function markdownToHtml(markdown: string): string {
  const { text, maths } = protectMath(markdown);
  const html = marked.parse(text, { async: false }) as string;
  return html.replace(MATH_RE, (_m, i: string) => {
    const piece = maths[Number(i)];
    if (!piece) return "";
    return katex.renderToString(piece.tex, {
      displayMode: piece.display,
      throwOnError: false,
      output: "html",
      trust: false,
      strict: "ignore",
    });
  });
}

const FORBID_TAGS = [
  "img", "image", "iframe", "frame", "object", "embed", "form", "input", "textarea", "button", "select",
  "option", "style", "link", "meta", "base", "video", "audio", "source", "track", "script", "foreignObject", "use",
];

export function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS,
    FORBID_ATTR: ["srcset", "action", "formaction", "xlink:href", "ping"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
  });
}

export interface RenderedHtml {
  html: string;
  citations: CitationRef[];
}

export { renderOptions };

/** Markdown thuần của câu trả lời (chép, lưu vào ghi chú), nhãn trích dẫn theo ngôn ngữ giao diện. */
export function answerToMarkdown(blocks: readonly AnswerBlock[], docMode?: DocMode): string {
  return notesToMarkdown(blocks, docMode, uiCitationWords());
}

/** Nhãn chip trang, ví dụ "tr. 5" hay "tr. 5–6". */
function pagesLabel(start: number, end: number): string {
  const page = t("tr.");
  return end !== start ? `${page} ${start}–${end}` : `${page} ${start}`;
}

/** Câu trả lời → HTML an toàn; trích dẫn được giữ dạng marker để `decorateAnswer` thay bằng chip. */
export function renderAnswerHtml(blocks: readonly AnswerBlock[], docMode?: DocMode): RenderedHtml {
  const rendered = renderAnswer(blocks, renderOptions(docMode));
  return { html: sanitize(markdownToHtml(rendered.markdown)), citations: rendered.citations };
}


export function renderNoteHtml(markdown: string): string {
  return sanitize(markdownToHtml(markdown));
}

/** Mẫu số trang mà model tự viết, ví dụ "[tr. 3]", "(tr. 3–4)", "[trang 5]". */
const PAGE_REF_RE = /[[(](?:tr\.|trang|p\.|page)\s*(\d{1,4})(?:\s*[–-]\s*(\d{1,4}))?[\])]/gi;

function makeChip(doc: Document, page: number | undefined, label: string, title?: string, citeIndex?: number): HTMLElement {
  const chip = doc.createElement("button");
  chip.type = "button";
  chip.className = page !== undefined ? "pr-cite" : "pr-cite is-nopage";
  chip.textContent = label;
  if (page !== undefined) chip.dataset.page = String(page);
  if (citeIndex !== undefined) chip.dataset.cite = String(citeIndex);
  if (title) chip.title = title.length > 300 ? `${title.slice(0, 300)}…` : title;
  return chip;
}

/**
 * Thay marker trích dẫn và các mẫu "[tr. N]" trong khối HTML đã render bằng chip bấm được.
 * Chỉ sửa text node (không đụng vào code, công thức).
 */
export function decorateAnswer(root: HTMLElement, citations: CitationRef[]): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest("code, pre, .katex, .pr-cite")) return NodeFilter.FILTER_REJECT;
      return /⟦c:\d+⟧|[[(](?:tr\.|trang|p\.|page)\s*\d/i.test(node.nodeValue ?? "")
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);

  const combined = new RegExp(`${CITATION_MARKER_RE.source}|${PAGE_REF_RE.source}`, "gi");
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const fragment = doc.createDocumentFragment();
    let last = 0;
    let lastPageChip: string | null = null;
    for (const match of text.matchAll(combined)) {
      const index = match.index ?? 0;
      const between = text.slice(last, index);
      if (between) {
        fragment.append(between);
        if (between.trim()) lastPageChip = null;
      }
      last = index + match[0].length;
      if (match[1] !== undefined) {
        const ref = citations[Number(match[1])];
        if (!ref) continue;
        const key = `${ref.startPage}-${ref.endPage}`;
        // Nhiều trích dẫn liền nhau cùng trang chỉ hiện một chip.
        if (key === lastPageChip) continue;
        lastPageChip = key;
        fragment.append(makeChip(doc, ref.startPage, citationLabel(ref, uiCitationWords()), ref.citedText, Number(match[1])));
      } else {
        const start = Number(match[2]);
        const end = match[3] ? Number(match[3]) : start;
        const key = `${start}-${end}`;
        if (key === lastPageChip) continue;
        lastPageChip = key;
        fragment.append(makeChip(doc, start, pagesLabel(start, end)));
      }
    }
    if (last === 0) continue;
    if (last < text.length) fragment.append(text.slice(last));
    node.replaceWith(fragment);
  }
}

/**
 * Câu trả lời về thư viện: thay mã bài ("[bài f-a1b2c3d4e5, tr. 5]") bằng nút mở đúng bài (và đúng trang).
 * `titles`: tên các bài trong thư viện; mã lạ được giữ nguyên là chữ.
 */
export function decoratePaperRefs(root: HTMLElement, titles: ReadonlyMap<string, string>): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest("code, pre, .katex, .pr-cite")) return NodeFilter.FILTER_REJECT;
      return /\bf-[a-z0-9]{6}/i.test(node.nodeValue ?? "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const node of nodes) {
    const pieces = splitPaperRefs(node.nodeValue ?? "", (id) => titles.has(id));
    if (pieces.every((p) => typeof p === "string")) continue;
    const fragment = doc.createDocumentFragment();
    let afterChip = false;
    for (const piece of pieces) {
      if (typeof piece === "string") {
        fragment.append(piece);
        afterChip = false;
        continue;
      }
      if (afterChip) fragment.append(" ");
      const { id, page, endPage } = piece.ref;
      const title = titles.get(id) ?? id;
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "pr-cite pr-paper-ref";
      chip.dataset.paper = id;
      if (page) chip.dataset.page = String(page);
      const short = title.length > 40 ? `${title.slice(0, 38).trimEnd()}…` : title;
      const pages = page ? `, ${pagesLabel(page, endPage ?? page)}` : "";
      chip.insertAdjacentHTML("afterbegin", iconSvg("file-text", 12));
      chip.append(document.createTextNode(` ${short}${pages}`));
      chip.title = page ? t("{title} (trang {page}) — bấm để mở bài", { title, page }) : t("{title} — bấm để mở bài", { title });
      fragment.append(chip);
      afterChip = true;
    }
    node.replaceWith(fragment);
  }
}

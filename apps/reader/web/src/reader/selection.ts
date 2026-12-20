/*
 * Đọc vùng chữ đang được bôi đen trong lớp chữ của PDF.js và đổi ra
 * các hình chữ nhật chuẩn hóa theo từng trang.
 */
import type { Rect } from "../../../shared/types.ts";

export interface PageSelection {
  page: number;
  text: string;
  rects: Rect[];
}

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Gộp các hình chữ nhật trên cùng một dòng (gần nhau theo chiều ngang) thành một. */
export function mergeLineRects(rects: Rect[]): Rect[] {
  const sorted = rects
    .filter((r) => r.w > 0.0004 && r.h > 0.0004 && r.h < 0.12)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Rect[] = [];
  for (const r of sorted) {
    let merged = false;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const line = lines[i]!;
      const overlap = Math.min(line.y + line.h, r.y + r.h) - Math.max(line.y, r.y);
      if (overlap < 0.5 * Math.min(line.h, r.h)) continue;
      const gap = 0.02;
      if (r.x > line.x + line.w + gap || r.x + r.w < line.x - gap) continue;
      const x1 = Math.min(line.x, r.x);
      const y1 = Math.min(line.y, r.y);
      const x2 = Math.max(line.x + line.w, r.x + r.w);
      const y2 = Math.max(line.y + line.h, r.y + r.h);
      lines[i] = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      merged = true;
      break;
    }
    if (!merged) lines.push({ ...r });
  }
  return lines;
}

export function clientRectToPage(rect: DOMRect | DOMRectReadOnly, pageRect: DOMRect): Rect {
  const x1 = Math.max(rect.left, pageRect.left);
  const y1 = Math.max(rect.top, pageRect.top);
  const x2 = Math.min(rect.right, pageRect.right);
  const y2 = Math.min(rect.bottom, pageRect.bottom);
  return {
    x: (x1 - pageRect.left) / pageRect.width,
    y: (y1 - pageRect.top) / pageRect.height,
    w: Math.max(0, x2 - x1) / pageRect.width,
    h: Math.max(0, y2 - y1) / pageRect.height,
  };
}

function pageOf(node: Node): HTMLElement | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el?.closest<HTMLElement>(".page[data-page-number]") ?? null;
}

/** Vùng chữ đang chọn trong `container`, tách theo trang. Trả về null nếu không chọn gì. */
export function readSelection(container: HTMLElement): PageSelection[] | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;

  const rootNode =
    range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentNode!
      : range.commonAncestorContainer;
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      return node.parentElement?.closest(".textLayer") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const pages = new Map<number, { div: HTMLElement; rects: DOMRect[]; parts: string[] }>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const div = pageOf(text);
    if (!div) continue;
    const page = Number(div.dataset.pageNumber);
    const start = text === range.startContainer ? range.startOffset : 0;
    const end = text === range.endContainer ? range.endOffset : text.length;
    if (end <= start) continue;
    const piece = text.data.slice(start, end);
    const entry = pages.get(page) ?? { div, rects: [], parts: [] };
    entry.parts.push(piece);
    if (piece.trim()) {
      const sub = document.createRange();
      sub.setStart(text, start);
      sub.setEnd(text, end);
      entry.rects.push(...Array.from(sub.getClientRects()));
    }
    pages.set(page, entry);
  }
  if (pages.size === 0) return null;

  const single = pages.size === 1 ? normalizeText(selection.toString()) : null;
  const result: PageSelection[] = [];
  for (const [page, entry] of [...pages.entries()].sort((a, b) => a[0] - b[0])) {
    const pageRect = entry.div.getBoundingClientRect();
    const rects = mergeLineRects(entry.rects.map((r) => clientRectToPage(r, pageRect)));
    const text = single ?? normalizeText(entry.parts.join(" "));
    if (rects.length && text) result.push({ page, text, rects });
  }
  return result.length ? result : null;
}

/** Điểm (clientX, clientY) trên trang nào, tọa độ chuẩn hóa bao nhiêu. */
export function pointOnPage(target: EventTarget | null, clientX: number, clientY: number) {
  const div = target instanceof Element ? target.closest<HTMLElement>(".page[data-page-number]") : null;
  if (!div) return null;
  const rect = div.getBoundingClientRect();
  return {
    page: Number(div.dataset.pageNumber),
    div,
    x: (clientX - rect.left) / rect.width,
    y: (clientY - rect.top) / rect.height,
  };
}

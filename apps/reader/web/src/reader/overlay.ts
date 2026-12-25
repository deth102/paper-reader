/*
 * Lớp chú thích vẽ chồng lên từng trang PDF: vùng bôi màu, nét vẽ tay,
 * ghi chú dán, ô chữ; xử lý kéo thả, vẽ, tạo mới và bấm chọn.
 * Mọi tọa độ được lưu dạng chuẩn hóa (0..1) nên phóng to/thu nhỏ không cần tính lại.
 *
 * Cảm ứng (iPad): Apple Pencil vẽ, tẩy và bôi màu (kéo bút qua chữ); ngón tay cuộn trang và chạm,
 * trừ khi bật "Vẽ bằng ngón tay". Chạm để dán ghi chú hay tạo ô chữ (tạo lúc nhấc tay, để vuốt
 * cuộn trang không tạo nhầm). Chọn chữ bằng chạm giữ: chờ vùng chọn đứng yên rồi mới báo.
 */
import { t } from "../../../shared/i18n.ts";
import type {
  Annotation,
  AnnotationColor,
  InkAnnotation,
  NoteAnnotation,
  Rect,
  TextBoxAnnotation,
} from "../../../shared/types.ts";
import { COLORS } from "../../../shared/types.ts";
import { clamp, uid } from "../util.ts";
import type { AnnotationStore } from "./annotations.ts";
import type { PdfView } from "./pdfView.ts";
import { type PageSelection, pointOnPage, readSelection } from "./selection.ts";

export type Tool = "select" | "highlight" | "note" | "textbox" | "ink" | "eraser";

export interface Anchor {
  x: number;
  y: number;
  /** Không đủ chỗ bên dưới thì đặt khung phía trên điểm này (mặc định: y). */
  flipY?: number;
}

export interface OverlayCallbacks {
  getTool(): Tool;
  getColor(): AnnotationColor;
  /** Độ dày nét vẽ, chuẩn hóa theo bề rộng trang. */
  getInkWidth(): number;
  /** Cảm ứng: ngón tay cũng vẽ, tẩy, bôi màu (mặc định chỉ Apple Pencil; ngón tay để cuộn trang). */
  getFingerDraw(): boolean;
  onSelectAnnotation(id: string | null, anchor?: Anchor): void;
  /**
   * `pointer`: chọn bằng chuột, hoặc kéo bút qua chữ khi đang bôi màu (bôi ngay được).
   * `touch`: chọn bằng chạm giữ trên màn cảm ứng (người dùng có thể còn đang chỉnh hai tay cầm).
   */
  onTextSelected(selections: PageSelection[], anchor: Anchor, source: "pointer" | "touch"): void;
  onNoteCreated(note: NoteAnnotation, anchor: Anchor): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const NOTE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16a1 1 0 0 1 1 1v11.6a1 1 0 0 1-.3.7l-4.4 4.4a1 1 0 0 1-.7.3H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" fill="currentColor"/><path d="M15 21v-5h5" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="1.5"/><path d="M7 8h10M7 12h7" stroke="rgba(0,0,0,.45)" stroke-width="1.6" stroke-linecap="round"/></svg>';

function hexToRgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pct(v: number): string {
  return `${(v * 100).toFixed(4)}%`;
}

interface Caret {
  node: Node;
  offset: number;
}

/** Vị trí con trỏ chữ dưới điểm (x, y), chỉ tính chữ nằm trong lớp chữ của PDF.js. */
function caretAt(x: number, y: number, container: HTMLElement): Caret | null {
  let node: Node | null = null;
  let offset = 0;
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    }
  } else if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !container.contains(node)) return null;
  if (!node.parentElement?.closest(".textLayer")) return null;
  return { node, offset };
}

/** Bôi đen chữ từ `a` tới `b` (theo thứ tự trong trang, dù kéo ngược). */
function selectBetween(a: Caret, b: Caret): void {
  const forward = a.node === b.node ? a.offset <= b.offset : !!(a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING);
  const [start, end] = forward ? [a, b] : [b, a];
  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Khung bao vùng chữ đang chọn (để đặt menu ngay dưới vùng chọn). */
function selectionBounds(): DOMRect | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

/** Chờ vùng chọn (chạm giữ, kéo tay cầm) đứng yên chừng này mới hiện menu. */
const TOUCH_SELECTION_DELAY = 450;

function pathData(points: number[], height: number): string {
  if (points.length < 2) return "";
  let d = `M${(points[0]! * 1000).toFixed(1)} ${(points[1]! * height).toFixed(1)}`;
  if (points.length === 2) d += ` l0.01 0`;
  for (let i = 2; i < points.length; i += 2) {
    d += ` L${(points[i]! * 1000).toFixed(1)} ${(points[i + 1]! * height).toFixed(1)}`;
  }
  return d;
}

interface DragState {
  id: string;
  pointerId: number;
  element: HTMLElement;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  pageRect: DOMRect;
  moved: boolean;
}

interface StrokeState {
  pointerId: number;
  page: number;
  layer: HTMLElement;
  pageRect: DOMRect;
  points: number[];
  path: SVGPathElement;
  height: number;
}

export class OverlayManager {
  readonly #view: PdfView;
  readonly #store: AnnotationStore;
  readonly #cb: OverlayCallbacks;
  #selectedId: string | null = null;
  #editingId: string | null = null;
  #flashes = new Map<number, { rects: Rect[]; until: number }>();
  #drag: DragState | null = null;
  #stroke: StrokeState | null = null;
  #lastInk: { id: string; page: number; at: number } | null = null;
  /** Lúc nhấn chuột: vị trí và công cụ đang dùng (công cụ có thể đổi ngay sau đó, ví dụ sau khi dán ghi chú). */
  #down: { x: number; y: number; time: number; tool: Tool } | null = null;
  #erasing: number | null = null;
  /** Bôi màu bằng bút (hay ngón tay khi bật "Vẽ bằng ngón tay"): kéo qua chữ là chọn chữ. */
  #textDrag: { pointerId: number; start: Caret | null } | null = null;
  /** Loại con trỏ của thao tác đang làm dở (vẽ, tẩy, kéo, bôi chữ); null nếu không có. */
  #gesturePointer: string | null = null;
  /** Loại con trỏ của lần chạm/bấm gần nhất: chuột thì vùng chọn được đọc lúc nhả chuột. */
  #lastPointerType = "mouse";
  #selectionTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #abort = new AbortController();

  constructor(view: PdfView, store: AnnotationStore, callbacks: OverlayCallbacks) {
    this.#view = view;
    this.#store = store;
    this.#cb = callbacks;
    const c = view.container;
    const opts = { signal: this.#abort.signal };
    c.addEventListener("pointerdown", (e) => this.#onPointerDown(e), opts);
    c.addEventListener("pointermove", (e) => this.#onPointerMove(e), opts);
    c.addEventListener("pointerup", (e) => this.#onPointerUp(e), opts);
    c.addEventListener("pointercancel", () => this.#cancelGestures(), opts);
    c.addEventListener("dblclick", (e) => this.#onDoubleClick(e), opts);
    c.addEventListener("touchstart", (e) => this.#onTouchStart(e), { ...opts, passive: false });
    document.addEventListener("selectionchange", () => this.#onSelectionChange(), opts);
  }

  destroy(): void {
    this.#abort.abort();
    if (this.#selectionTimer) clearTimeout(this.#selectionTimer);
  }

  // ---------- Vẽ ----------

  ensureLayer(page: number, div: HTMLElement): HTMLElement {
    let layer = div.querySelector<HTMLElement>(":scope > .pr-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "pr-layer";
      layer.dataset.page = String(page);
      div.append(layer);
      this.renderPage(page, layer);
    }
    return layer;
  }

  renderAll(): void {
    for (const layer of this.#view.container.querySelectorAll<HTMLElement>(".pr-layer")) {
      this.renderPage(Number(layer.dataset.page), layer);
    }
  }

  setSelected(id: string | null): void {
    if (this.#selectedId === id) return;
    this.#selectedId = id;
    for (const el of this.#view.container.querySelectorAll(".is-selected")) el.classList.remove("is-selected");
    if (id) {
      for (const el of this.#view.container.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)) {
        el.classList.add("is-selected");
      }
    }
  }

  renderPage(page: number, layer: HTMLElement): void {
    const div = layer.parentElement;
    if (!div) return;
    const height = div.clientWidth > 0 ? (1000 * div.clientHeight) / div.clientWidth : 1414;
    const editing = this.#editingId ? layer.querySelector<HTMLElement>(`[data-id="${CSS.escape(this.#editingId)}"]`) : null;

    const highlights = document.createElement("div");
    highlights.className = "pr-hl-layer";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "pr-ink-layer");
    svg.setAttribute("viewBox", `0 0 1000 ${height.toFixed(1)}`);
    svg.setAttribute("preserveAspectRatio", "none");
    const objects = document.createElement("div");
    objects.className = "pr-obj-layer";

    for (const a of this.#store.items) {
      if (a.page !== page) continue;
      const hex = COLORS[a.color]?.hex ?? COLORS.yellow.hex;
      const selected = a.id === this.#selectedId;
      if (a.type === "highlight") {
        a.rects.forEach((r, i) => {
          const el = document.createElement("div");
          el.className = `pr-hl-rect${selected ? " is-selected" : ""}`;
          el.dataset.id = a.id;
          el.style.cssText = `left:${pct(r.x)};top:${pct(r.y)};width:${pct(r.w)};height:${pct(r.h)};background:${hexToRgba(hex, 0.42)}`;
          highlights.append(el);
          if (a.note.trim() && i === 0) {
            const mark = document.createElement("div");
            mark.className = "pr-hl-mark";
            mark.dataset.id = a.id;
            mark.style.cssText = `left:${pct(r.x)};top:${pct(r.y)};background:${hex}`;
            mark.title = a.note.slice(0, 300);
            objects.append(mark);
          }
        });
      } else if (a.type === "ink") {
        for (const points of a.paths) {
          const path = document.createElementNS(SVG_NS, "path");
          path.setAttribute("d", pathData(points, height));
          path.setAttribute("class", `pr-ink-path${selected ? " is-selected" : ""}`);
          path.setAttribute("stroke", hex);
          path.setAttribute("stroke-width", String(Math.max(0.5, a.width * 1000)));
          path.dataset.id = a.id;
          svg.append(path);
        }
      } else if (a.type === "note") {
        const el = document.createElement("div");
        el.className = `pr-note${selected ? " is-selected" : ""}`;
        el.dataset.id = a.id;
        el.style.cssText = `left:${pct(a.x)};top:${pct(a.y)};color:${hex}`;
        el.innerHTML = NOTE_ICON;
        el.title = a.note ? a.note.slice(0, 300) : t("Ghi chú");
        objects.append(el);
      } else if (a.type === "textbox") {
        if (editing && editing.dataset.id === a.id) {
          objects.append(editing);
          continue;
        }
        objects.append(this.#textBoxElement(a, selected));
      }
    }

    const flash = this.#flashes.get(page);
    if (flash && flash.until > Date.now()) {
      for (const r of flash.rects) {
        const el = document.createElement("div");
        el.className = "pr-flash";
        el.style.cssText = `left:${pct(r.x)};top:${pct(r.y)};width:${pct(r.w)};height:${pct(r.h)}`;
        highlights.append(el);
      }
    }
    layer.replaceChildren(highlights, svg, objects);
  }

  #textBoxElement(a: TextBoxAnnotation, selected: boolean): HTMLElement {
    const hex = COLORS[a.color]?.hex ?? COLORS.yellow.hex;
    const box = document.createElement("div");
    box.className = `pr-textbox${selected ? " is-selected" : ""}`;
    box.dataset.id = a.id;
    box.style.cssText = `left:${pct(a.x)};top:${pct(a.y)};width:${pct(a.w)};font-size:calc(var(--scale-factor, 1) * ${a.fontSize}px);border-color:${hex};background:${hexToRgba(hex, 0.16)}`;
    const handle = document.createElement("div");
    handle.className = "pr-tb-handle";
    handle.dataset.id = a.id;
    handle.title = t("Kéo để di chuyển");
    const body = document.createElement("div");
    body.className = "pr-tb-text";
    body.textContent = a.text;
    box.append(handle, body);
    return box;
  }

  /** Nhấp nháy một vùng (ví dụ đoạn được trích dẫn) trong vài giây. */
  flash(page: number, rects: Rect[], ms = 2600): void {
    this.#flashes.set(page, { rects, until: Date.now() + ms });
    const layer = this.#view.container.querySelector<HTMLElement>(`.pr-layer[data-page="${page}"]`);
    if (layer) this.renderPage(page, layer);
    setTimeout(() => {
      const current = this.#flashes.get(page);
      if (current && current.until <= Date.now() + 50) {
        this.#flashes.delete(page);
        const l = this.#view.container.querySelector<HTMLElement>(`.pr-layer[data-page="${page}"]`);
        if (l) this.renderPage(page, l);
      }
    }, ms + 60);
  }

  // ---------- Ô chữ ----------

  startEditing(id: string): void {
    const a = this.#store.get(id);
    if (!a || a.type !== "textbox") return;
    this.#editingId = id;
    const box = this.#view.container.querySelector<HTMLElement>(`.pr-textbox[data-id="${CSS.escape(id)}"]`);
    const text = box?.querySelector<HTMLElement>(".pr-tb-text");
    if (!box || !text) return;
    box.classList.add("is-editing");
    try {
      text.contentEditable = "plaintext-only";
    } catch {
      text.contentEditable = "true";
    }
    text.focus();
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(false);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    const finish = () => {
      text.removeEventListener("blur", finish);
      text.removeEventListener("keydown", onKey);
      this.#editingId = null;
      const value = (text.innerText ?? text.textContent ?? "").replace(/\n+$/, "");
      if (!value.trim()) this.#store.remove(id);
      else if (value !== a.text) this.#store.update(id, { text: value });
      else this.renderAll();
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        text.blur();
      }
    };
    text.addEventListener("blur", finish);
    text.addEventListener("keydown", onKey);
  }

  // ---------- Con trỏ ----------

  #cancelGestures(): void {
    if (this.#stroke) this.#stroke.path.remove();
    // Ghi chú đang kéo dở: trả về chỗ cũ (vị trí mới chỉ được lưu khi nhấc tay).
    const drag = this.#drag;
    if (drag?.moved) {
      drag.element.style.left = pct(drag.origX);
      drag.element.style.top = pct(drag.origY);
    }
    if (this.#textDrag) window.getSelection()?.removeAllRanges();
    this.#stroke = null;
    this.#drag = null;
    this.#erasing = null;
    this.#textDrag = null;
    this.#gesturePointer = null;
  }

  /** Ngón tay (khi chưa bật "Vẽ bằng ngón tay") để cuộn trang và chạm: không vẽ, không vuốt để tẩy hay bôi màu. */
  #fingerScrolls(e: PointerEvent): boolean {
    return e.pointerType === "touch" && !this.#cb.getFingerDraw();
  }

  /**
   * Apple Pencil đang vẽ, tẩy hay bôi màu: chặn trình duyệt cuộn trang theo bút (ngón tay vẫn cuộn).
   * Safari cho biết chạm nào là bút qua `touchType`. Bật "Vẽ bằng ngón tay" thì ngón tay đang vẽ
   * cũng được chặn, để iOS khỏi tự chọn chữ hay hiện kính lúp khi giữ ngón lâu.
   * (pointerdown đến trước touchstart, nên #gesturePointer đã có giá trị.)
   */
  #onTouchStart(e: TouchEvent): void {
    const tool = this.#cb.getTool();
    if (tool !== "ink" && tool !== "eraser" && tool !== "highlight") return;
    const stylus = Array.from(e.changedTouches).some((t) => (t as Touch & { touchType?: string }).touchType === "stylus");
    const drawingFinger = this.#gesturePointer === "touch" && e.touches.length === 1 && this.#cb.getFingerDraw();
    if (stylus || this.#gesturePointer === "pen" || drawingFinger) e.preventDefault();
  }

  #onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.#lastPointerType = e.pointerType;
    const target = e.target as Element;
    const tool = this.#cb.getTool();
    this.#down = { x: e.clientX, y: e.clientY, time: Date.now(), tool };
    if (target.closest(".pr-textbox.is-editing .pr-tb-text")) return;
    // Ngón thứ hai chạm xuống khi một ngón đang vẽ, tẩy hay kéo: đó là chụm để phóng to (Reader.tsx),
    // bỏ thao tác đang dở. Bàn tay chạm lúc đang vẽ bằng Apple Pencil thì không tính.
    if (e.pointerType === "touch" && this.#gesturePointer === "touch") {
      this.#cancelGestures();
      return;
    }
    const finger = this.#fingerScrolls(e);

    // Kéo ghi chú dán hoặc ô chữ.
    const draggable = target.closest<HTMLElement>(".pr-note, .pr-hl-mark, .pr-tb-handle, .pr-textbox");
    if (draggable && tool !== "ink") {
      const id = draggable.dataset.id!;
      const a = this.#store.get(id);
      if (tool === "eraser") {
        // Ngón tay: xóa khi nhấc tay mà không vuốt (xem #onPointerUp).
        if (finger) return;
        e.preventDefault();
        this.#store.remove(id);
        return;
      }
      if (a && (a.type === "note" || a.type === "textbox") && !draggable.classList.contains("pr-hl-mark")) {
        e.preventDefault();
        const element = (draggable.closest<HTMLElement>(".pr-note, .pr-textbox") ?? draggable) as HTMLElement;
        const pageRect = element.closest(".page")!.getBoundingClientRect();
        this.#drag = {
          id,
          pointerId: e.pointerId,
          element,
          startX: e.clientX,
          startY: e.clientY,
          origX: a.x,
          origY: a.y,
          pageRect,
          moved: false,
        };
        this.#gesturePointer = e.pointerType;
        element.setPointerCapture(e.pointerId);
        return;
      }
      if (a?.type === "highlight") {
        e.preventDefault();
        this.#cb.onSelectAnnotation(id, { x: e.clientX, y: e.clientY });
        return;
      }
    }

    const inkPath = target.closest<SVGPathElement>(".pr-ink-path");
    if (inkPath && tool !== "ink") {
      if (tool === "eraser" && finger) return;
      e.preventDefault();
      const id = inkPath.dataset.id!;
      if (tool === "eraser") this.#store.remove(id);
      else this.#cb.onSelectAnnotation(id, { x: e.clientX, y: e.clientY });
      return;
    }

    if (tool === "eraser") {
      if (finger) return;
      e.preventDefault();
      this.#erasing = e.pointerId;
      this.#gesturePointer = e.pointerType;
      this.#eraseAt(target, e.clientX, e.clientY, true);
      return;
    }

    // Bôi màu bằng Apple Pencil (hay ngón tay khi bật "Vẽ bằng ngón tay"): kéo bút qua chữ là bôi.
    if (tool === "highlight" && (e.pointerType === "pen" || (e.pointerType === "touch" && !finger))) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      this.#textDrag = { pointerId: e.pointerId, start: caretAt(e.clientX, e.clientY, this.#view.container) };
      this.#gesturePointer = e.pointerType;
      return;
    }

    const point = pointOnPage(target, e.clientX, e.clientY);
    if (!point) return;
    if (tool === "ink") {
      // Ngón tay cuộn trang; vẽ bằng Apple Pencil hay chuột.
      if (finger) return;
      e.preventDefault();
      const layer = this.ensureLayer(point.page, point.div);
      const svg = layer.querySelector<SVGSVGElement>(".pr-ink-layer")!;
      const height = (1000 * point.div.clientHeight) / point.div.clientWidth;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("class", "pr-ink-path is-drawing");
      path.setAttribute("stroke", COLORS[this.#cb.getColor()].hex);
      path.setAttribute("stroke-width", String(Math.max(0.5, this.#cb.getInkWidth() * 1000)));
      svg.append(path);
      this.#stroke = {
        pointerId: e.pointerId,
        page: point.page,
        layer,
        pageRect: point.div.getBoundingClientRect(),
        points: [clamp(point.x, 0, 1), clamp(point.y, 0, 1)],
        path,
        height,
      };
      this.#gesturePointer = e.pointerType;
      path.setAttribute("d", pathData(this.#stroke.points, height));
      layer.setPointerCapture(e.pointerId);
      return;
    }
    // Cảm ứng: dán ghi chú hay tạo ô chữ lúc nhấc tay (vuốt để cuộn trang thì không tạo).
    if ((tool === "note" || tool === "textbox") && e.pointerType !== "mouse") return;
    if (tool === "note") {
      e.preventDefault();
      this.#createNote(point, e.clientX, e.clientY);
      return;
    }
    if (tool === "textbox") {
      e.preventDefault();
      this.#createTextBox(point);
    }
  }

  #createNote(point: { page: number; x: number; y: number }, clientX: number, clientY: number): void {
    const now = new Date().toISOString();
    const note: NoteAnnotation = {
      id: uid("n"),
      type: "note",
      page: point.page,
      x: clamp(point.x - 0.012, 0, 0.98),
      y: clamp(point.y - 0.01, 0, 0.98),
      color: this.#cb.getColor(),
      note: "",
      createdAt: now,
      updatedAt: now,
    };
    this.#store.add(note);
    this.#cb.onNoteCreated(note, { x: clientX, y: clientY });
  }

  #createTextBox(point: { page: number; x: number; y: number }): void {
    const now = new Date().toISOString();
    const box: TextBoxAnnotation = {
      id: uid("t"),
      type: "textbox",
      page: point.page,
      x: clamp(point.x, 0, 0.9),
      y: clamp(point.y - 0.008, 0, 0.97),
      w: Math.min(0.32, 1 - clamp(point.x, 0, 0.9)),
      text: "",
      fontSize: 10,
      color: this.#cb.getColor(),
      note: "",
      createdAt: now,
      updatedAt: now,
    };
    this.#store.add(box);
    this.renderAll();
    requestAnimationFrame(() => this.startEditing(box.id));
  }

  /** Tẩy: xóa nét vẽ (hoặc, khi bấm, cả vùng bôi màu) dưới con trỏ. */
  #eraseAt(target: EventTarget | null, clientX: number, clientY: number, includeHighlights: boolean): void {
    const hit = this.#hitInk(target, clientX, clientY) ?? (includeHighlights ? this.#hitHighlight(target, clientX, clientY) : null);
    if (hit) this.#store.remove(hit);
  }

  #onPointerMove(e: PointerEvent): void {
    if (this.#erasing === e.pointerId && e.buttons & 1) {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      this.#eraseAt(el, e.clientX, e.clientY, false);
      return;
    }
    const drag = this.#drag;
    if (drag && e.pointerId === drag.pointerId) {
      const dx = (e.clientX - drag.startX) / drag.pageRect.width;
      const dy = (e.clientY - drag.startY) / drag.pageRect.height;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
      drag.moved = true;
      drag.element.style.left = pct(clamp(drag.origX + dx, 0, 0.98));
      drag.element.style.top = pct(clamp(drag.origY + dy, 0, 0.98));
      return;
    }
    const textDrag = this.#textDrag;
    if (textDrag && e.pointerId === textDrag.pointerId) {
      const caret = caretAt(e.clientX, e.clientY, this.#view.container);
      if (!caret) return;
      if (!textDrag.start) textDrag.start = caret;
      else selectBetween(textDrag.start, caret);
      return;
    }
    const stroke = this.#stroke;
    if (stroke && e.pointerId === stroke.pointerId) {
      const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
      for (const ev of events.length ? events : [e]) {
        const x = clamp((ev.clientX - stroke.pageRect.left) / stroke.pageRect.width, 0, 1);
        const y = clamp((ev.clientY - stroke.pageRect.top) / stroke.pageRect.height, 0, 1);
        const n = stroke.points.length;
        if (Math.hypot(x - stroke.points[n - 2]!, y - stroke.points[n - 1]!) < 0.0015) continue;
        stroke.points.push(x, y);
      }
      stroke.path.setAttribute("d", pathData(stroke.points, stroke.height));
    }
  }

  #onPointerUp(e: PointerEvent): void {
    if (this.#erasing === e.pointerId) {
      this.#erasing = null;
      this.#gesturePointer = null;
      return;
    }
    const drag = this.#drag;
    if (drag && e.pointerId === drag.pointerId) {
      this.#drag = null;
      this.#gesturePointer = null;
      if (drag.moved) {
        const dx = (e.clientX - drag.startX) / drag.pageRect.width;
        const dy = (e.clientY - drag.startY) / drag.pageRect.height;
        this.#store.update(drag.id, { x: clamp(drag.origX + dx, 0, 0.98), y: clamp(drag.origY + dy, 0, 0.98) });
      } else {
        this.#cb.onSelectAnnotation(drag.id, { x: e.clientX, y: e.clientY });
      }
      return;
    }
    const stroke = this.#stroke;
    if (stroke && e.pointerId === stroke.pointerId) {
      this.#stroke = null;
      this.#gesturePointer = null;
      this.#finishStroke(stroke);
      return;
    }
    const down = this.#down;
    // Dùng công cụ của lúc nhấn chuột: cú bấm dán ghi chú không được hiểu là "bấm ra ngoài để bỏ chọn".
    const tool = down?.tool ?? this.#cb.getTool();
    const target = e.target;
    const clientX = e.clientX;
    const clientY = e.clientY;
    const mouse = e.pointerType === "mouse";
    // Ngón tay rung nhẹ khi chạm: cho lệch nhiều hơn chuột.
    const isClick = !!down && Math.hypot(clientX - down.x, clientY - down.y) < (mouse ? 5 : 10);

    const textDrag = this.#textDrag;
    if (textDrag && e.pointerId === textDrag.pointerId) {
      this.#textDrag = null;
      this.#gesturePointer = null;
      const selections = readSelection(this.#view.container);
      if (selections) {
        this.#cb.onTextSelected(selections, { x: clientX, y: clientY }, "pointer");
        return;
      }
      if (!isClick) return;
      const hit = this.#hitHighlight(target, clientX, clientY) ?? this.#hitInk(target, clientX, clientY);
      this.#cb.onSelectAnnotation(hit, hit ? { x: clientX, y: clientY } : undefined);
      return;
    }

    // Cảm ứng, chạm mà không vuốt: tẩy chú thích dưới ngón tay, dán ghi chú, tạo ô chữ.
    if (!mouse && isClick) {
      if (tool === "eraser" && this.#fingerScrolls(e)) {
        const el = target instanceof Element ? target.closest<HTMLElement>(".pr-note, .pr-hl-mark, .pr-tb-handle, .pr-textbox") : null;
        if (el?.dataset.id) this.#store.remove(el.dataset.id);
        else this.#eraseAt(target, clientX, clientY, true);
        return;
      }
      if (tool === "note" || tool === "textbox") {
        const point = pointOnPage(target, clientX, clientY);
        if (!point) return;
        if (tool === "note") this.#createNote(point, clientX, clientY);
        else this.#createTextBox(point);
        return;
      }
    }

    if (tool !== "select" && tool !== "highlight") return;
    // Đợi trình duyệt cập nhật vùng chọn rồi mới đọc. Cảm ứng: vùng chọn (chạm giữ) được đọc
    // khi đã đứng yên, ở #onSelectionChange; ở đây chỉ xử lý cú chạm vào chú thích.
    setTimeout(() => {
      const selections = readSelection(this.#view.container);
      if (selections) {
        if (mouse) this.#cb.onTextSelected(selections, { x: clientX, y: clientY }, "pointer");
        return;
      }
      if (!isClick) return;
      const hit = this.#hitHighlight(target, clientX, clientY) ?? this.#hitInk(target, clientX, clientY);
      this.#cb.onSelectAnnotation(hit, hit ? { x: clientX, y: clientY } : undefined);
    }, 0);
  }

  /**
   * Cảm ứng: chạm giữ để chọn chữ rồi kéo hai tay cầm để chỉnh. Chờ vùng chọn đứng yên mới báo,
   * kèm vị trí ngay dưới vùng chọn (menu Sao chép của iPad nằm phía trên vùng chọn).
   */
  #onSelectionChange(): void {
    if (this.#lastPointerType === "mouse" || this.#textDrag) return;
    if (this.#selectionTimer) clearTimeout(this.#selectionTimer);
    this.#selectionTimer = setTimeout(() => {
      this.#selectionTimer = null;
      if (this.#lastPointerType === "mouse" || this.#textDrag) return;
      const tool = this.#cb.getTool();
      if (tool !== "select" && tool !== "highlight") return;
      const selections = readSelection(this.#view.container);
      const rect = selections ? selectionBounds() : null;
      if (!selections || !rect) return;
      this.#cb.onTextSelected(selections, { x: rect.left + rect.width / 2, y: rect.bottom + 24, flipY: rect.top - 56 }, "touch");
    }, TOUCH_SELECTION_DELAY);
  }

  #onDoubleClick(e: MouseEvent): void {
    const box = (e.target as Element).closest<HTMLElement>(".pr-textbox");
    if (box?.dataset.id) {
      e.preventDefault();
      this.startEditing(box.dataset.id);
    }
  }

  #finishStroke(stroke: StrokeState): void {
    if (stroke.points.length < 2) {
      stroke.path.remove();
      return;
    }
    const color = this.#cb.getColor();
    const width = this.#cb.getInkWidth();
    const last = this.#lastInk;
    const previous = last && last.page === stroke.page && Date.now() - last.at < 2500 ? this.#store.get(last.id) : undefined;
    if (previous && previous.type === "ink" && previous.color === color && Math.abs(previous.width - width) < 1e-6) {
      // Các nét vẽ liên tiếp gộp thành một chú thích (như Zotero).
      this.#store.update(previous.id, { paths: [...previous.paths, stroke.points] });
      this.#lastInk = { id: previous.id, page: stroke.page, at: Date.now() };
      return;
    }
    const now = new Date().toISOString();
    const ink: InkAnnotation = {
      id: uid("i"),
      type: "ink",
      page: stroke.page,
      paths: [stroke.points],
      width,
      color,
      note: "",
      createdAt: now,
      updatedAt: now,
    };
    this.#store.add(ink);
    this.#lastInk = { id: ink.id, page: stroke.page, at: Date.now() };
  }

  #hitHighlight(target: EventTarget | null, clientX: number, clientY: number): string | null {
    const point = pointOnPage(target, clientX, clientY);
    if (!point) return null;
    const tol = 0.002;
    const items = this.#store.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const a = items[i]!;
      if (a.page !== point.page || a.type !== "highlight") continue;
      for (const r of a.rects) {
        if (point.x >= r.x - tol && point.x <= r.x + r.w + tol && point.y >= r.y - tol && point.y <= r.y + r.h + tol) {
          return a.id;
        }
      }
    }
    return null;
  }

  /** Nét vẽ gần điểm bấm nhất (cho phép lệch vài pixel, vì nét mảnh khó bấm trúng). */
  #hitInk(target: EventTarget | null, clientX: number, clientY: number): string | null {
    const point = pointOnPage(target, clientX, clientY);
    if (!point || point.div.clientWidth === 0) return null;
    // Đổi trục y sang cùng đơn vị với trục x (bề rộng trang) để đo khoảng cách cho đúng.
    const aspect = point.div.clientHeight / point.div.clientWidth;
    const px = point.x;
    const py = point.y * aspect;
    const tolerance = 6 / point.div.clientWidth;
    const items = this.#store.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const a = items[i]!;
      if (a.page !== point.page || a.type !== "ink") continue;
      const limit = tolerance + a.width / 2;
      for (const p of a.paths) {
        for (let j = 0; j + 1 < p.length; j += 2) {
          const x1 = p[j]!;
          const y1 = p[j + 1]! * aspect;
          const x2 = p[j + 2] ?? x1;
          const y2 = p[j + 3] !== undefined ? p[j + 3]! * aspect : y1;
          if (distanceToSegment(px, py, x1, y1, x2, y2) <= limit) return a.id;
        }
      }
    }
    return null;
  }

  /** Tìm vị trí một đoạn chữ trên trang (dùng để nhấp nháy đoạn được trích dẫn). */
  findTextRects(page: number, needle: string): Rect[] {
    const div = this.#view.pageDiv(page);
    const textLayer = div?.querySelector(".textLayer");
    if (!div || !textLayer) return [];
    const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
    const chars: string[] = [];
    const map: { node: Text; offset: number }[] = [];
    let lastSpace = true;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const node = n as Text;
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        const ch = data[i]!;
        if (/\s/.test(ch)) {
          if (lastSpace) continue;
          chars.push(" ");
          lastSpace = true;
        } else {
          chars.push(ch.toLowerCase());
          lastSpace = false;
        }
        map.push({ node, offset: i });
      }
      if (!lastSpace) {
        // Ranh giới giữa các span: coi như một khoảng trắng mềm.
        chars.push(" ");
        map.push({ node, offset: data.length });
        lastSpace = true;
      }
    }
    const haystack = chars.join("");
    const clean = needle.replace(/\s+/g, " ").trim().toLowerCase();
    if (!clean) return [];
    for (const length of [clean.length, 160, 80, 40]) {
      const probe = clean.slice(0, Math.min(length, clean.length)).trim();
      if (probe.length < 12 && length !== clean.length) break;
      let index = haystack.indexOf(probe);
      if (index < 0) index = haystack.replace(/- /g, "").indexOf(probe.replace(/- /g, ""));
      if (index < 0) continue;
      const start = map[index];
      const end = map[Math.min(map.length - 1, index + probe.length - 1)];
      if (!start || !end) continue;
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, Math.min(end.node.length, end.offset + 1));
      const pageRect = div.getBoundingClientRect();
      const rects: Rect[] = [];
      for (const r of range.getClientRects()) {
        rects.push({
          x: (r.left - pageRect.left) / pageRect.width,
          y: (r.top - pageRect.top) / pageRect.height,
          w: r.width / pageRect.width,
          h: r.height / pageRect.height,
        });
      }
      return rects.filter((r) => r.w > 0 && r.h > 0 && r.h < 0.12);
    }
    return [];
  }
}

export function annotationAnchorRect(a: Annotation): Rect {
  switch (a.type) {
    case "highlight": {
      const xs = a.rects.map((r) => r.x);
      const ys = a.rects.map((r) => r.y);
      const x2 = a.rects.map((r) => r.x + r.w);
      const y2 = a.rects.map((r) => r.y + r.h);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...x2) - Math.min(...xs), h: Math.max(...y2) - Math.min(...ys) };
    }
    case "ink": {
      const xs = a.paths.flatMap((p) => p.filter((_v, i) => i % 2 === 0));
      const ys = a.paths.flatMap((p) => p.filter((_v, i) => i % 2 === 1));
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    case "textbox":
      return { x: a.x, y: a.y, w: a.w, h: 0.03 };
    default:
      return { x: a.x, y: a.y, w: 0.025, h: 0.02 };
  }
}

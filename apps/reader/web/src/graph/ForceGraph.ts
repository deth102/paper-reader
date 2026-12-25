/*
 * Vẽ đồ thị tương tác trên canvas: bố cục bằng d3-force, kéo để di chuyển, lăn chuột để phóng to tại vị trí chuột,
 * rê chuột để làm nổi các điểm nối, bấm để chọn, bấm đúp vào bài để mở bài.
 *
 * Khung nhìn tự căn đồ thị vào giữa (chừa chỗ cho chú giải và tên bài) trong lúc bố cục còn chạy,
 * cho tới khi người dùng tự kéo hay phóng to; đổi phạm vi hoặc bấm "Vừa màn hình" thì căn lại.
 * Chữ hiện dần khi phóng to và được đặt theo độ quan trọng, dưới hoặc trên điểm: chữ nào sẽ đè lên chữ đã đặt
 * hay lên điểm khác thì bỏ, phóng to thêm là hiện. Mọi chữ có viền trắng để đọc được trên đường nối;
 * điểm vẽ sau chữ nên không điểm nào bị chữ che mất.
 */
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import type { GraphView, ViewEdge, ViewNode } from "../../../shared/graphView.ts";
import { t } from "../../../shared/i18n.ts";
import { graphPalette, kindColor } from "./colors.ts";

interface SimNode extends SimulationNodeDatum {
  id: string;
  data: ViewNode;
  r: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  data: ViewEdge;
  inner: boolean;
}

interface Transform {
  x: number;
  y: number;
  k: number;
}

export interface ForceGraphCallbacks {
  onSelect(node: ViewNode | null): void;
  /** Bấm đúp vào một điểm. */
  onOpen(node: ViewNode): void;
}

/** Phần khung bị lớp khác che (ví dụ chú giải ở đáy), tính bằng px. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const MIN_K = 0.12;
const MAX_K = 6;
/** Tự căn thì không phóng to quá mức này. */
const FIT_MAX_K = 3.2;
/** Phóng to quá mức này thì điểm không to thêm nữa, chỉ giãn khoảng cách (đồ thị ít điểm vẫn gọn mắt). */
const NODE_MAX_SCALE = 1.6;
/** Từ mức phóng này trở lên mới hiện tên bài. */
const PAPER_LABEL_K = 0.42;
const FONT = '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif';
const LABEL_H = 15;

function radius(node: ViewNode): number {
  if (node.type === "paper") return 8 + Math.min(8, Math.sqrt(node.degree) * 1.5);
  return 4.5 + Math.min(7, Math.max(0, (node.papers ?? 1) - 1) * 1.8 + Math.sqrt(node.degree) * 0.7);
}

/** Độ ưu tiên khi đặt chữ: bài trước, rồi khái niệm có ở nhiều bài, rồi khái niệm nối nhiều. */
function labelRank(node: ViewNode): number {
  if (node.type === "paper") return 1e6 + node.degree;
  return (node.papers ?? 1) * 1000 + node.degree;
}

/** Bán kính điểm (đơn vị đồ thị) ở mức phóng k. */
function nodeRadius(n: SimNode, k: number): number {
  return k > NODE_MAX_SCALE ? (n.r * NODE_MAX_SCALE) / k : n.r;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export class ForceGraph {
  readonly #container: HTMLElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #callbacks: ForceGraphCallbacks;
  #nodes: SimNode[] = [];
  #links: SimLink[] = [];
  #byId = new Map<string, SimNode>();
  #neighbors = new Map<string, Set<string>>();
  #positions = new Map<string, { x: number; y: number }>();
  #labelOrder: SimNode[] = [];
  #textWidths = new Map<string, number>();
  #sim: Simulation<SimNode, SimLink> | null = null;
  #t: Transform = { x: 0, y: 0, k: 1 };
  #width = 0;
  #height = 0;
  #dpr = 1;
  #insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  #hover: SimNode | null = null;
  #selected: string | null = null;
  #highlight: Set<string> | null = null;
  #raf = 0;
  #dirty = true;
  #active = true;
  /** Máy tự căn khung nhìn, cho tới khi người dùng tự kéo hay phóng to. */
  #autoFit = true;
  /** Đang dịch dần khung nhìn về vị trí vừa khung. */
  #following = false;
  #anim: { from: Transform; to: Transform; start: number } | null = null;
  #drag: { node: SimNode | null; x: number; y: number; moved: boolean; tx: number; ty: number; pointerId: number } | null = null;
  /** Cảm ứng (iPad): các ngón đang chạm. Hai ngón thì chụm để phóng to, cùng dời để kéo. */
  #touches = new Map<number, { x: number; y: number }>();
  #pinch: { distance: number; x: number; y: number } | null = null;
  /** Lần chạm trước, để nhận "chạm hai lần" (Safari trên iPad không phải lúc nào cũng báo bấm đúp). */
  #lastTap: { at: number; x: number; y: number } | null = null;
  #lastPointerType = "mouse";
  readonly #resize: ResizeObserver;
  readonly #cleanup: (() => void)[] = [];

  constructor(container: HTMLElement, callbacks: ForceGraphCallbacks) {
    this.#container = container;
    this.#callbacks = callbacks;
    this.#canvas = document.createElement("canvas");
    this.#canvas.className = "graph-canvas";
    this.#canvas.tabIndex = 0;
    this.#canvas.setAttribute("role", "img");
    container.append(this.#canvas);
    this.#ctx = this.#canvas.getContext("2d")!;
    this.#resize = new ResizeObserver(() => this.#onResize());
    this.#resize.observe(container);
    this.#onResize();
    this.#bindEvents();
    // Đổi theme: vẽ lại bằng bảng màu mới.
    const onTheme = () => {
      this.#dirty = true;
    };
    window.addEventListener("pr-themechange", onTheme);
    this.#cleanup.push(() => window.removeEventListener("pr-themechange", onTheme));
    // Phông chữ tải xong thì đo lại bề rộng chữ.
    void document.fonts?.ready.then(() => {
      this.#textWidths.clear();
      if (this.#autoFit) this.#following = true;
      this.#dirty = true;
    });
    this.#loop();
  }

  // ---------- Dữ liệu ----------

  /** `refit`: dữ liệu của một phạm vi khác (căn lại khung nhìn), không phải bản cập nhật của phạm vi đang xem. */
  setData(view: GraphView, refit = false): void {
    // Giữ vị trí của các điểm đã có (đổi phạm vi không làm đồ thị nhảy lung tung).
    for (const n of this.#nodes) if (n.x !== undefined && n.y !== undefined) this.#positions.set(n.id, { x: n.x, y: n.y });
    const communities = new Map<number, number>();
    view.communities.forEach((c, i) => communities.set(c.id, i));
    const groups = Math.max(1, view.communities.length);
    const spread = Math.sqrt(view.nodes.length) * 26 + 40;
    let fresh = 0;
    this.#nodes = view.nodes.map((data, i) => {
      const known = this.#positions.get(data.id);
      const node: SimNode = { id: data.id, data, r: radius(data) };
      if (known) {
        node.x = known.x;
        node.y = known.y;
      } else {
        // Đặt các cụm quanh một vòng tròn để bố cục nhanh ổn định.
        fresh++;
        const g = communities.get(data.community) ?? 0;
        const angle = (g / groups) * Math.PI * 2;
        const jitter = (i * 2.399963) % (Math.PI * 2);
        const center = groups > 1 ? spread * 0.6 : 0;
        node.x = Math.cos(angle) * center + Math.cos(jitter) * (12 + (i % 17) * 3);
        node.y = Math.sin(angle) * center + Math.sin(jitter) * (12 + (i % 13) * 3);
      }
      return node;
    });
    this.#byId = new Map(this.#nodes.map((n) => [n.id, n]));
    this.#labelOrder = [...this.#nodes].sort((a, b) => labelRank(b.data) - labelRank(a.data));
    this.#links = view.edges
      .filter((e) => this.#byId.has(e.source) && this.#byId.has(e.target))
      .map((e) => ({ source: e.source, target: e.target, data: e, inner: !e.source.startsWith("p:") && !e.target.startsWith("p:") }));
    this.#neighbors = new Map();
    for (const l of this.#links) {
      const a = l.source as string;
      const b = l.target as string;
      if (!this.#neighbors.has(a)) this.#neighbors.set(a, new Set());
      if (!this.#neighbors.has(b)) this.#neighbors.set(b, new Set());
      this.#neighbors.get(a)!.add(b);
      this.#neighbors.get(b)!.add(a);
    }
    if (this.#selected && !this.#byId.has(this.#selected)) this.#selected = null;
    if (this.#hover && !this.#byId.has(this.#hover.id)) this.#hover = null;

    this.#sim?.stop();
    const sim = forceSimulation<SimNode, SimLink>(this.#nodes)
      .force(
        "link",
        forceLink<SimNode, SimLink>(this.#links)
          .id((d) => d.id)
          .distance((l) => (l.inner ? 42 : l.data.relation === "mentions" ? 64 : 56))
          .strength((l) => Math.min(1, 0.35 + l.data.weight * 0.15)),
      )
      .force("charge", forceManyBody<SimNode>().strength((d) => (d.data.type === "paper" ? -340 : -110)).distanceMax(600))
      .force("collide", forceCollide<SimNode>((d) => d.r + (d.data.type === "paper" ? 10 : 4)).strength(0.9))
      .force("x", forceX<SimNode>(0).strength(0.035))
      .force("y", forceY<SimNode>(0).strength(0.035))
      // Nguội nhanh hơn mặc định một chút (~4 giây thay vì ~5) để đồ thị sớm đứng yên.
      .alphaDecay(0.03)
      .stop();
    const share = this.#nodes.length ? fresh / this.#nodes.length : 1;
    sim.alpha(share > 0.3 ? 1 : 0.35);
    if (reducedMotion()) {
      // Không chạy hiệu ứng chuyển động: tính xong bố cục ngay.
      sim.tick(Math.ceil(Math.log(sim.alphaMin() / sim.alpha()) / Math.log(1 - sim.alphaDecay())));
    } else if (fresh) {
      // Bố cục trước vài bước để lần vẽ đầu tiên không bị dồn cục.
      sim.tick(Math.min(80, Math.round(30 + fresh / 4)));
    }
    this.#sim = sim;
    if (refit) this.#autoFit = true;
    if (this.#autoFit) {
      this.#following = true;
      this.#anim = null;
      // Phần lớn điểm là mới: đặt khung nhìn ngay thay vì lướt từ chỗ cũ.
      if (share > 0.3 || reducedMotion()) this.#snapToFit();
    }
    this.#canvas.setAttribute(
      "aria-label",
      t("Đồ thị: {papers}, {concepts}. Dùng khung Chi tiết bên phải để đọc nội dung.", {
        papers: t("{n} bài", { n: view.papers }),
        concepts: t("{n} khái niệm", { n: view.nodes.length - view.papers }),
      }),
    );
    this.#dirty = true;
  }

  get selected(): string | null {
    return this.#selected;
  }

  setSelected(id: string | null): void {
    if (this.#selected === id) return;
    this.#selected = id && this.#byId.has(id) ? id : null;
    this.#dirty = true;
  }

  /** Làm nổi các điểm khớp ô tìm (null = bỏ). */
  setHighlight(ids: Set<string> | null): void {
    this.#highlight = ids && ids.size ? ids : null;
    this.#dirty = true;
  }

  /** Phần khung bị che (chú giải…): khi tự căn, đồ thị nằm trong phần còn lại. */
  setInsets(insets: Partial<Insets>): void {
    const next = { ...this.#insets, ...insets };
    const old = this.#insets;
    if (next.top === old.top && next.right === old.right && next.bottom === old.bottom && next.left === old.left) return;
    this.#insets = next;
    if (this.#autoFit) this.#following = true;
  }

  /** Đưa một điểm vào giữa màn hình. */
  centerOn(id: string): void {
    const n = this.#byId.get(id);
    if (!n || n.x === undefined || n.y === undefined) return;
    this.#releaseCamera();
    const k = Math.max(this.#t.k, 1.1);
    const ins = this.#insets;
    const cx = ins.left + (this.#width - ins.left - ins.right) / 2;
    const cy = ins.top + (this.#height - ins.top - ins.bottom) / 2;
    this.#animateTo({ x: cx - n.x * k, y: cy - n.y * k, k });
  }

  /** Căn đồ thị vừa khung, và tiếp tục bám theo khi bố cục còn chạy. */
  fit(animate = true): void {
    this.#autoFit = true;
    this.#following = true;
    this.#anim = null;
    if (!animate || reducedMotion()) this.#snapToFit();
    this.#dirty = true;
  }

  zoomBy(factor: number): void {
    this.#zoomAt(this.#width / 2, this.#height / 2, factor, true);
  }

  /** Màn hình Đồ thị đang ẩn: ngừng vẽ cho đỡ tốn máy. */
  setActive(active: boolean): void {
    this.#active = active;
    if (active) {
      this.#onResize();
      this.#dirty = true;
      this.#loop();
    }
  }

  focus(): void {
    this.#canvas.focus({ preventScroll: true });
  }

  destroy(): void {
    cancelAnimationFrame(this.#raf);
    this.#sim?.stop();
    this.#resize.disconnect();
    for (const fn of this.#cleanup) fn();
    this.#canvas.remove();
  }

  // ---------- Khung nhìn ----------

  /** Người dùng tự điều khiển khung nhìn: thôi tự căn. */
  #releaseCamera(): void {
    this.#autoFit = false;
    this.#following = false;
  }

  #snapToFit(): void {
    const to = this.#fitTransform();
    if (!to) return;
    this.#t = to;
    this.#dirty = true;
  }

  /**
   * Khung nhìn để cả đồ thị (kể cả tên bài, vốn không co theo mức phóng) nằm gọn trong phần khung không bị che.
   * Tìm mức phóng lớn nhất còn vừa bằng chia đôi, vì bề rộng chữ không đổi theo mức phóng.
   */
  #fitTransform(): Transform | null {
    if (!this.#nodes.length || this.#width < 2 || this.#height < 2) return null;
    const ins = this.#insets;
    const pad = 24;
    const availW = Math.max(60, this.#width - ins.left - ins.right - pad * 2);
    const availH = Math.max(60, this.#height - ins.top - ins.bottom - pad * 2);
    const box = (k: number) => {
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      const labels = k > PAPER_LABEL_K;
      for (const n of this.#nodes) {
        const x = (n.x ?? 0) * k;
        const y = (n.y ?? 0) * k;
        const r = nodeRadius(n, k) * k;
        let half = r;
        let below = r;
        if (labels && n.data.type === "paper") {
          half = Math.max(r, this.#textWidth(n, false) / 2);
          below = r + 4 + LABEL_H;
        }
        if (x - half < x0) x0 = x - half;
        if (x + half > x1) x1 = x + half;
        if (y - r < y0) y0 = y - r;
        if (y + below > y1) y1 = y + below;
      }
      return { x0, x1, y0, y1 };
    };
    const fits = (b: ReturnType<typeof box>) => b.x1 - b.x0 <= availW && b.y1 - b.y0 <= availH;
    let lo = MIN_K;
    let hi = FIT_MAX_K;
    if (fits(box(hi))) lo = hi;
    else {
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2;
        if (fits(box(mid))) lo = mid;
        else hi = mid;
      }
    }
    const b = box(lo);
    return {
      k: lo,
      x: ins.left + pad + (availW - (b.x1 - b.x0)) / 2 - b.x0,
      y: ins.top + pad + (availH - (b.y1 - b.y0)) / 2 - b.y0,
    };
  }

  /** Dịch dần khung nhìn về vị trí vừa khung; dừng khi đã tới và bố cục đã đứng yên. */
  #follow(running: boolean): void {
    const to = this.#fitTransform();
    if (!to) {
      this.#following = false;
      return;
    }
    const t = this.#t;
    const dx = to.x - t.x;
    const dy = to.y - t.y;
    const dk = to.k - t.k;
    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25 && Math.abs(dk) < 0.0004) {
      this.#t = to;
      if (!running) this.#following = false;
    } else {
      const a = reducedMotion() ? 1 : 0.14;
      this.#t = { x: t.x + dx * a, y: t.y + dy * a, k: t.k + dk * a };
    }
    this.#dirty = true;
  }

  #animateTo(to: Transform): void {
    if (reducedMotion()) {
      this.#t = to;
      this.#dirty = true;
      return;
    }
    this.#anim = { from: { ...this.#t }, to, start: performance.now() };
  }

  // ---------- Vẽ ----------

  #onResize(): void {
    const rect = this.#container.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    if (width === this.#width && height === this.#height && dpr === this.#dpr) return;
    const first = this.#width <= 1;
    // Không tự căn: giữ tâm màn hình khi đổi kích thước.
    if (!first && !this.#autoFit) {
      this.#t.x += (width - this.#width) / 2;
      this.#t.y += (height - this.#height) / 2;
    }
    this.#width = width;
    this.#height = height;
    this.#dpr = dpr;
    this.#canvas.width = Math.round(width * dpr);
    this.#canvas.height = Math.round(height * dpr);
    this.#canvas.style.width = `${width}px`;
    this.#canvas.style.height = `${height}px`;
    if (this.#autoFit && this.#nodes.length) {
      if (first) this.#snapToFit();
      else this.#following = true;
    }
    this.#dirty = true;
  }

  #loop = (): void => {
    cancelAnimationFrame(this.#raf);
    if (!this.#active) return;
    this.#raf = requestAnimationFrame(() => {
      const sim = this.#sim;
      const running = sim !== null && sim.alpha() > sim.alphaMin();
      if (running) {
        sim.tick();
        this.#dirty = true;
      }
      if (this.#following && !this.#drag) this.#follow(running);
      else if (this.#anim) {
        const p = Math.min(1, (performance.now() - this.#anim.start) / 240);
        const e = 1 - (1 - p) ** 3;
        const { from, to } = this.#anim;
        this.#t = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e };
        if (p >= 1) this.#anim = null;
        this.#dirty = true;
      }
      if (this.#dirty) {
        this.#dirty = false;
        this.#draw();
      }
      this.#loop();
    });
  };

  #focusSet(): Set<string> | null {
    const focus = this.#hover?.id ?? this.#selected;
    if (!focus) return null;
    const set = new Set(this.#neighbors.get(focus) ?? []);
    set.add(focus);
    return set;
  }

  #labelText(n: SimNode, isFocus: boolean): string {
    return truncate(n.data.label, isFocus ? 90 : n.data.type === "paper" ? 44 : 30);
  }

  /** Bề rộng chữ trên màn hình (px), không phụ thuộc mức phóng. */
  #textWidth(n: SimNode, isFocus: boolean): number {
    const isPaper = n.data.type === "paper";
    const label = this.#labelText(n, isFocus);
    const key = `${isPaper ? "p" : "c"}|${label}`;
    let width = this.#textWidths.get(key);
    if (width === undefined) {
      this.#ctx.font = `${isPaper ? 600 : 500} ${isPaper ? 12 : 11.5}px ${FONT}`;
      width = this.#ctx.measureText(label).width;
      this.#textWidths.set(key, width);
    }
    return width;
  }

  #draw(): void {
    const ctx = this.#ctx;
    const { k } = this.#t;
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.clearRect(0, 0, this.#width, this.#height);
    ctx.translate(this.#t.x, this.#t.y);
    ctx.scale(k, k);
    const focus = this.#focusSet();
    const focusId = this.#hover?.id ?? this.#selected;
    const screen = (px: number) => px / k;
    const edgeWidth = screen(1.2 * Math.min(1.6, Math.max(0.7, k)));
    const colors = graphPalette();

    // Đường nối.
    ctx.lineCap = "round";
    for (const l of this.#links) {
      const s = l.source as SimNode;
      const t = l.target as SimNode;
      if (s.x === undefined || t.x === undefined) continue;
      const touches = focusId !== null && (s.id === focusId || t.id === focusId);
      ctx.globalAlpha = focus ? (touches ? 1 : 0.07) : this.#highlight ? 0.35 : 0.9;
      ctx.strokeStyle = touches ? colors.ink : l.inner ? colors.edgeInner : colors.edge;
      ctx.lineWidth = edgeWidth * (touches ? 1.4 : 1) * (1 + Math.min(2, l.data.weight - 1) * 0.35);
      ctx.setLineDash(l.data.inferred ? [screen(4), screen(3)] : []);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y!);
      ctx.lineTo(t.x, t.y!);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Điểm (vẽ sau chữ).
    const drawNodes = () => {
      for (const n of this.#nodes) {
        if (n.x === undefined || n.y === undefined) continue;
        const r = nodeRadius(n, k);
        const dim = focus ? !focus.has(n.id) : this.#highlight ? !this.#highlight.has(n.id) : false;
        ctx.globalAlpha = dim ? 0.16 : 1;
        if (n.id === this.#selected || this.#highlight?.has(n.id)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + screen(5), 0, Math.PI * 2);
          ctx.fillStyle = colors.sel;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        if (n.data.type === "paper") {
          ctx.fillStyle = colors.ink;
          ctx.fill();
          if (!n.data.hasGraph) {
            // Bài chưa có đồ thị: vòng rỗng.
            ctx.beginPath();
            ctx.arc(n.x, n.y, r * 0.45, 0, Math.PI * 2);
            ctx.fillStyle = colors.bg;
            ctx.fill();
          }
        } else {
          ctx.fillStyle = kindColor(n.data.kind);
          ctx.fill();
          ctx.lineWidth = screen(1.5) * Math.min(1.4, Math.max(0.8, k));
          ctx.strokeStyle = colors.ink;
          ctx.stroke();
        }
      }
    };

    // Chữ: nằm trên đường nối, dưới điểm. Đặt theo thứ tự ưu tiên (điểm đang chọn, các điểm nối với nó,
    // điểm khớp ô tìm, rồi bài, khái niệm dùng chung…); chữ nào đè lên chữ đã đặt hay lên điểm khác thì bỏ
    // (riêng tên bài vẫn hiện nếu chỉ đè lên điểm: điểm vẽ sau nên vẫn thấy).
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    const focusNode = focusId ? this.#byId.get(focusId) : undefined;
    const front = (n: SimNode) => (focus?.has(n.id) ?? false) || (this.#highlight?.has(n.id) ?? false);
    const order: SimNode[] = focusNode ? [focusNode] : [];
    for (const n of this.#labelOrder) if (n !== focusNode && front(n)) order.push(n);
    for (const n of this.#labelOrder) if (n !== focusNode && !front(n)) order.push(n);
    const taken: number[] = [];
    const free = (x0: number, y0: number, x1: number, y1: number): boolean => {
      for (let i = 0; i < taken.length; i += 4) {
        if (x0 < taken[i + 2]! && x1 > taken[i]! && y0 < taken[i + 3]! && y1 > taken[i + 1]!) return false;
      }
      return true;
    };
    // Các điểm đang hiện trên màn hình (tọa độ màn hình), để chữ tránh đè lên.
    const circles: number[] = [];
    const circleNodes: SimNode[] = [];
    for (const m of this.#nodes) {
      if (m.x === undefined || m.y === undefined) continue;
      const sr = nodeRadius(m, k) * k + 2;
      const cx = this.#t.x + m.x * k;
      const cy = this.#t.y + m.y * k;
      if (cx + sr < 0 || cx - sr > this.#width || cy + sr < 0 || cy - sr > this.#height) continue;
      circles.push(cx, cy, sr);
      circleNodes.push(m);
    }
    /** Số điểm khác mà ô chữ đè lên (dừng đếm ở `limit`). */
    const nodeHits = (self: SimNode, x0: number, y0: number, x1: number, y1: number, limit = 1): number => {
      let hits = 0;
      for (let i = 0, j = 0; i < circles.length; i += 3, j++) {
        if (circleNodes[j] === self) continue;
        const cx = circles[i]!;
        const cy = circles[i + 1]!;
        const r = circles[i + 2]!;
        const nx = cx < x0 ? x0 : cx > x1 ? x1 : cx;
        const ny = cy < y0 ? y0 : cy > y1 ? y1 : cy;
        if ((nx - cx) ** 2 + (ny - cy) ** 2 < r * r && ++hits >= limit) break;
      }
      return hits;
    };
    for (const n of order) {
      if (n.x === undefined || n.y === undefined) continue;
      const isPaper = n.data.type === "paper";
      const isFocus = n === focusNode;
      const inFocus = focus?.has(n.id) ?? false;
      const show =
        isFocus ||
        inFocus ||
        this.#highlight?.has(n.id) ||
        (!focus && (isPaper ? k > PAPER_LABEL_K : k > 1.25 || ((n.data.papers ?? 0) >= 2 && k > 0.75) || (n.data.degree >= 6 && k > 0.6)));
      if (!show) continue;
      const width = this.#textWidth(n, isFocus);
      const r = nodeRadius(n, k);
      const sx = this.#t.x + n.x * k;
      const x0 = sx - width / 2 - 3;
      const x1 = sx + width / 2 + 3;
      // Chữ nằm dưới điểm; chỗ đó vướng chữ khác hay điểm khác thì thử phía trên.
      const below = this.#t.y + (n.y + r) * k + 4;
      const above = this.#t.y + (n.y - r) * k - 4 - LABEL_H;
      if (x1 < 0 || x0 > this.#width || below + LABEL_H < 0 || above > this.#height) continue;
      const open = (y0: number) => free(x0, y0, x1, y0 + LABEL_H);
      const hits = (y0: number, limit = 1) => nodeHits(n, x0, y0, x1, y0 + LABEL_H, limit);
      let sy: number | null = null;
      if (isFocus) sy = below;
      else if (open(below) && !hits(below)) sy = below;
      else if (open(above) && !hits(above)) sy = above;
      else if (isPaper) {
        // Tên bài: vẫn hiện, ở phía ít đè lên điểm hơn.
        const canBelow = open(below);
        const canAbove = open(above);
        if (canBelow && canAbove) sy = hits(above, 99) < hits(below, 99) ? above : below;
        else sy = canBelow ? below : canAbove ? above : null;
      }
      if (sy === null) continue;
      taken.push(x0, sy, x1, sy + LABEL_H);
      const searchDim = this.#highlight !== null && !this.#highlight.has(n.id) && !inFocus;
      ctx.globalAlpha = (focus && !inFocus) || searchDim ? 0.3 : 1;
      ctx.font = `${isPaper ? 600 : 500} ${screen(isPaper ? 12 : 11.5)}px ${FONT}`;
      const label = this.#labelText(n, isFocus);
      const y = (sy - this.#t.y) / k;
      ctx.lineWidth = screen(4);
      ctx.strokeStyle = colors.bg;
      ctx.strokeText(label, n.x, y);
      ctx.fillStyle = isPaper ? colors.text : colors.text2;
      ctx.fillText(label, n.x, y);
    }

    drawNodes();
    ctx.globalAlpha = 1;
  }

  // ---------- Chuột và bàn phím ----------

  #world(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.#canvas.getBoundingClientRect();
    return { x: (clientX - rect.left - this.#t.x) / this.#t.k, y: (clientY - rect.top - this.#t.y) / this.#t.k };
  }

  #hit(clientX: number, clientY: number): SimNode | null {
    const p = this.#world(clientX, clientY);
    const k = this.#t.k;
    const slack = 4 / k;
    let best: SimNode | null = null;
    let bestD = Infinity;
    for (let i = this.#nodes.length - 1; i >= 0; i--) {
      const n = this.#nodes[i]!;
      if (n.x === undefined || n.y === undefined) continue;
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d <= nodeRadius(n, k) + slack && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  #zoomAt(sx: number, sy: number, factor: number, animate = false): void {
    // Bắt đầu từ vị trí đang hiện (kể cả khi đang lướt dở).
    if (this.#anim) {
      this.#t = { ...this.#anim.to };
      this.#anim = null;
    }
    this.#releaseCamera();
    const k = Math.max(MIN_K, Math.min(MAX_K, this.#t.k * factor));
    const wx = (sx - this.#t.x) / this.#t.k;
    const wy = (sy - this.#t.y) / this.#t.k;
    const to = { k, x: sx - wx * k, y: sy - wy * k };
    if (animate) this.#animateTo(to);
    else {
      this.#t = to;
      this.#dirty = true;
    }
  }

  /** Thôi kéo (điểm hay nền) mà không chọn gì: khi ngón thứ hai chạm xuống để chụm. */
  #cancelDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    if (drag.node) {
      drag.node.fx = null;
      drag.node.fy = null;
      this.#sim?.alphaTarget(0);
    }
  }

  /** Cảm ứng: chạm hai lần vào một điểm để mở bài, vào nền để phóng to chỗ đó. */
  #onTap(e: PointerEvent, node: SimNode | null): void {
    const now = Date.now();
    const last = this.#lastTap;
    if (last && now - last.at < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
      this.#lastTap = null;
      if (node) this.#callbacks.onOpen(node.data);
      else {
        const rect = this.#canvas.getBoundingClientRect();
        this.#zoomAt(e.clientX - rect.left, e.clientY - rect.top, 1.6, true);
      }
      return;
    }
    this.#lastTap = { at: now, x: e.clientX, y: e.clientY };
  }

  #bindEvents(): void {
    const canvas = this.#canvas;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, fn as EventListener, options);
      this.#cleanup.push(() => canvas.removeEventListener(type, fn as EventListener, options));
    };

    on(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        this.#zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-delta * 0.0016));
      },
      { passive: false },
    );

    on("pointerdown", (e) => {
      this.#lastPointerType = e.pointerType;
      if (e.pointerType !== "mouse") {
        // Ngón đầu tiên của một lần chạm mới: bỏ các ngón cũ còn sót (lỡ mất sự kiện nhấc tay).
        if (e.isPrimary) {
          this.#touches.clear();
          this.#pinch = null;
        }
        this.#touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.#touches.size >= 2) {
          // Ngón thứ hai chạm xuống: thôi kéo, chuyển sang chụm.
          this.#cancelDrag();
          const [a, b] = [...this.#touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
          this.#pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const node = this.#hit(e.clientX, e.clientY);
      this.#drag = { node, x: e.clientX, y: e.clientY, moved: false, tx: this.#t.x, ty: this.#t.y, pointerId: e.pointerId };
      this.#anim = null;
      if (node) canvas.style.cursor = "grabbing";
    });

    on("pointermove", (e) => {
      if (this.#touches.has(e.pointerId)) this.#touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pinch = this.#pinch;
      if (pinch && this.#touches.size >= 2) {
        const [a, b] = [...this.#touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        const x = (a.x + b.x) / 2;
        const y = (a.y + b.y) / 2;
        this.#releaseCamera();
        this.#anim = null;
        this.#t.x += x - pinch.x;
        this.#t.y += y - pinch.y;
        const rect = canvas.getBoundingClientRect();
        if (pinch.distance > 0 && distance > 0) this.#zoomAt(x - rect.left, y - rect.top, distance / pinch.distance);
        this.#pinch = { distance, x, y };
        this.#dirty = true;
        return;
      }
      const drag = this.#drag;
      if (drag && drag.pointerId === e.pointerId) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 3) {
          drag.moved = true;
          this.#releaseCamera();
          drag.tx = this.#t.x;
          drag.ty = this.#t.y;
          if (drag.node) {
            this.#sim?.alphaTarget(0.25);
            if ((this.#sim?.alpha() ?? 0) < 0.25) this.#sim?.alpha(0.25);
          } else canvas.style.cursor = "grabbing";
        }
        if (!drag.moved) return;
        if (drag.node) {
          const p = this.#world(e.clientX, e.clientY);
          drag.node.fx = p.x;
          drag.node.fy = p.y;
        } else {
          this.#t.x = drag.tx + dx;
          this.#t.y = drag.ty + dy;
        }
        this.#dirty = true;
        return;
      }
      const node = this.#hit(e.clientX, e.clientY);
      if (node !== this.#hover) {
        this.#hover = node;
        canvas.style.cursor = node ? "pointer" : "grab";
        canvas.title = node ? node.data.label : "";
        this.#dirty = true;
      }
    });

    const end = (e: PointerEvent) => {
      // Hết chụm: ngón còn lại không chọn, không kéo gì cho tới khi nhấc hết tay.
      if (this.#touches.delete(e.pointerId) && this.#pinch) {
        if (this.#touches.size < 2) this.#pinch = null;
        return;
      }
      const drag = this.#drag;
      if (!drag || drag.pointerId !== e.pointerId) return;
      this.#drag = null;
      canvas.style.cursor = this.#hover ? "pointer" : "grab";
      if (drag.node) {
        drag.node.fx = null;
        drag.node.fy = null;
        this.#sim?.alphaTarget(0);
      }
      if (!drag.moved && e.type === "pointerup") {
        const id = drag.node?.id ?? null;
        this.#selected = id;
        this.#dirty = true;
        this.#callbacks.onSelect(drag.node?.data ?? null);
        if (e.pointerType !== "mouse") this.#onTap(e, drag.node);
      }
    };
    on("pointerup", end);
    on("pointercancel", end);
    on("pointerleave", () => {
      if (this.#hover && !this.#drag) {
        this.#hover = null;
        this.#dirty = true;
      }
    });
    on("dblclick", (e) => {
      // Cảm ứng: "chạm hai lần" đã xử lý ở #onTap.
      if (this.#lastPointerType !== "mouse") return;
      const node = this.#hit(e.clientX, e.clientY);
      if (node) this.#callbacks.onOpen(node.data);
      else this.zoomBy(1.6);
    });
    on("keydown", (e) => {
      const step = 60;
      const pan = (x: number, y: number) => {
        this.#releaseCamera();
        this.#anim = null;
        this.#t.x += x;
        this.#t.y += y;
      };
      switch (e.key) {
        case "+":
        case "=":
          this.zoomBy(1.25);
          break;
        case "-":
          this.zoomBy(0.8);
          break;
        case "0":
          this.fit(true);
          break;
        case "ArrowLeft":
          pan(step, 0);
          break;
        case "ArrowRight":
          pan(-step, 0);
          break;
        case "ArrowUp":
          pan(0, step);
          break;
        case "ArrowDown":
          pan(0, -step);
          break;
        case "Escape":
          if (!this.#selected) return;
          this.#selected = null;
          this.#callbacks.onSelect(null);
          break;
        default:
          return;
      }
      e.preventDefault();
      this.#dirty = true;
    });
    canvas.style.cursor = "grab";
  }
}

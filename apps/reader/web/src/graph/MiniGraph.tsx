/*
 * Đồ thị nhỏ của một bài (khung xem trước ở tab Thư viện, thanh bên của tab đọc): ảnh SVG tĩnh,
 * bài ở giữa, các khái niệm chính xung quanh.
 * Bố cục tính một lần bằng d3-force trong một khung chuẩn, rồi co giãn theo đúng bề rộng thật của khung,
 * nên chữ luôn cùng một cỡ dù khung rộng hay hẹp. Chữ được đặt lần lượt theo độ quan trọng (khung càng nhỏ càng ít chữ):
 * chữ nào sẽ đè lên chữ khác, sát điểm khác hoặc ra ngoài khung thì thử chỗ khác, không được thì bỏ
 * (rê chuột vào điểm vẫn thấy tên).
 */
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type ConceptKind, PAPER_NODE, type PaperGraph } from "../../../shared/graph.ts";
import { t } from "../../../shared/i18n.ts";
import { kindColor } from "./colors.ts";

interface MiniNode extends SimulationNodeDatum {
  id: string;
  label: string;
  kind?: ConceptKind;
  paper: boolean;
  degree: number;
  r: number;
}

interface MiniLink extends SimulationLinkDatum<MiniNode> {
  inner: boolean;
}

interface Placed {
  id: string;
  label: string;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Khung chuẩn để tính bố cục. */
const BASE_W = 300;
const BASE_H = 232;
/** Số khái niệm tối đa trên đồ thị nhỏ (nhiều hơn thì rối). */
const MAX_CONCEPTS = 14;
const MAX_LABELS = 10;
/** Chữ phải cách các điểm khác ít nhất ngần này px, để khỏi lẫn chữ của điểm nào. */
const CLEARANCE = 5;
/** Chữ căn giữa được dịch vào trong tối đa ngần này px khi chạm mép khung. */
const MAX_SHIFT = 10;
const FONT_SIZE = 11.5;
const FONT = `500 ${FONT_SIZE}px "Be Vietnam Pro", "Segoe UI", system-ui, sans-serif`;
const LABEL_H = 15;

function layout(graph: PaperGraph) {
  const degree = new Map<string, number>();
  for (const r of graph.relations) {
    degree.set(r.source, (degree.get(r.source) ?? 0) + 1);
    degree.set(r.target, (degree.get(r.target) ?? 0) + 1);
  }
  const concepts = [...graph.concepts].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0)).slice(0, MAX_CONCEPTS);
  const kept = new Set(concepts.map((c) => c.id));
  const nodes: MiniNode[] = [
    { id: PAPER_NODE, label: "", paper: true, degree: 0, r: 11, x: BASE_W / 2, y: BASE_H / 2, fx: BASE_W / 2, fy: BASE_H / 2 },
    ...concepts.map((c, i) => {
      const angle = (i / Math.max(1, concepts.length)) * Math.PI * 2;
      return {
        id: c.id,
        label: c.label,
        kind: c.kind,
        paper: false,
        degree: degree.get(c.id) ?? 0,
        r: 6.5,
        x: BASE_W / 2 + Math.cos(angle) * 80,
        y: BASE_H / 2 + Math.sin(angle) * 70,
      };
    }),
  ];
  const links: MiniLink[] = [];
  const seen = new Set<string>();
  const linked = new Set<string>();
  for (const r of graph.relations) {
    const a = r.source === PAPER_NODE || kept.has(r.source) ? r.source : null;
    const b = r.target === PAPER_NODE || kept.has(r.target) ? r.target : null;
    if (!a || !b || a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ source: a, target: b, inner: a !== PAPER_NODE && b !== PAPER_NODE });
    linked.add(a);
    linked.add(b);
  }
  // Khái niệm chưa nối với gì: nối ngầm với bài để không trôi lạc.
  for (const c of concepts) {
    if (!linked.has(c.id)) links.push({ source: PAPER_NODE, target: c.id, inner: false });
  }
  forceSimulation(nodes)
    .force("link", forceLink<MiniNode, MiniLink>(links).id((d) => d.id).distance((l) => (l.inner ? 46 : 78)).strength(0.6))
    .force("charge", forceManyBody().strength(-170))
    .force("collide", forceCollide<MiniNode>((d) => d.r + 16))
    .force("x", forceX(BASE_W / 2).strength(0.05))
    .force("y", forceY(BASE_H / 2).strength(0.07))
    .stop()
    .tick(260);
  return { nodes, links: links as (MiniLink & { source: MiniNode; target: MiniNode })[], total: graph.concepts.length };
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string): number {
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * FONT_SIZE * 0.56;
  measureCtx.font = FONT;
  return measureCtx.measureText(text).width;
}

function shortLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function hitsCircle(rect: Rect, cx: number, cy: number, r: number): boolean {
  const nx = Math.max(rect.x0, Math.min(cx, rect.x1));
  const ny = Math.max(rect.y0, Math.min(cy, rect.y1));
  return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r;
}

/** Co giãn bố cục vào khung thật rồi đặt chữ. Trả về tọa độ điểm (theo thứ tự `nodes`) và các chữ đặt được. */
function place(data: ReturnType<typeof layout>, w: number, h: number) {
  const { nodes } = data;
  const padX = 18;
  const padTop = 24;
  const padBottom = 22;
  const xs = nodes.map((n) => n.x ?? 0);
  const ys = nodes.map((n) => n.y ?? 0);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = Math.min((w - padX * 2) / Math.max(1, maxX - minX), (h - padTop - padBottom) / Math.max(1, maxY - minY), 1.6);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const midY = padTop + (h - padTop - padBottom) / 2;
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of nodes) pos.set(n.id, { x: w / 2 + ((n.x ?? 0) - cx) * scale, y: midY + ((n.y ?? 0) - cy) * scale });

  const taken: Rect[] = [];
  const placed: Placed[] = [];
  const maxLabels = Math.max(5, Math.min(MAX_LABELS, Math.round((w * h) / 8000)));
  const order = nodes.filter((n) => !n.paper).sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
  for (const n of order) {
    if (placed.length >= maxLabels) break;
    const p = pos.get(n.id)!;
    const label = shortLabel(n.label, 24);
    const tw = textWidth(label);
    const gap = n.r + 4;
    const candidates: { rect: Rect; x: number; y: number; anchor: Placed["anchor"] }[] = [];
    // Phía trên, phía dưới (căn giữa, dịch vào trong một chút nếu chạm mép), bên phải, bên trái.
    for (const dir of ["above", "below"] as const) {
      const centered = p.x - tw / 2;
      const left = Math.max(3, Math.min(w - 3 - tw, centered));
      if (Math.abs(left - centered) > MAX_SHIFT) continue;
      const top = dir === "above" ? p.y - gap - LABEL_H + 2 : p.y + gap - 1;
      candidates.push({ rect: { x0: left, y0: top, x1: left + tw, y1: top + LABEL_H }, x: left + tw / 2, y: top + 11.5, anchor: "middle" });
    }
    candidates.push({ rect: { x0: p.x + gap, y0: p.y - LABEL_H / 2, x1: p.x + gap + tw, y1: p.y + LABEL_H / 2 }, x: p.x + gap, y: p.y + 4, anchor: "start" });
    candidates.push({ rect: { x0: p.x - gap - tw, y0: p.y - LABEL_H / 2, x1: p.x - gap, y1: p.y + LABEL_H / 2 }, x: p.x - gap, y: p.y + 4, anchor: "end" });
    const ok = candidates.find(
      (c) =>
        c.rect.x0 >= 2 &&
        c.rect.x1 <= w - 2 &&
        c.rect.y0 >= 1 &&
        c.rect.y1 <= h - 1 &&
        !taken.some((t) => overlaps(c.rect, t)) &&
        !nodes.some((m) => m.id !== n.id && hitsCircle(c.rect, pos.get(m.id)!.x, pos.get(m.id)!.y, m.r + CLEARANCE)),
    );
    if (ok) {
      taken.push({ x0: ok.rect.x0 - 3, y0: ok.rect.y0 - 1, x1: ok.rect.x1 + 3, y1: ok.rect.y1 + 1 });
      placed.push({ id: n.id, label, x: ok.x, y: ok.y, anchor: ok.anchor });
    }
  }
  return { pos, placed };
}

export function MiniGraph({ graph, title }: { graph: PaperGraph; title: string }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => setWidth(Math.round(el.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const data = useMemo(() => layout(graph), [graph]);
  const w = Math.max(200, width);
  const h = Math.round(Math.min(300, Math.max(190, w * 0.68)));
  const view = useMemo(() => (width ? place(data, w, h) : null), [data, w, h, width]);
  const label = t("Đồ thị nhỏ của bài “{title}”: {n} khái niệm", { title, n: data.total });
  return (
    <span class="mini-box" ref={boxRef} style={{ height: width ? undefined : "190px" }}>
      {view && (
        <svg class="mini" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
          {data.links.map((l) => {
            const a = view.pos.get(l.source.id)!;
            const b = view.pos.get(l.target.id)!;
            return <line key={`${l.source.id}|${l.target.id}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} class={l.inner ? "mini-edge is-inner" : "mini-edge"} stroke-width="1.4" stroke-linecap="round" />;
          })}
          {data.nodes.map((n) => {
            const p = view.pos.get(n.id)!;
            return n.paper ? (
              <circle key={n.id} cx={p.x} cy={p.y} r={n.r} class="mini-paper">
                <title>{title}</title>
              </circle>
            ) : (
              <circle key={n.id} cx={p.x} cy={p.y} r={n.r} fill={kindColor(n.kind)} class="mini-concept" stroke-width="1.5">
                <title>{n.label}</title>
              </circle>
            );
          })}
          {view.placed.map((t) => (
            <text key={t.id} x={t.x} y={t.y} text-anchor={t.anchor} class="mini-label">
              {t.label}
            </text>
          ))}
        </svg>
      )}
    </span>
  );
}

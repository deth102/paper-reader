/*
 * Màu của đồ thị (hướng thiết kế "Bút dạ quang"): điểm bài màu mực đậm, khái niệm tô màu theo loại,
 * mọi điểm có viền mực để màu sáng vẫn nổi trên nền. Màu mực, đường nối, nền và màu chọn theo theme: đọc từ
 * biến CSS (--graph-*, xem styles.css); màu loại khái niệm giữ nguyên ở mọi theme.
 */
import type { ConceptKind } from "../../../shared/graph.ts";

export interface GraphPalette {
  /** Điểm bài, viền điểm khái niệm, đường nối đang chọn. */
  ink: string;
  edge: string;
  /** Đường nối trong cùng một bài. */
  edgeInner: string;
  /** Nền (lõi rỗng của điểm bài chưa có đồ thị, viền chữ). */
  bg: string;
  /** Quầng của điểm đang chọn (màu nhấn). */
  sel: string;
  text: string;
  text2: string;
}

let palette: GraphPalette | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("pr-themechange", () => {
    palette = null;
  });
}

/** Bảng màu của theme đang hiện (đọc một lần, đổi theme thì đọc lại). */
export function graphPalette(): GraphPalette {
  if (palette) return palette;
  const style = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  palette = {
    ink: get("--graph-ink", "#1d1d1b"),
    edge: get("--graph-edge", "#c9c6bd"),
    edgeInner: get("--graph-edge-2", "#8f8b80"),
    bg: get("--graph-bg", "#fcfbf8"),
    sel: get("--graph-sel", "#ffd23f"),
    text: get("--text", "#1d1d1b"),
    text2: get("--text-2", "#5c5a53"),
  };
  return palette;
}

export const KIND_COLORS: Record<ConceptKind, string> = {
  domain: "#ffd23f",
  problem: "#ff5d8f",
  method: "#5cc46a",
  model: "#1fb3cc",
  task: "#ff8a3d",
  metric: "#8a78f5",
  tool: "#a3a8ad",
  dataset: "#b98a5e",
  result: "#3d6fd9",
  concept: "#e7e5de",
};

/** Thứ tự loại trong chú giải. */
export const KIND_ORDER: ConceptKind[] = ["problem", "method", "model", "dataset", "metric", "result", "task", "domain", "tool", "concept"];

export function kindColor(kind: ConceptKind | undefined): string {
  return kind ? KIND_COLORS[kind] : KIND_COLORS.concept;
}

/*
 * Màu của đồ thị (hướng thiết kế "Bút dạ quang"): điểm bài màu mực đậm, khái niệm tô màu theo loại,
 * mọi điểm có viền mực để màu sáng vẫn nổi trên nền trắng.
 */
import type { ConceptKind } from "../../../shared/graph.ts";

export const INK = "#1d1d1b";
export const EDGE = "#c9c6bd";
export const EDGE_INNER = "#8f8b80";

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

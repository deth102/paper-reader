/*
 * Chuyển đồ thị thư viện (của một thư mục, hoặc của một bài) thành điểm và đường nối để vẽ
 * trong màn hình Đồ thị. Hàm thuần: máy chủ dùng cho /api/graph/view, test gọi trực tiếp.
 *
 * - Điểm: các bài và các khái niệm. Khái niệm trùng tên ở nhiều bài là một điểm (đã gộp sẵn trong LibraryGraph).
 * - Đường nối: quan hệ AI trích được ("đề xuất", "dùng"...) và đường nối ngầm "nhắc tới" từ bài tới
 *   mỗi khái niệm của bài (để bài luôn nối với khái niệm của nó, kể cả khi không có quan hệ trực tiếp).
 * - Thư mục lớn: chỉ giữ các khái niệm có ở từ 2 bài trở lên (để đồ thị còn đọc được).
 */
import { CONCEPT_KIND_LABELS, type ConceptKind, conceptPaperIds, type LibraryConcept, type LibraryGraph, type NodeRef, RELATION_LABELS, type RelationKind } from "./graph.ts";
import { msg, t } from "./i18n.ts";

export interface ViewNode {
  /** "p:<mã bài>" hoặc "c:<khóa khái niệm>". */
  id: string;
  type: "paper" | "concept";
  label: string;
  /** Loại khái niệm. */
  kind?: ConceptKind;
  /** Bài: mã bài, thư mục, năm, đã có đồ thị chưa. */
  paperId?: string;
  folder?: string;
  year?: string;
  authors?: string;
  hasGraph?: boolean;
  oneLiner?: string;
  /** Khái niệm: số bài có khái niệm này, định nghĩa, tên khác. */
  papers?: number;
  definition?: string;
  aliases?: string[];
  /** Số điểm nối trực tiếp. */
  degree: number;
  /** Cụm (đánh số từ 0, cụm lớn trước). */
  community: number;
}

export type ViewRelation = RelationKind | "mentions";

export interface ViewEdge {
  source: string;
  target: string;
  relation: ViewRelation;
  /** Số bài có quan hệ này. */
  weight: number;
  /** Mọi bài đều ghi quan hệ này là suy ra (không viết rõ trong bài). */
  inferred?: boolean;
}

export interface GraphViewCommunity {
  id: number;
  label: string;
  size: number;
}

export interface GraphView {
  nodes: ViewNode[];
  edges: ViewEdge[];
  communities: GraphViewCommunity[];
  papers: number;
  papersWithGraph: number;
  /** Tổng số khái niệm (kể cả khái niệm bị ẩn). */
  concepts: number;
  /** Chỉ giữ khái niệm có ở từ 2 bài trở lên. */
  sharedOnly: boolean;
  /** Số khái niệm bị ẩn. */
  hiddenConcepts: number;
}

export interface GraphViewOptions {
  /** true: chỉ khái niệm dùng chung; false: tất cả; "auto" (mặc định): tự bật khi đồ thị quá lớn. */
  sharedOnly?: boolean | "auto";
  /** Số điểm tối đa trước khi tự ẩn bớt khái niệm. */
  maxNodes?: number;
  /** Cụm của từng điểm (theo id điểm). */
  community?: (nodeId: string) => number | undefined;
  communities?: readonly GraphViewCommunity[];
  /** Thông tin thêm của bài (một câu tóm tắt). */
  oneLiner?: (paperId: string) => string | undefined;
}

export const VIEW_MAX_NODES = 600;

export const VIEW_RELATION_LABELS: Record<ViewRelation, string> = { ...RELATION_LABELS, mentions: msg("nhắc tới") };

export function viewNodeId(ref: NodeRef): string {
  return ref.type === "paper" ? `p:${ref.id}` : `c:${ref.key}`;
}

export function buildGraphView(lib: LibraryGraph, options: GraphViewOptions = {}): GraphView {
  const maxNodes = options.maxNodes ?? VIEW_MAX_NODES;
  const paperCount = new Map<string, number>(lib.concepts.map((c) => [c.key, conceptPaperIds(c).length]));
  const withGraph = lib.papers.filter((p) => p.graph).length;

  let sharedOnly = options.sharedOnly === true;
  if ((options.sharedOnly ?? "auto") === "auto" && withGraph > 1 && lib.papers.length + lib.concepts.length > maxNodes) sharedOnly = true;
  let kept: LibraryConcept[] = sharedOnly ? lib.concepts.filter((c) => (paperCount.get(c.key) ?? 0) >= 2) : [...lib.concepts];
  const room = Math.max(0, maxNodes - lib.papers.length);
  if (sharedOnly && kept.length > room) {
    kept = [...kept].sort((a, b) => (paperCount.get(b.key) ?? 0) - (paperCount.get(a.key) ?? 0) || a.label.localeCompare(b.label, "vi")).slice(0, room);
  }
  const keptKeys = new Set(kept.map((c) => c.key));

  const nodes: ViewNode[] = [];
  const index = new Map<string, ViewNode>();
  const community = (id: string) => options.community?.(id) ?? 0;
  for (const p of lib.papers) {
    const id = `p:${p.id}`;
    const oneLiner = options.oneLiner?.(p.id) ?? p.graph?.oneLiner;
    const node: ViewNode = {
      id,
      type: "paper",
      label: p.title,
      paperId: p.id,
      folder: p.folder ?? "",
      ...(p.year ? { year: p.year } : {}),
      ...(p.authors ? { authors: p.authors } : {}),
      hasGraph: Boolean(p.graph),
      ...(oneLiner ? { oneLiner } : {}),
      degree: 0,
      community: community(id),
    };
    nodes.push(node);
    index.set(id, node);
  }
  for (const c of kept) {
    const id = `c:${c.key}`;
    const node: ViewNode = {
      id,
      type: "concept",
      label: c.label,
      kind: c.kind,
      papers: paperCount.get(c.key) ?? 0,
      ...(c.definition ? { definition: c.definition } : {}),
      ...(c.aliases.length ? { aliases: c.aliases.slice(0, 6) } : {}),
      degree: 0,
      community: community(id),
    };
    nodes.push(node);
    index.set(id, node);
  }

  // Quan hệ AI trích được (gộp trùng giữa các bài).
  const edges = new Map<string, ViewEdge & { extracted: boolean }>();
  const linked = new Set<string>();
  const pair = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  for (const e of lib.edges) {
    const source = viewNodeId(e.source);
    const target = viewNodeId(e.target);
    if (!index.has(source) || !index.has(target) || source === target) continue;
    const key = `${source}\u0000${e.relation}\u0000${target}`;
    const existing = edges.get(key);
    if (existing) {
      existing.weight++;
      existing.extracted ||= e.confidence === "EXTRACTED";
    } else {
      edges.set(key, { source, target, relation: e.relation, weight: 1, extracted: e.confidence === "EXTRACTED" });
    }
    linked.add(pair(source, target));
  }
  // Đường nối ngầm: bài "nhắc tới" khái niệm của nó (khi chưa có quan hệ trực tiếp giữa hai điểm).
  for (const c of kept) {
    const target = `c:${c.key}`;
    for (const paperId of conceptPaperIds(c)) {
      const source = `p:${paperId}`;
      if (!index.has(source) || linked.has(pair(source, target))) continue;
      edges.set(`${source}\u0000mentions\u0000${target}`, { source, target, relation: "mentions", weight: 1, extracted: true });
      linked.add(pair(source, target));
    }
  }

  const neighbors = new Map<string, Set<string>>();
  for (const e of edges.values()) {
    if (!neighbors.has(e.source)) neighbors.set(e.source, new Set());
    if (!neighbors.has(e.target)) neighbors.set(e.target, new Set());
    neighbors.get(e.source)!.add(e.target);
    neighbors.get(e.target)!.add(e.source);
  }
  for (const node of nodes) node.degree = neighbors.get(node.id)?.size ?? 0;

  const sizes = new Map<number, number>();
  for (const node of nodes) sizes.set(node.community, (sizes.get(node.community) ?? 0) + 1);
  const known = new Map((options.communities ?? []).map((c) => [c.id, c.label]));
  const communities = [...sizes.entries()]
    .map(([id, size]) => ({ id, label: known.get(id) ?? t("Cụm {id}", { id: id + 1 }), size }))
    .sort((a, b) => b.size - a.size || a.id - b.id);

  return {
    nodes,
    edges: [...edges.values()].map(({ extracted, ...e }) => (extracted ? e : { ...e, inferred: true })),
    communities,
    papers: lib.papers.length,
    papersWithGraph: withGraph,
    concepts: lib.concepts.length,
    sharedOnly,
    hiddenConcepts: lib.concepts.length - kept.length,
  };
}

/** Nhãn loại khái niệm (để hiển thị chú giải). */
export function conceptKindLabel(kind: ConceptKind | undefined): string {
  return kind ? CONCEPT_KIND_LABELS[kind] : "";
}

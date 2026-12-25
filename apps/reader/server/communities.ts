/*
 * Chia đồ thị thư viện thành các cụm (thuật toán Louvain, như Graphify) để viết GRAPH_REPORT.md.
 * Dùng bộ sinh số ngẫu nhiên có hạt giống nên mỗi lần đồng bộ cho cùng một kết quả.
 */
import Graph from "graphology";
import louvain from "graphology-communities-louvain";
import { conceptPaperIds, type LibraryConcept, type LibraryGraph, type NodeRef } from "../shared/graph.ts";
import { t } from "../shared/i18n.ts";

export interface Community {
  id: number;
  /** Tên cụm: các khái niệm nối nhiều nhất trong cụm. */
  label: string;
  paperIds: string[];
  conceptKeys: string[];
}

export interface CommunityResult {
  communities: Community[];
  /** Cụm của từng nút: "p:<id bài>" hoặc "c:<khóa khái niệm>". */
  nodeCommunity: Map<string, number>;
  /** Số cạnh nối vào từng nút (đã gộp trùng). */
  degree: Map<string, number>;
}

/** Mulberry32: số ngẫu nhiên có hạt giống. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function nodeKey(ref: NodeRef): string {
  return ref.type === "paper" ? `p:${ref.id}` : `c:${ref.key}`;
}

export function detectCommunities(lib: LibraryGraph): CommunityResult {
  const graph = new Graph({ type: "undirected", multi: false, allowSelfLoops: false });
  const papers = lib.papers.filter((p) => p.graph).map((p) => p.id).sort();
  const concepts = [...lib.concepts].sort((a, b) => a.key.localeCompare(b.key));
  for (const id of papers) graph.addNode(`p:${id}`);
  for (const c of concepts) graph.addNode(`c:${c.key}`);
  const link = (a: string, b: string, w: number) => {
    if (a === b || !graph.hasNode(a) || !graph.hasNode(b)) return;
    if (graph.hasEdge(a, b)) graph.updateEdgeAttribute(a, b, "weight", (x: number | undefined) => (x ?? 0) + w);
    else graph.addEdge(a, b, { weight: w });
  };
  // Mỗi khái niệm nối với các bài có nó; các quan hệ AI trích được nối thêm.
  for (const c of concepts) for (const id of conceptPaperIds(c)) link(`p:${id}`, `c:${c.key}`, 1);
  for (const e of lib.edges) link(nodeKey(e.source), nodeKey(e.target), e.confidence === "EXTRACTED" ? 1 : 0.5);

  const degree = new Map<string, number>();
  graph.forEachNode((n) => degree.set(n, graph.degree(n)));

  let mapping: Record<string, number> = {};
  if (graph.size > 0) {
    mapping = louvain(graph, { getEdgeWeight: "weight", rng: seededRandom(20260101), resolution: 1 });
  }
  // Nút không có cạnh nào: mỗi nút một cụm riêng.
  let next = Math.max(-1, ...Object.values(mapping)) + 1;
  graph.forEachNode((n) => {
    if (mapping[n] === undefined) mapping[n] = next++;
  });

  const conceptByKey = new Map<string, LibraryConcept>(concepts.map((c) => [c.key, c]));
  const groups = new Map<number, { paperIds: string[]; conceptKeys: string[] }>();
  for (const [node, community] of Object.entries(mapping)) {
    const group = groups.get(community) ?? { paperIds: [], conceptKeys: [] };
    if (node.startsWith("p:")) group.paperIds.push(node.slice(2));
    else group.conceptKeys.push(node.slice(2));
    groups.set(community, group);
  }

  // Đánh số lại: cụm lớn trước, để thứ tự ổn định và dễ đọc.
  const ordered = [...groups.values()]
    .filter((g) => g.paperIds.length + g.conceptKeys.length > 0)
    .map((g) => {
      g.conceptKeys.sort((a, b) => (degree.get(`c:${b}`) ?? 0) - (degree.get(`c:${a}`) ?? 0) || a.localeCompare(b));
      g.paperIds.sort();
      return g;
    })
    .sort((a, b) => b.paperIds.length + b.conceptKeys.length - (a.paperIds.length + a.conceptKeys.length) || (a.conceptKeys[0] ?? a.paperIds[0] ?? "").localeCompare(b.conceptKeys[0] ?? b.paperIds[0] ?? ""));
  const nodeCommunity = new Map<string, number>();
  const communities: Community[] = ordered.map((g, index) => {
    for (const id of g.paperIds) nodeCommunity.set(`p:${id}`, index);
    for (const key of g.conceptKeys) nodeCommunity.set(`c:${key}`, index);
    const names = g.conceptKeys.slice(0, 2).map((k) => conceptByKey.get(k)?.label ?? k);
    const paperTitle = lib.papers.find((p) => p.id === g.paperIds[0])?.title;
    return { id: index, label: names.join(" · ") || paperTitle || t("Cụm {index}", { index: index + 1 }), paperIds: g.paperIds, conceptKeys: g.conceptKeys };
  });
  return { communities, nodeCommunity, degree };
}

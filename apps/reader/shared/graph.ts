/*
 * Đồ thị kiến thức của các bài báo (kiểu Graphify).
 * Mỗi bài là một cây nhỏ: các khái niệm (vấn đề, phương pháp, dataset, kết quả…) nối với nhau bằng quan hệ.
 * Các bài dùng chung khái niệm hoặc cùng chủ đề nối lại thành đồ thị của cả thư viện.
 * Chỉ chứa type và hàm thuần: dùng chung cho máy chủ, giao diện và test.
 */
import { msg, t } from "./i18n.ts";
import type { Provider } from "./types.ts";

export const CONCEPT_KINDS = ["problem", "method", "model", "dataset", "metric", "result", "task", "domain", "tool", "concept"] as const;
export type ConceptKind = (typeof CONCEPT_KINDS)[number];

export const CONCEPT_KIND_LABELS: Record<ConceptKind, string> = {
  problem: msg("Vấn đề"),
  method: msg("Phương pháp"),
  model: msg("Mô hình"),
  dataset: msg("Dữ liệu"),
  metric: msg("Thước đo"),
  result: msg("Kết quả"),
  task: msg("Bài toán"),
  domain: msg("Lĩnh vực"),
  tool: msg("Công cụ"),
  concept: msg("Khái niệm"),
};

export const RELATIONS = [
  "addresses",
  "proposes",
  "uses",
  "extends",
  "improves_on",
  "compared_with",
  "evaluated_on",
  "measured_by",
  "achieves",
  "part_of",
  "applied_to",
  "related_to",
] as const;
export type RelationKind = (typeof RELATIONS)[number];

export const RELATION_LABELS: Record<RelationKind, string> = {
  addresses: msg("giải quyết"),
  proposes: msg("đề xuất"),
  uses: msg("dùng"),
  extends: msg("mở rộng"),
  improves_on: msg("cải tiến so với"),
  compared_with: msg("so sánh với"),
  evaluated_on: msg("đánh giá trên"),
  measured_by: msg("đo bằng"),
  achieves: msg("đạt"),
  part_of: msg("là thành phần của"),
  applied_to: msg("áp dụng cho"),
  related_to: msg("liên quan tới"),
};

/** EXTRACTED: bài viết rõ; INFERRED: suy ra từ nội dung bài (giống cách Graphify ghi độ tin cậy). */
export type Confidence = "EXTRACTED" | "INFERRED";

/** Đầu mút đặc biệt của quan hệ: chính bài báo (ví dụ "bài báo — đề xuất → phương pháp X"). */
export const PAPER_NODE = "paper";

export interface GraphConcept {
  id: string;
  label: string;
  kind: ConceptKind;
  aliases: string[];
  /** Định nghĩa ngắn theo cách hiểu trong bài này (tiếng Việt, giữ thuật ngữ tiếng Anh). */
  definition: string;
  pages: number[];
}

export interface GraphRelation {
  /** id khái niệm, hoặc PAPER_NODE. */
  source: string;
  target: string;
  relation: RelationKind;
  note?: string;
  pages: number[];
  confidence: Confidence;
}

/** notes: dựng từ tóm tắt + hỏi đáp + đoạn đánh dấu đã lưu; pdf: Claude đọc cả bài. */
export type GraphSource = "notes" | "pdf";

export interface PaperGraph {
  version: 1;
  paperId: string;
  builtAt: string;
  source: GraphSource;
  model?: string;
  /** Chủ đề AI đề xuất. */
  topics: string[];
  /** Chủ đề bạn đã sửa; có thì dùng thay cho chủ đề AI đề xuất. */
  userTopics?: string[];
  oneLiner: string;
  concepts: GraphConcept[];
  relations: GraphRelation[];
  /** Tên bài, tác giả, năm Claude đọc được từ trang đầu (để đặt tên bài thay cho tên file). */
  metadata?: PaperMetadata;
}

export interface PaperMetadata {
  title?: string;
  /** Tác giả, nối bằng " · ". */
  authors?: string;
  year?: string;
}

export const GRAPH_LIMITS = {
  topics: 3,
  concepts: 40,
  relations: 80,
  label: 80,
  aliases: 6,
  definition: 400,
  note: 160,
  oneLiner: 400,
  topicLabel: 60,
  pages: 12,
} as const;

export function effectiveTopics(graph: Pick<PaperGraph, "topics" | "userTopics">): string[] {
  return graph.userTopics ?? graph.topics;
}

// ---------- Chuẩn hóa tên ----------

function singular(word: string): string {
  if (word.length <= 3 || /\d/.test(word) || /^(series|species|bias|gas|lens|news|physics|mathematics|analysis|basis)$/.test(word)) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is|ous)$/.test(word)) return word;
  if (/(xes|ches|shes|sses|zes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

/**
 * Khóa so khớp tên khái niệm/chủ đề: bỏ dấu, chữ thường, bỏ ký tự đặc biệt, số ít hóa từ cuối.
 * "Digital Twins" và "digital twin" cho cùng một khóa, nên khái niệm của hai bài nối được với nhau.
 */
export function normalizeKey(text: string): string {
  const base = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return "";
  const words = base.split(" ");
  words[words.length - 1] = singular(words[words.length - 1]!);
  return words.join(" ");
}

/**
 * Các từ của một đoạn chữ để so khớp khi tìm kiếm: bỏ dấu, chữ thường, số ít hóa từng từ.
 * "các Digital Twins" → ["cac", "digital", "twin"].
 */
export function matchWords(text: string): string[] {
  const base = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return base ? base.split(" ").map(singular) : [];
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function cleanPages(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const pages = new Set<number>();
  for (const v of value) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 100_000) pages.add(n);
  }
  return [...pages].sort((a, b) => a - b).slice(0, GRAPH_LIMITS.pages);
}

function slug(text: string): string {
  return normalizeKey(text).replace(/ /g, "-").slice(0, 40).replace(/-+$/, "");
}

/** Danh sách tên không trùng (theo khóa chuẩn hóa), giữ thứ tự. */
export function uniqueLabels(values: readonly string[], max: number, maxLength: number = GRAPH_LIMITS.topicLabel): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const label = cleanText(value, maxLength);
    const key = normalizeKey(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= max) break;
  }
  return out;
}

// ---------- Kết quả AI trả về ----------

/** JSON Schema cho `claude --json-schema`: đơn giản để hợp với structured output của API. */
export const GRAPH_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    topics: { type: "array", items: { type: "string" } },
    one_liner: { type: "string" },
    concepts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          kind: { type: "string", enum: [...CONCEPT_KINDS] },
          aliases: { type: "array", items: { type: "string" } },
          definition: { type: "string" },
          pages: { type: "array", items: { type: "integer" } },
        },
        required: ["id", "label", "kind", "aliases", "definition", "pages"],
      },
    },
    relations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          source: { type: "string" },
          target: { type: "string" },
          relation: { type: "string", enum: [...RELATIONS] },
          note: { type: "string" },
          pages: { type: "array", items: { type: "integer" } },
          confidence: { type: "string", enum: ["EXTRACTED", "INFERRED"] },
        },
        required: ["source", "target", "relation", "note", "pages", "confidence"],
      },
    },
    metadata: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string" },
        authors: { type: "array", items: { type: "string" } },
        year: { type: "string" },
      },
      required: ["title", "authors", "year"],
    },
  },
  required: ["topics", "one_liner", "concepts", "relations", "metadata"],
} as const;

/** Tên bài, tác giả, năm trong kết quả AI trả về (bỏ qua nếu sai định dạng). */
export function sanitizeMetadata(raw: unknown): PaperMetadata | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const title = cleanText(m.title, 300);
  const list = Array.isArray(m.authors) ? (m.authors as unknown[]) : typeof m.authors === "string" ? (m.authors as string).split(/\s*[;·]\s*/) : [];
  const names = list.map((a) => cleanText(a, 80)).filter(Boolean);
  const authors = (names.length > 6 ? [...names.slice(0, 6), "et al."] : names).join(" · ");
  const year = cleanText(m.year, 8);
  const out: PaperMetadata = {
    ...(title.length >= 4 ? { title } : {}),
    ...(authors ? { authors } : {}),
    ...(/^(1[5-9]|2\d)\d\d$/.test(year) ? { year } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** Tách đối tượng JSON từ câu trả lời dạng chữ (khi không có structured output). */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1], text];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      // Thử ứng viên tiếp theo.
    }
  }
  return null;
}

export interface GraphMeta {
  paperId: string;
  source: GraphSource;
  model?: string;
  builtAt?: string;
}

/**
 * Kiểm tra và làm sạch đồ thị AI trả về: giới hạn số lượng và độ dài, id hợp lệ, không trùng,
 * quan hệ phải nối hai đầu có thật. Ném lỗi (tiếng Việt) nếu không dùng được.
 */
export function sanitizePaperGraph(raw: unknown, meta: GraphMeta): PaperGraph {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(t("Claude không trả về đồ thị đúng định dạng."));
  const obj = raw as Record<string, unknown>;
  const topics = uniqueLabels(Array.isArray(obj.topics) ? (obj.topics as unknown[]).filter((t): t is string => typeof t === "string") : [], GRAPH_LIMITS.topics);

  const concepts: GraphConcept[] = [];
  const byKey = new Map<string, GraphConcept>();
  const byRef = new Map<string, string>();
  const ids = new Set<string>([PAPER_NODE]);
  for (const item of Array.isArray(obj.concepts) ? (obj.concepts as unknown[]) : []) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const label = cleanText(c.label, GRAPH_LIMITS.label);
    const key = normalizeKey(label);
    if (!key) continue;
    const rawId = cleanText(c.id, 80);
    const existing = byKey.get(key);
    if (existing) {
      // Cùng một khái niệm bị liệt kê hai lần: gộp lại.
      if (rawId) byRef.set(rawId, existing.id);
      existing.pages = cleanPages([...existing.pages, ...cleanPages(c.pages)]);
      continue;
    }
    if (concepts.length >= GRAPH_LIMITS.concepts) continue;
    // "paper" là id dành riêng cho chính bài báo: khái niệm nào lỡ dùng thì lấy id theo tên.
    const fromRaw = slug(rawId);
    let id = (fromRaw !== PAPER_NODE ? fromRaw : "") || slug(label) || `c${concepts.length + 1}`;
    if (ids.has(id)) {
      let n = 2;
      while (ids.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    ids.add(id);
    const kind = (CONCEPT_KINDS as readonly string[]).includes(c.kind as string) ? (c.kind as ConceptKind) : "concept";
    const aliases = uniqueLabels(
      (Array.isArray(c.aliases) ? (c.aliases as unknown[]) : []).filter((a): a is string => typeof a === "string" && normalizeKey(a) !== key),
      GRAPH_LIMITS.aliases,
      GRAPH_LIMITS.label,
    );
    const concept: GraphConcept = { id, label, kind, aliases, definition: cleanText(c.definition, GRAPH_LIMITS.definition), pages: cleanPages(c.pages) };
    concepts.push(concept);
    byKey.set(key, concept);
    if (rawId) byRef.set(rawId, id);
    byRef.set(id, id);
  }
  if (concepts.length === 0) throw new Error(t("Claude không trích được khái niệm nào từ bài này."));

  const resolve = (value: unknown): string | null => {
    const text = cleanText(value, 80);
    if (!text) return null;
    const key = normalizeKey(text);
    if (key === PAPER_NODE || key === "bai bao" || key === "this paper" || key === "the paper") return PAPER_NODE;
    return byRef.get(text) ?? byKey.get(key)?.id ?? null;
  };

  const relations: GraphRelation[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(obj.relations) ? (obj.relations as unknown[]) : []) {
    if (relations.length >= GRAPH_LIMITS.relations) break;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const source = resolve(r.source);
    const target = resolve(r.target);
    if (!source || !target || source === target) continue;
    const relation = (RELATIONS as readonly string[]).includes(r.relation as string) ? (r.relation as RelationKind) : "related_to";
    const dedupe = `${source}|${relation}|${target}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const note = cleanText(r.note, GRAPH_LIMITS.note);
    relations.push({
      source,
      target,
      relation,
      ...(note ? { note } : {}),
      pages: cleanPages(r.pages),
      confidence: r.confidence === "INFERRED" ? "INFERRED" : "EXTRACTED",
    });
  }

  const metadata = sanitizeMetadata(obj.metadata);
  return {
    version: 1,
    paperId: meta.paperId,
    builtAt: meta.builtAt ?? new Date().toISOString(),
    source: meta.source,
    ...(meta.model ? { model: meta.model } : {}),
    topics,
    oneLiner: cleanText(obj.one_liner ?? obj.oneLiner, GRAPH_LIMITS.oneLiner),
    concepts,
    relations,
    ...(metadata ? { metadata } : {}),
  };
}

// ---------- Đồ thị của cả thư viện ----------

export interface LibraryPaperInput {
  id: string;
  title: string;
  authors?: string;
  year?: string;
  /** Thư mục chứa bài ("" = thư mục gốc của thư viện). */
  folder?: string;
  graph: PaperGraph | null;
}

export interface ConceptOccurrence {
  paperId: string;
  conceptId: string;
  label: string;
  definition: string;
  pages: number[];
}

export interface LibraryConcept {
  key: string;
  label: string;
  kind: ConceptKind;
  aliases: string[];
  definition: string;
  occurrences: ConceptOccurrence[];
}

export interface LibraryTopic {
  key: string;
  label: string;
  paperIds: string[];
}

export type NodeRef = { type: "paper"; id: string } | { type: "concept"; key: string };

export interface LibraryEdge {
  paperId: string;
  source: NodeRef;
  target: NodeRef;
  relation: RelationKind;
  note?: string;
  pages: number[];
  confidence: Confidence;
}

export interface LibraryGraph {
  papers: LibraryPaperInput[];
  concepts: LibraryConcept[];
  topics: LibraryTopic[];
  edges: LibraryEdge[];
  /** Khóa khái niệm trong thư viện của một khái niệm trong bài. */
  conceptKey(paperId: string, conceptId: string): string | undefined;
}

/** Tên quá chung chung: không dùng để gộp khái niệm qua alias. */
const GENERIC_KEYS = new Set(
  ["model", "method", "approach", "framework", "system", "network", "data", "dataset", "algorithm", "technique", "paper", "result", "task", "problem", "performance", "accuracy", "baseline", "proposed method", "our method"].map(normalizeKey),
);

/** Tên khái niệm quá chung chung (model, method, dataset…): không dùng để gộp hay để so khớp câu hỏi. */
export function isGenericKey(key: string): boolean {
  return GENERIC_KEYS.has(key);
}

function mostCommon<T>(values: readonly T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestCount = 0;
  for (const v of values) {
    const count = (counts.get(v) ?? 0) + 1;
    counts.set(v, count);
    if (count > bestCount) {
      best = v;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Gộp đồ thị các bài thành đồ thị thư viện:
 * khái niệm trùng khóa chuẩn hóa là một; tên viết tắt (alias) trùng tên khái niệm của bài khác cũng được gộp;
 * chủ đề trùng khóa là một chủ đề (cây lớn).
 */
export function buildLibraryGraph(papers: readonly LibraryPaperInput[]): LibraryGraph {
  const withGraph = papers.filter((p) => p.graph);

  // Gộp theo alias bằng union-find trên các khóa tên khái niệm.
  const parent = new Map<string, string>();
  const weight = new Map<string, number>();
  const find = (k: string): string => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = k;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const add = (k: string) => {
    if (!parent.has(k)) parent.set(k, k);
    weight.set(k, (weight.get(k) ?? 0) + 1);
  };
  for (const p of withGraph) for (const c of p.graph!.concepts) add(normalizeKey(c.label));
  const labelKeys = new Set(parent.keys());
  for (const p of withGraph) {
    for (const c of p.graph!.concepts) {
      const key = normalizeKey(c.label);
      for (const alias of c.aliases) {
        const aliasKey = normalizeKey(alias);
        if (!aliasKey || aliasKey === key || GENERIC_KEYS.has(aliasKey) || !labelKeys.has(aliasKey)) continue;
        const a = find(key);
        const b = find(aliasKey);
        if (a === b) continue;
        // Gốc là khóa xuất hiện nhiều hơn (cùng số lần thì lấy tên dài hơn: "digital twin" thay vì "dt").
        const wa = weight.get(a) ?? 0;
        const wb = weight.get(b) ?? 0;
        if (wa > wb || (wa === wb && a.length >= b.length)) parent.set(b, a);
        else parent.set(a, b);
      }
    }
  }

  const keyOf = new Map<string, string>();
  const grouped = new Map<string, { labels: string[]; kinds: ConceptKind[]; aliases: string[]; occurrences: ConceptOccurrence[] }>();
  for (const p of withGraph) {
    for (const c of p.graph!.concepts) {
      const key = find(normalizeKey(c.label));
      keyOf.set(`${p.id}\u0000${c.id}`, key);
      const group = grouped.get(key) ?? { labels: [], kinds: [], aliases: [], occurrences: [] };
      group.labels.push(c.label);
      group.kinds.push(c.kind);
      group.aliases.push(...c.aliases);
      group.occurrences.push({ paperId: p.id, conceptId: c.id, label: c.label, definition: c.definition, pages: c.pages });
      grouped.set(key, group);
    }
  }

  const concepts: LibraryConcept[] = [...grouped.entries()].map(([key, g]) => {
    const preferred = g.labels.filter((l) => normalizeKey(l) === key);
    const label = mostCommon(preferred.length ? preferred : g.labels)!;
    const aliases = uniqueLabels(
      [...g.labels, ...g.aliases].filter((a) => normalizeKey(a) !== normalizeKey(label)),
      GRAPH_LIMITS.aliases * 2,
      GRAPH_LIMITS.label,
    );
    return {
      key,
      label,
      kind: mostCommon(g.kinds) ?? "concept",
      aliases,
      definition: g.occurrences.find((o) => o.definition)?.definition ?? "",
      occurrences: g.occurrences,
    };
  });
  const paperCount = (c: LibraryConcept) => new Set(c.occurrences.map((o) => o.paperId)).size;
  concepts.sort((a, b) => paperCount(b) - paperCount(a) || a.label.localeCompare(b.label, "vi"));

  const topicGroups = new Map<string, { labels: string[]; paperIds: string[] }>();
  for (const p of withGraph) {
    for (const t of effectiveTopics(p.graph!)) {
      const key = normalizeKey(t);
      if (!key) continue;
      const group = topicGroups.get(key) ?? { labels: [], paperIds: [] };
      group.labels.push(t);
      if (!group.paperIds.includes(p.id)) group.paperIds.push(p.id);
      topicGroups.set(key, group);
    }
  }
  const topics: LibraryTopic[] = [...topicGroups.entries()]
    .map(([key, g]) => ({ key, label: mostCommon(g.labels)!, paperIds: g.paperIds }))
    .sort((a, b) => b.paperIds.length - a.paperIds.length || a.label.localeCompare(b.label, "vi"));

  const edges: LibraryEdge[] = [];
  for (const p of withGraph) {
    const ref = (id: string): NodeRef | null => {
      if (id === PAPER_NODE) return { type: "paper", id: p.id };
      const key = keyOf.get(`${p.id}\u0000${id}`);
      return key ? { type: "concept", key } : null;
    };
    for (const r of p.graph!.relations) {
      const source = ref(r.source);
      const target = ref(r.target);
      if (!source || !target) continue;
      if (source.type === "concept" && target.type === "concept" && source.key === target.key) continue;
      edges.push({ paperId: p.id, source, target, relation: r.relation, ...(r.note ? { note: r.note } : {}), pages: r.pages, confidence: r.confidence });
    }
  }

  return {
    papers: [...papers],
    concepts,
    topics,
    edges,
    conceptKey: (paperId, conceptId) => keyOf.get(`${paperId}\u0000${conceptId}`),
  };
}

/** Số bài khác nhau có khái niệm này. */
export function conceptPaperIds(concept: LibraryConcept): string[] {
  return [...new Set(concept.occurrences.map((o) => o.paperId))];
}

/** Tóm tắt đồ thị thư viện để hiển thị (số liệu và danh sách chủ đề). */
export interface GraphOverview {
  papers: number;
  papersWithGraph: number;
  concepts: number;
  topics: { label: string; papers: number }[];
  /** Bài đã tóm tắt hoặc hỏi đáp nhưng chưa có đồ thị. */
  candidates: number;
}

// ---------- Trạng thái gửi về giao diện ----------

export interface GraphJobStatus {
  state: "idle" | "queued" | "running" | "error";
  source?: GraphSource;
  message?: string;
}

export interface PaperGraphInfo {
  graph: PaperGraph | null;
  job: GraphJobStatus;
  /** Bài có tóm tắt, hỏi đáp hoặc đoạn đánh dấu để dựng đồ thị từ ghi chú (không gửi PDF). */
  hasNotes: boolean;
  /** Đã có phiên hỏi đáp: dựng từ cả bài (cùng bên, cùng model) sẽ rẽ nhánh phiên này (dùng lại bài AI đã đọc). */
  hasSession: boolean;
  /** Phiên hỏi đáp thuộc chương trình nào. */
  sessionProvider?: Provider;
  /** Model của lượt trả lời gần nhất (để biết dựng đồ thị có rẽ nhánh được phiên hỏi đáp không). */
  sessionModel?: string;
  /** Chủ đề đã có trong thư viện (gợi ý khi sửa chủ đề). */
  knownTopics: string[];
}

export interface GraphOverviewResponse extends GraphOverview {
  running?: { paperId: string; title: string; source: GraphSource };
  queued: number;
}

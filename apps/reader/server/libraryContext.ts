/*
 * Tìm ngữ cảnh cho "Hỏi các bài đã đọc" ngay trên máy, không tốn token:
 *  1. So câu hỏi (đã bỏ dấu) với tên khái niệm, alias, chủ đề, tên bài và ghi chú đã lưu của từng bài.
 *  2. Lan thêm 1–2 bước theo quan hệ trong đồ thị: khái niệm liên quan có trong bài khác.
 *  3. Chọn tối đa vài bài điểm cao nhất, ghép các đoạn ghi chú liên quan nhất trong một ngân sách ký tự.
 * Ghi chú được chia thành từng đoạn nhỏ; đoạn đã gửi trong cuộc trò chuyện thì không gửi lại.
 * Hàm thuần (không đọc file) để unit test được.
 * Mọi chữ trong tệp này là ngữ cảnh gửi cho AI (hoặc từ để tìm kiếm), giữ tiếng Việt.
 */
// i18n-skip-start
import { createHash } from "node:crypto";
import {
  CONCEPT_KIND_LABELS,
  type ConceptKind,
  effectiveTopics,
  isGenericKey,
  type LibraryGraph,
  matchWords,
  normalizeKey,
  PAPER_NODE,
  type PaperGraph,
  RELATION_LABELS,
} from "../shared/graph.ts";
import type { LibraryContextPaper } from "../shared/types.ts";
import type { PaperNotes } from "./graph.ts";

export interface LibraryPaperEntry {
  id: string;
  title: string;
  authors?: string;
  year?: string;
  graph: PaperGraph | null;
  notes: PaperNotes;
}

export interface LibrarySnapshot {
  /** Các bài, bài mở gần đây nhất trước. */
  papers: LibraryPaperEntry[];
  graph: LibraryGraph;
}

export const LIBRARY_CONTEXT = {
  /** Ngân sách ký tự cho ghi chú chi tiết của các bài (khoảng 6–8 nghìn token). */
  budget: 24_000,
  /** Danh mục các bài (chỉ gửi ở lượt đầu của cuộc trò chuyện). */
  catalog: 6_000,
  maxPapers: 8,
  perPaperMin: 1_500,
  perPaperMax: 9_000,
  /** Điểm tối thiểu để coi một bài là liên quan tới câu hỏi. */
  minScore: 4,
} as const;

type ChunkKind = "head" | "concept" | "relation" | "summary" | "qa" | "highlight";

interface Chunk {
  kind: ChunkKind;
  text: string;
  /** Vị trí trong ghi chú của bài (để giữ đúng thứ tự khi ghép lại). */
  order: number;
  /** Mức quan trọng sẵn có (khi câu hỏi không nhắc tới đoạn này). */
  base: number;
  hash: string;
  features: Set<string>;
  /** Khái niệm (khóa trong thư viện) mà đoạn này nói tới. */
  concepts: string[];
  /** Mức khớp với câu hỏi (dùng cả để chấm điểm bài). */
  score: number;
  /** Điểm cộng vì nói tới khái niệm nối với câu hỏi: chỉ dùng khi chọn đoạn trong bài. */
  bonus: number;
}

/** Từ chức năng tiếng Việt, so khi còn dấu (nên "từ" khác "tư", "bằng" khác "bảng", "báo" trong "dự báo" vẫn giữ). */
const STOP_VI = new Set(
  "là gì nào sao thế như có không tôi bạn mình hay được của và các những một này đó ấy với cho về từ đến thì mà nếu vì bằng ở tại đã đang sẽ còn chỉ rất cũng lại hơn nhất khi để bài đọc hỏi giúp hãy xin vậy nói gồm nhé ạ ơi rằng đâu nhau chúng ta".split(" "),
);
/** Từ viết không dấu: từ chức năng tiếng Anh, và từ chức năng tiếng Việt khi câu hỏi gõ không dấu. */
const STOP_ASCII = new Set(
  (
    "a an the of and or in on for to is are was were be been what how which why who whom with by from this that these those it its as at do does did my i me we our you your " +
    "about there their they them can could would should will than then into also not no yes all any some paper papers " +
    "la gi nao sao nhu co khong toi minh duoc cua va cac nhung mot nay ay voi ve den thi ma neu o tai dang cung lai hon nhat bai doc hoi giup xin vay noi nhe oi cho khi hay ta theo"
  ).split(" "),
);

function isStop(raw: string): boolean {
  const lower = raw.toLowerCase();
  return /^[a-z0-9]+$/.test(lower) ? STOP_ASCII.has(lower) : STOP_VI.has(lower);
}

const KIND_BASE: Record<ConceptKind, number> = {
  problem: 1,
  method: 1,
  result: 0.9,
  model: 0.7,
  dataset: 0.7,
  metric: 0.6,
  task: 0.6,
  domain: 0.5,
  concept: 0.5,
  tool: 0.4,
};

/** Đoạn không khớp câu hỏi chỉ được gửi nếu đủ quan trọng (vấn đề, phương pháp, kết quả, đầu bản tóm tắt…). */
const CORE_BASE = 0.5;

const SECTION_TITLES: Record<Exclude<ChunkKind, "head">, string> = {
  concept: "### Khái niệm",
  relation: "### Quan hệ",
  summary: "### Tóm tắt đã lưu (trích)",
  qa: "### Hỏi đáp trước đây (trích)",
  highlight: "### Đoạn đã đánh dấu (trích)",
};
const SECTION_ORDER: ChunkKind[] = ["head", "concept", "relation", "summary", "qa", "highlight"];

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** Tiêu đề Markdown trong ghi chú đổi thành chữ đậm, để không lẫn với cấu trúc của phần ngữ cảnh. */
function flattenHeadings(markdown: string): string {
  return markdown.replace(/^#{1,6}\s+(.+?)\s*#*\s*$/gm, "**$1**");
}

/**
 * Đặc trưng để so khớp: cụm hai từ liền nhau, và từ đơn nếu là thuật ngữ viết không dấu (tiếng Anh, ký hiệu, số).
 * Âm tiết tiếng Việt đứng riêng ("tổng", "hợp") quá chung chung nên chỉ dùng trong cụm ("tổng hợp").
 */
function features(text: string): Set<string> {
  const out = new Set<string>();
  let prev: string | null = null;
  for (const raw of text.normalize("NFC").split(/[^\p{L}\p{N}]+/u)) {
    const word = raw ? matchWords(raw).join("") : "";
    if (!word) continue;
    const stop = isStop(raw);
    if (!stop && /^[A-Za-z0-9]+$/.test(raw) && (word.length >= 3 || /\d/.test(word))) out.add(word);
    if (prev && !stop) out.add(`${prev} ${word}`);
    prev = stop ? null : word;
  }
  return out;
}

function hashOf(kind: ChunkKind, text: string): string {
  return createHash("sha1").update(`${kind}\u0000${text}`).digest("hex").slice(0, 12);
}

/** Tách bản tóm tắt thành các đoạn; dòng tiêu đề và đoạn quá ngắn được nối vào đoạn sau. */
function paragraphs(markdown: string): string[] {
  const raw = markdown
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let carry = "";
  for (const para of raw) {
    const text = carry ? `${carry}\n${para}` : para;
    if (/^\*\*[^*\n]+\*\*:?$/.test(para) || text.length < 60) {
      carry = text;
      continue;
    }
    out.push(text);
    carry = "";
  }
  if (carry) {
    if (out.length && carry.length < 60) out[out.length - 1] += `\n${carry}`;
    else out.push(carry);
  }
  return out;
}

/** Đoạn đánh dấu (Markdown nhóm theo "#### Trang N") → mỗi trang một đoạn. */
function highlightSections(markdown: string): string[] {
  if (!markdown.trim()) return [];
  const out: string[] = [];
  for (const part of markdown.split(/^#{2,6}\s+Trang\s+(?=\d)/m)) {
    const match = /^(\d+)\s*\n([\s\S]*)$/.exec(part.trim());
    if (match && match[2]!.trim()) out.push(`Trang ${match[1]}:\n${match[2]!.trim()}`);
  }
  return out;
}

export function hasContent(paper: Pick<LibraryPaperEntry, "graph" | "notes">): boolean {
  const n = paper.notes;
  return Boolean(paper.graph || n.summary?.trim() || n.qa.length || n.highlights.trim());
}

function paperChunks(paper: LibraryPaperEntry, graph: LibraryGraph): Chunk[] {
  const chunks: Chunk[] = [];
  const add = (kind: ChunkKind, text: string, base: number, concepts: string[] = [], featureText = text) => {
    chunks.push({ kind, text, order: chunks.length, base, hash: hashOf(kind, text), features: features(featureText), concepts, score: 0, bonus: 0 });
  };
  const g = paper.graph;
  const topics = g ? effectiveTopics(g) : [];
  const meta = [paper.authors ? `Tác giả: ${paper.authors}` : "", paper.year ? `Năm: ${paper.year}` : "", topics.length ? `Chủ đề: ${topics.join("; ")}` : ""]
    .filter(Boolean)
    .join(" · ");
  add("head", [`## [bài ${paper.id}] ${paper.title}`, meta, g?.oneLiner ? `Tóm lược: ${g.oneLiner}` : ""].filter(Boolean).join("\n"), 10);
  if (g) {
    const labelOf = new Map(g.concepts.map((c) => [c.id, c.label]));
    const keyOf = (id: string) => (id === PAPER_NODE ? undefined : graph.conceptKey(paper.id, id));
    for (const c of g.concepts) {
      const aliases = c.aliases.length ? ` (còn gọi: ${c.aliases.join(", ")})` : "";
      const pages = c.pages.length ? `; tr. ${c.pages.join(", ")}` : "";
      const definition = c.definition ? `: ${clip(c.definition, 300)}` : "";
      const key = keyOf(c.id);
      // Nhãn loại ("Phương pháp", "Dữ liệu"…) không dùng để so khớp: bài nào cũng có.
      add(
        "concept",
        `- **${c.label}**${aliases} (${CONCEPT_KIND_LABELS[c.kind]}${pages})${definition}`,
        KIND_BASE[c.kind],
        key ? [key] : [],
        [c.label, ...c.aliases, c.definition].join(". "),
      );
    }
    const name = (id: string) => (id === PAPER_NODE ? "Bài báo" : (labelOf.get(id) ?? id));
    for (const r of g.relations) {
      const note = r.note ? `: ${r.note}` : "";
      const pages = r.pages.length ? ` (tr. ${r.pages.join(", ")})` : "";
      const inferred = r.confidence === "INFERRED";
      const keys = [keyOf(r.source), keyOf(r.target)].filter((k): k is string => Boolean(k));
      add(
        "relation",
        `- ${name(r.source)} → ${RELATION_LABELS[r.relation]} → ${name(r.target)}${note}${pages}${inferred ? " (suy ra)" : ""}`,
        (r.source === PAPER_NODE ? 0.8 : 0.4) * (inferred ? 0.8 : 1),
        keys,
      );
    }
  }
  const summary = paper.notes.summary?.trim();
  if (summary) paragraphs(flattenHeadings(summary)).forEach((p, i) => add("summary", clip(p, 1500), Math.max(0.3, 0.9 - 0.1 * i)));
  for (const qa of paper.notes.qa) {
    add("qa", `**Hỏi:** ${clip(qa.question.replace(/\s+/g, " "), 300)}\n**Đáp:** ${clip(flattenHeadings(qa.answer), 1500)}`, 0.3);
  }
  for (const section of highlightSections(paper.notes.highlights)) add("highlight", clip(section, 1200), 0.3);
  return chunks;
}

/** Đoạn ghi chú khớp với chuỗi từ trong câu hỏi (đúng cả cụm, không phân biệt dấu, số ít/số nhiều). */
function phraseMatcher(question: string): (label: string) => boolean {
  const text = ` ${matchWords(question).join(" ")} `;
  return (label: string) => {
    const words = matchWords(label);
    if (!words.length) return false;
    const phrase = words.join(" ");
    if (words.length === 1 && (isStop(label.trim()) || !(phrase.length >= 3 || (phrase.length >= 2 && /\d/.test(phrase))))) return false;
    if (isGenericKey(normalizeKey(label))) return false;
    return text.includes(` ${phrase} `);
  };
}

export interface LibraryContextOptions {
  /** Các đoạn đã gửi trong cuộc trò chuyện (theo bài): không gửi lại. */
  sent?: Record<string, readonly string[]>;
  /** Hỏi tiếp trong cuộc trò chuyện đang có: câu hỏi không khớp bài nào thì không gửi thêm gì. */
  followUp?: boolean;
  budget?: number;
  maxPapers?: number;
}

export interface LibraryContext {
  papers: (LibraryContextPaper & { score: number })[];
  /** Ghi chú gửi kèm câu hỏi (Markdown); rỗng nếu không cần gửi thêm. */
  text: string;
  /** Các đoạn gửi ở lượt này (theo bài), để lần sau không gửi lại. */
  sentChunks: Record<string, string[]>;
  /** Câu hỏi chung, không khớp bài nào: dùng ghi chú của các bài mở gần đây. */
  fallback: boolean;
}

/** Danh mục ngắn các bài có ghi chú: Claude biết thư viện có những bài nào để gợi ý mở bài. */
function buildCatalog(papers: readonly LibraryPaperEntry[], limit: number): string {
  const title = "# Danh mục các bài đã đọc (có ghi chú)";
  const lines = [title];
  let used = title.length;
  for (let i = 0; i < papers.length; i++) {
    const p = papers[i]!;
    const topics = p.graph ? effectiveTopics(p.graph) : [];
    const firstPara = paragraphs(flattenHeadings(p.notes.summary ?? "")).find((x) => !/^\*\*[^*]+\*\*$/.test(x));
    const gist =
      p.graph?.oneLiner ||
      (firstPara ? firstPara.replace(/\*\*/g, "").replace(/\s+/g, " ") : "") ||
      (p.notes.qa.length ? `${p.notes.qa.length} lượt hỏi đáp` : "có đoạn đánh dấu");
    const line = `- [bài ${p.id}] ${p.title}${p.year ? ` (${p.year})` : ""}${topics.length ? ` — chủ đề: ${topics.join(", ")}` : ""} — ${clip(gist, 200)}`;
    if (used + line.length + 1 > limit) {
      lines.push(`- … và ${papers.length - i} bài khác`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

interface Scored {
  paper: LibraryPaperEntry;
  /** Mức liên quan tới câu hỏi (không tính việc câu hỏi ghi đúng mã bài). */
  relevance: number;
  mentioned: boolean;
  score: number;
  /** Thứ tự mở gần đây (0 = mới nhất). */
  recency: number;
}

/** Chấm điểm mọi bài có ghi chú theo câu hỏi; đồng thời chấm từng đoạn ghi chú của chúng. */
function analyze(snapshot: LibrarySnapshot, question: string): { papers: LibraryPaperEntry[]; chunks: Map<string, Chunk[]>; scored: Scored[] } {
  const { graph } = snapshot;
  const papers = snapshot.papers.filter(hasContent);
  const chunks = new Map(papers.map((p) => [p.id, paperChunks(p, graph)]));

  // Trọng số hiếm/phổ biến của từng từ trên toàn bộ ghi chú (từ càng hiếm càng có giá trị).
  const df = new Map<string, number>();
  let total = 0;
  for (const list of chunks.values()) {
    for (const c of list) {
      total++;
      for (const f of c.features) df.set(f, (df.get(f) ?? 0) + 1);
    }
  }
  const query = features(question);
  const idf = (f: string) => Math.log(1 + total / (df.get(f) ?? total));

  // Khái niệm và chủ đề được nhắc tới trong câu hỏi, rồi lan 1–2 bước theo quan hệ.
  const matches = phraseMatcher(question);
  const seeds = new Set(graph.concepts.filter((c) => [c.label, ...c.aliases].some(matches)).map((c) => c.key));
  const adjacent = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    const set = adjacent.get(a) ?? new Set<string>();
    set.add(b);
    adjacent.set(a, set);
  };
  for (const e of graph.edges) {
    if (e.source.type !== "concept" || e.target.type !== "concept") continue;
    link(e.source.key, e.target.key);
    link(e.target.key, e.source.key);
  }
  const hop1 = new Set<string>();
  for (const s of seeds) for (const n of adjacent.get(s) ?? []) if (!seeds.has(n) && !isGenericKey(n)) hop1.add(n);
  const hop2 = new Set<string>();
  for (const h of hop1) for (const n of adjacent.get(h) ?? []) if (!seeds.has(n) && !hop1.has(n) && !isGenericKey(n)) hop2.add(n);

  // Toàn văn ghi chú của từng bài (đã bỏ dấu), để tìm tên khái niệm/chủ đề cả ở bài chưa có đồ thị.
  const texts = new Map(papers.map((p) => [p.id, ` ${matchWords(chunks.get(p.id)!.map((c) => c.text).join("\n")).join(" ")} `]));
  const inText = (id: string, labels: readonly string[]) =>
    labels.filter(matches).some((label) => texts.get(id)!.includes(` ${matchWords(label).join(" ")} `));
  const add = (map: Map<string, number>, id: string, value: number, cap: number) => map.set(id, Math.min((map.get(id) ?? 0) + value, cap));

  const topicBoost = new Map<string, number>();
  const conceptBoost = new Map<string, number>();
  const hopBoost = new Map<string, number>();
  for (const c of graph.concepts) {
    const ids = new Set(c.occurrences.map((o) => o.paperId));
    if (seeds.has(c.key)) {
      const value = matchWords(c.label).length > 1 ? 6 : 4;
      for (const id of ids) add(conceptBoost, id, value, 18);
      const labels = [c.label, ...c.aliases];
      for (const p of papers) if (!ids.has(p.id) && inText(p.id, labels)) add(conceptBoost, p.id, value * 0.75, 18);
    } else if (hop1.has(c.key) || hop2.has(c.key)) {
      // Bài có khái niệm nối (1–2 bước) với khái niệm trong câu hỏi: chỉ cộng thêm, không đủ để tự được chọn.
      const value = hop1.has(c.key) ? 2 : 1;
      for (const id of ids) add(hopBoost, id, value, LIBRARY_CONTEXT.minScore - 1);
    }
  }
  for (const t of graph.topics) {
    if (!matches(t.label)) continue;
    for (const p of papers) {
      if (t.paperIds.includes(p.id)) add(topicBoost, p.id, 5, 10);
      else if (inText(p.id, [t.label])) add(topicBoost, p.id, 2.5, 10);
    }
  }

  const scored = papers.map((p, recency): Scored => {
    const list = chunks.get(p.id)!;
    for (const c of list) {
      let s = 0;
      for (const f of query) if (c.features.has(f)) s += idf(f) * (f.includes(" ") ? 1.5 : 1);
      if (c.concepts.some((k) => seeds.has(k))) s += c.kind === "concept" ? 6 : 3;
      c.score = s;
      c.bonus = c.concepts.some((k) => hop1.has(k)) ? 2 : 0;
    }
    const best = list.map((c) => c.score).sort((a, b) => b - a);
    const notes = (best[0] ?? 0) + 0.5 * (best[1] ?? 0) + 0.25 * (best[2] ?? 0);
    const relevance = notes + (conceptBoost.get(p.id) ?? 0) + (hopBoost.get(p.id) ?? 0) + (topicBoost.get(p.id) ?? 0);
    // Câu hỏi ghi đúng mã bài (ví dụ chép từ câu trả lời trước): luôn chọn bài đó.
    const mentioned = question.includes(p.id);
    return { paper: p, score: relevance + (mentioned ? 100 : 0), relevance, mentioned, recency };
  });
  scored.sort((a, b) => b.score - a.score || a.recency - b.recency);
  return { papers, chunks, scored };
}

/** Điểm liên quan của từng bài có ghi chú (cao trước); dùng để kiểm tra cách tìm ngữ cảnh. */
export function rankLibraryPapers(snapshot: LibrarySnapshot, question: string): { id: string; relevance: number; mentioned: boolean }[] {
  return analyze(snapshot, question).scored.map((s) => ({ id: s.paper.id, relevance: Math.round(s.relevance * 10) / 10, mentioned: s.mentioned }));
}

/**
 * Chọn các bài liên quan tới câu hỏi và ghép ghi chú của chúng.
 * Lượt đầu của cuộc trò chuyện (không có `followUp`) kèm danh mục các bài còn lại.
 */
export function buildLibraryContext(snapshot: LibrarySnapshot, question: string, options: LibraryContextOptions = {}): LibraryContext {
  const budget = options.budget ?? LIBRARY_CONTEXT.budget;
  const maxPapers = options.maxPapers ?? LIBRARY_CONTEXT.maxPapers;
  const { papers, chunks, scored } = analyze(snapshot, question);
  const top = Math.max(0, ...scored.map((s) => s.relevance));
  const threshold = Math.max(LIBRARY_CONTEXT.minScore, top * 0.3);
  let selected = scored.filter((s) => s.mentioned || s.relevance >= threshold).slice(0, maxPapers);
  let fallback = false;
  if (!selected.length) {
    if (options.followUp) return { papers: [], text: "", sentChunks: {}, fallback: false };
    // Câu hỏi chung (ví dụ "tổng hợp các bài tôi đã đọc"): dùng phần cốt lõi của các bài mở gần đây.
    fallback = true;
    selected = scored
      .slice()
      .sort((a, b) => a.recency - b.recency)
      .slice(0, maxPapers)
      .map((s) => ({ ...s, score: 0 }));
    for (const s of selected) for (const c of chunks.get(s.paper.id)!) c.score = c.bonus = 0;
  }

  // Chia ngân sách theo điểm (bài liên quan hơn được nhiều chỗ hơn).
  const weights = selected.map((s) => (fallback ? 1 : Math.max(s.relevance, s.mentioned ? Math.max(top, LIBRARY_CONTEXT.minScore) : 0, 0.001)));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const blocks: string[] = [];
  const sentChunks: Record<string, string[]> = {};
  let used = 0;
  selected.forEach((s, i) => {
    const share = Math.floor((budget * weights[i]!) / weightSum);
    const limit = Math.min(LIBRARY_CONTEXT.perPaperMax, Math.max(LIBRARY_CONTEXT.perPaperMin, share), Math.max(0, budget - used));
    const sent = new Set(options.sent?.[s.paper.id] ?? []);
    const list = chunks.get(s.paper.id)!;
    const head = list.find((c) => c.kind === "head")!;
    const picked: Chunk[] = [];
    let size = 0;
    const candidates = list
      .filter((c) => c.kind !== "head" && !sent.has(c.hash) && (c.score > 0 || c.bonus > 0 || c.base >= CORE_BASE))
      .sort((a, b) => b.score + b.bonus + b.base - (a.score + a.bonus + a.base) || a.order - b.order);
    const headCost = sent.has(head.hash) ? 0 : head.text.length + 1;
    if (headCost && headCost <= Math.max(limit, 800)) {
      picked.push(head);
      size += headCost;
    }
    for (const c of candidates) {
      const cost = c.text.length + 1;
      if (size + cost > limit) continue;
      picked.push(c);
      size += cost;
    }
    if (!picked.length) return;
    picked.sort((a, b) => a.order - b.order);
    const lines: string[] = [];
    if (!picked.includes(head)) lines.push(`## [bài ${s.paper.id}] ${s.paper.title} (bổ sung)`);
    for (const kind of SECTION_ORDER) {
      const group = picked.filter((c) => c.kind === kind);
      if (!group.length) continue;
      if (kind !== "head") lines.push(SECTION_TITLES[kind]);
      lines.push(group.map((c) => c.text).join(kind === "concept" || kind === "relation" ? "\n" : "\n\n"));
    }
    const block = lines.join("\n");
    blocks.push(block);
    used += block.length + 2;
    sentChunks[s.paper.id] = picked.map((c) => c.hash);
  });

  // Lượt đầu: kèm danh mục các bài không được chọn, để Claude biết thư viện còn những bài nào.
  if (!options.followUp) {
    const chosen = new Set(selected.map((s) => s.paper.id));
    const others = papers.filter((p) => !chosen.has(p.id));
    if (others.length) blocks.push(buildCatalog(others, LIBRARY_CONTEXT.catalog));
  }

  return {
    papers: selected.map((s) => ({ id: s.paper.id, title: s.paper.title, ...(s.paper.year ? { year: s.paper.year } : {}), score: Math.round(s.score * 10) / 10 })),
    text: blocks.join("\n\n"),
    sentChunks,
    fallback,
  };
}

import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildLibraryGraph,
  effectiveTopics,
  extractJsonObject,
  GRAPH_LIMITS,
  type LibraryPaperInput,
  normalizeKey,
  type PaperGraph,
  type PaperGraphInfo,
  sanitizePaperGraph,
} from "../shared/graph.ts";
import { buildGraphView } from "../shared/graphView.ts";
import type { Annotation, ChatTurn } from "../shared/types.ts";
import { createApp } from "../server/app.ts";
import { ChatService } from "../server/chat.ts";
import { buildTurnArgs, claudeSessionDir, findClaude } from "../server/claudeCli.ts";
import { detectCommunities } from "../server/communities.ts";
import { collectNotes, GraphService } from "../server/graph.ts";
import type { Library } from "../server/library.ts";
import { SettingsStore } from "../server/settings.ts";
import { writeJson } from "../server/storage.ts";
import { tempLibrary } from "./helpers.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));

let tmp: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-graph-"));
  process.env.PAPER_READER_CLAUDE = FAKE_CLAUDE;
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude-config");
  process.env.FAKE_CLAUDE_LOG = join(tmp, "fake-args.log");
});
afterAll(async () => {
  delete process.env.PAPER_READER_CLAUDE;
  delete process.env.FAKE_CLAUDE_LOG;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  await rm(tmp, { recursive: true, force: true });
});

/** Bản PDF khác nội dung (thư viện nhận diện bài theo nội dung file, nên mỗi bài cần một bản riêng). */
async function pdfVariant(tag: string): Promise<Buffer> {
  return Buffer.concat([await readFile(FIXTURE_PDF), Buffer.from(`\n% variant ${tag}\n`)]);
}

/** Các lần gọi Claude giả (mỗi dòng là danh sách tham số). */
async function fakeCalls(): Promise<string[][]> {
  const path = process.env.FAKE_CLAUDE_LOG!;
  if (!existsSync(path)) return [];
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as string[]);
}

function rawGraph(overrides: Record<string, unknown> = {}) {
  return {
    topics: ["Digital Twins", "Predictive Maintenance"],
    one_liner: "Bài đề xuất digital twin cho bảo trì.",
    concepts: [
      { id: "dt", label: "Digital Twin", kind: "method", aliases: ["DT"], definition: "Bản sao số.", pages: [1, 2] },
      { id: "kf", label: "Kalman Filter", kind: "tool", aliases: [], definition: "", pages: [3] },
    ],
    relations: [
      { source: "paper", target: "dt", relation: "proposes", note: "", pages: [1], confidence: "EXTRACTED" },
      { source: "dt", target: "Kalman Filter", relation: "uses", note: "", pages: [3], confidence: "INFERRED" },
    ],
    ...overrides,
  };
}

describe("Chuẩn hóa tên khái niệm", () => {
  it("bỏ dấu, chữ thường, số ít hóa từ cuối", () => {
    expect(normalizeKey("Digital Twins")).toBe(normalizeKey("digital twin"));
    expect(normalizeKey("  Song sinh SỐ ")).toBe("song sinh so");
    expect(normalizeKey("Đồ thị")).toBe("do thi");
    expect(normalizeKey("Case Studies")).toBe("case study");
    expect(normalizeKey("Sensitivity Analysis")).toBe("sensitivity analysis");
    expect(normalizeKey("LSTM-based")).toBe("lstm based");
    expect(normalizeKey("!!!")).toBe("");
  });
});

describe("Kiểm tra đồ thị Claude trả về", () => {
  const meta = { paperId: "u-AAAA1111", source: "notes" as const, builtAt: "2026-01-01T00:00:00.000Z" };

  it("làm sạch: gộp khái niệm trùng, loại sai, nối quan hệ theo id hoặc tên", () => {
    const graph = sanitizePaperGraph(
      rawGraph({
        concepts: [
          { id: "paper", label: "Digital Twin", kind: "weird", aliases: ["DT", "digital twins"], definition: "  Bản   sao số. ", pages: [2, 1, 1, 0, -3, "x"] },
          { id: "dt2", label: "digital twins", kind: "method", aliases: [], definition: "", pages: [5] },
          { id: "kf", label: "Kalman Filter", kind: "tool", aliases: [], definition: "", pages: [3] },
          { id: "empty", label: "   ", kind: "tool", aliases: [], definition: "", pages: [] },
          "rác",
        ],
        relations: [
          // "paper" luôn là chính bài báo, kể cả khi một khái niệm lỡ dùng id đó: cạnh tự nối vào mình bị bỏ.
          { source: "this paper", target: "paper", relation: "proposes", note: "", pages: [1], confidence: "EXTRACTED" },
          { source: "this paper", target: "Digital Twins", relation: "proposes", note: "", pages: [1], confidence: "EXTRACTED" },
          { source: "dt2", target: "Kalman Filter", relation: "invented", note: "x".repeat(500), pages: [3], confidence: "MAYBE" },
          { source: "dt2", target: "Kalman Filter", relation: "related_to", note: "", pages: [], confidence: "EXTRACTED" },
          { source: "kf", target: "ghost", relation: "uses", note: "", pages: [], confidence: "EXTRACTED" },
          { source: "kf", target: "kf", relation: "uses", note: "", pages: [], confidence: "EXTRACTED" },
        ],
      }),
      meta,
    );
    expect(graph.concepts.map((c) => c.id)).toEqual(["digital-twin", "kf"]);
    const dt = graph.concepts[0]!;
    expect(dt).toMatchObject({ label: "Digital Twin", kind: "concept", aliases: ["DT"], definition: "Bản sao số.", pages: [1, 2, 5] });
    expect(graph.relations).toHaveLength(2);
    expect(graph.relations[0]).toMatchObject({ source: "paper", target: "digital-twin", relation: "proposes" });
    expect(graph.relations[1]).toMatchObject({ source: "digital-twin", target: "kf", relation: "related_to", confidence: "EXTRACTED" });
    expect(graph.relations[1]!.note!.length).toBeLessThanOrEqual(GRAPH_LIMITS.note);
    expect(graph).toMatchObject({ version: 1, paperId: "u-AAAA1111", source: "notes", topics: ["Digital Twins", "Predictive Maintenance"] });
  });

  it("giới hạn số lượng và báo lỗi khi không dùng được", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, label: `Concept number ${i}`, kind: "concept", aliases: [], definition: "", pages: [] }));
    const graph = sanitizePaperGraph(rawGraph({ concepts: many, topics: ["A", "B", "a", "C", "D"] }), meta);
    expect(graph.concepts).toHaveLength(GRAPH_LIMITS.concepts);
    expect(graph.topics).toEqual(["A", "B", "C"]);
    expect(() => sanitizePaperGraph(null, meta)).toThrow(/định dạng/);
    expect(() => sanitizePaperGraph([], meta)).toThrow(/định dạng/);
    expect(() => sanitizePaperGraph(rawGraph({ concepts: [] }), meta)).toThrow(/khái niệm/);
  });

  it("tách JSON từ câu trả lời dạng chữ", () => {
    expect(extractJsonObject('Đây:\n```json\n{"a": 1}\n```\nhết')).toEqual({ a: 1 });
    expect(extractJsonObject('Kết quả {"b": [1, 2]} nhé')).toEqual({ b: [1, 2] });
    expect(extractJsonObject("không có gì")).toBeNull();
    expect(extractJsonObject("{hỏng")).toBeNull();
  });
});

describe("Đồ thị thư viện", () => {
  const graphOf = (paperId: string, raw: Record<string, unknown>): PaperGraph =>
    sanitizePaperGraph(rawGraph(raw), { paperId, source: "pdf", builtAt: "2026-01-01T00:00:00.000Z" });

  const papers: LibraryPaperInput[] = [
    { id: "u-AAAA1111", title: "Twin for pumps", graph: graphOf("u-AAAA1111", {}) },
    {
      id: "u-BBBB2222",
      title: "LSTM twin",
      graph: graphOf("u-BBBB2222", {
        topics: ["digital twin"],
        concepts: [
          { id: "dt", label: "DT", kind: "method", aliases: [], definition: "", pages: [1] },
          { id: "lstm", label: "LSTM", kind: "model", aliases: ["model"], definition: "Mạng hồi quy.", pages: [2] },
        ],
        relations: [
          { source: "paper", target: "lstm", relation: "uses", note: "", pages: [2], confidence: "EXTRACTED" },
          { source: "lstm", target: "dt", relation: "part_of", note: "", pages: [2], confidence: "EXTRACTED" },
        ],
      }),
    },
    {
      id: "u-CCCC3333",
      title: "Another model",
      graph: graphOf("u-CCCC3333", {
        topics: ["NLP"],
        concepts: [{ id: "m", label: "Model", kind: "model", aliases: [], definition: "", pages: [] }],
        relations: [],
      }),
    },
    { id: "u-DDDD4444", title: "Chưa có đồ thị", graph: null },
  ];

  it("gộp khái niệm trùng tên và tên viết tắt, gộp chủ đề", () => {
    const lib = buildLibraryGraph(papers);
    const dt = lib.concepts.find((c) => c.label === "Digital Twin")!;
    // "DT" của bài B là alias của "Digital Twin" bài A: thành một khái niệm, hai bài.
    expect(new Set(dt.occurrences.map((o) => o.paperId))).toEqual(new Set(["u-AAAA1111", "u-BBBB2222"]));
    expect(lib.concepts[0]!.label).toBe("Digital Twin");
    // Alias chung chung ("model") không được dùng để gộp.
    const lstm = lib.concepts.find((c) => c.label === "LSTM")!;
    expect(lstm.occurrences).toHaveLength(1);
    expect(lib.concepts.find((c) => c.label === "Model")!.occurrences).toHaveLength(1);
    // "Digital Twins" và "digital twin" là một chủ đề.
    const topic = lib.topics.find((t) => normalizeKey(t.label) === "digital twin")!;
    expect(topic.paperIds.sort()).toEqual(["u-AAAA1111", "u-BBBB2222"]);
    expect(lib.conceptKey("u-BBBB2222", "dt")).toBe(dt.key);
    // Cạnh giữ đúng hai đầu: bài báo hoặc khái niệm đã gộp.
    expect(lib.edges.find((e) => e.paperId === "u-BBBB2222" && e.relation === "part_of")).toMatchObject({
      source: { type: "concept", key: lstm.key },
      target: { type: "concept", key: dt.key },
    });
    expect(lib.edges.find((e) => e.paperId === "u-AAAA1111" && e.relation === "proposes")?.source).toEqual({ type: "paper", id: "u-AAAA1111" });
  });

  it("chủ đề bạn sửa thay cho chủ đề AI gợi ý", () => {
    const edited = papers.map((p) => (p.id === "u-CCCC3333" ? { ...p, graph: { ...p.graph!, userTopics: ["Digital Twin"] } } : p));
    const lib = buildLibraryGraph(edited);
    expect(lib.topics[0]!.paperIds.sort()).toEqual(["u-AAAA1111", "u-BBBB2222", "u-CCCC3333"]);
    expect(lib.topics.find((t) => t.label === "NLP")).toBeUndefined();
    expect(effectiveTopics({ topics: ["A"], userTopics: [] })).toEqual([]);
  });

  it("chia cụm ổn định giữa các lần chạy", () => {
    const lib = buildLibraryGraph(papers);
    const first = detectCommunities(lib);
    const second = detectCommunities(buildLibraryGraph(papers));
    expect(second.communities).toEqual(first.communities);
    const all = first.communities.flatMap((c) => c.paperIds).sort();
    expect(all).toEqual(["u-AAAA1111", "u-BBBB2222", "u-CCCC3333"]);
    // Bài C không có khái niệm chung với A, B: luôn ở cụm khác.
    expect(first.nodeCommunity.get("p:u-CCCC3333")).not.toBe(first.nodeCommunity.get("p:u-AAAA1111"));
    expect(detectCommunities(buildLibraryGraph([])).communities).toEqual([]);
  });

  it("điểm và đường nối để vẽ: bài luôn nối với khái niệm của nó, quan hệ gộp trùng", () => {
    const lib = buildLibraryGraph(papers);
    const view = buildGraphView(lib);
    expect(view).toMatchObject({ papers: 4, papersWithGraph: 3, sharedOnly: false, hiddenConcepts: 0 });
    const paperNodes = view.nodes.filter((n) => n.type === "paper");
    expect(paperNodes.map((n) => n.id).sort()).toEqual(["p:u-AAAA1111", "p:u-BBBB2222", "p:u-CCCC3333", "p:u-DDDD4444"]);
    expect(paperNodes.find((n) => n.paperId === "u-DDDD4444")).toMatchObject({ hasGraph: false, degree: 0 });
    const dt = lib.concepts.find((c) => c.label === "Digital Twin")!;
    const kf = lib.concepts.find((c) => c.label === "Kalman Filter")!;
    expect(view.nodes.find((n) => n.id === `c:${dt.key}`)).toMatchObject({ type: "concept", kind: "method", papers: 2 });
    // Bài A "đề xuất" Digital Twin (quan hệ có sẵn), bài B chỉ "nhắc tới" (đường nối ngầm).
    expect(view.edges.find((e) => e.source === "p:u-AAAA1111" && e.target === `c:${dt.key}`)?.relation).toBe("proposes");
    expect(view.edges.find((e) => e.source === "p:u-BBBB2222" && e.target === `c:${dt.key}`)?.relation).toBe("mentions");
    // Quan hệ AI ghi là suy ra thì đánh dấu.
    expect(view.edges.find((e) => e.source === `c:${dt.key}` && e.target === `c:${kf.key}`)).toMatchObject({ relation: "uses", inferred: true });
    // Mỗi cặp điểm chỉ có một đường nối ngầm, không lặp với quan hệ có sẵn.
    const pairs = view.edges.map((e) => [e.source, e.target].sort().join("|"));
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("thư mục lớn: chỉ giữ khái niệm dùng chung (tự bật khi quá nhiều điểm)", () => {
    const lib = buildLibraryGraph(papers);
    const shared = buildGraphView(lib, { sharedOnly: true });
    expect(shared.sharedOnly).toBe(true);
    expect(shared.nodes.filter((n) => n.type === "concept").map((n) => n.label)).toEqual(["Digital Twin"]);
    expect(shared.hiddenConcepts).toBe(lib.concepts.length - 1);
    expect(buildGraphView(lib, { maxNodes: 5 }).sharedOnly).toBe(true);
    expect(buildGraphView(lib, { maxNodes: 5, sharedOnly: false }).sharedOnly).toBe(false);
    // Đồ thị nhỏ của một bài không bao giờ bị lược.
    const single = buildLibraryGraph([papers[0]!]);
    expect(buildGraphView(single, { maxNodes: 2 }).sharedOnly).toBe(false);
  });

  it("tên bài, tác giả, năm Claude đọc được khi dựng đồ thị", () => {
    const meta = { paperId: "f-aaaa111111", source: "pdf" as const };
    const graph = sanitizePaperGraph(
      rawGraph({ metadata: { title: "  Sparse   Gated Widgets ", authors: ["Toy, A.", " ", "Widget, B."], year: "2026" } }),
      meta,
    );
    expect(graph.metadata).toEqual({ title: "Sparse Gated Widgets", authors: "Toy, A. · Widget, B.", year: "2026" });
    const many = Array.from({ length: 9 }, (_, i) => `Author ${i}`);
    expect(sanitizePaperGraph(rawGraph({ metadata: { title: "abc", authors: many, year: "trước 2020" } }), meta).metadata).toEqual({
      authors: [...many.slice(0, 6), "et al."].join(" · "),
    });
    expect(sanitizePaperGraph(rawGraph({ metadata: "x" }), meta).metadata).toBeUndefined();
  });
});

describe("Ghi chú đã lưu của bài", () => {
  it("lấy bản tóm tắt mới nhất, các lượt hỏi đáp khác và đoạn đánh dấu (bỏ nét vẽ không ghi chú)", () => {
    const turn = (id: string, kind: ChatTurn["kind"], text: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({
      id,
      kind,
      answer: [{ type: "text", text }],
      status: "done",
      createdAt: "2026-01-01T00:00:00.000Z",
      ...extra,
    });
    const notes = collectNotes(
      {
        version: 1,
        turns: [
          turn("1", "summary", "Tóm tắt cũ"),
          turn("2", "ask", "Trả lời 1", { question: "Hỏi gì?" }),
          turn("3", "summary", "Tóm tắt mới"),
          turn("4", "ask", "Lỗi", { status: "error" }),
        ],
      },
      [
        { id: "a", type: "highlight", page: 2, color: "yellow", note: "quan trọng", rects: [{ x: 0, y: 0.1, w: 1, h: 0.01 }], text: "gate", createdAt: "", updatedAt: "" },
        { id: "b", type: "ink", page: 3, color: "red", note: "", paths: [[0, 0, 1, 1]], width: 0.003, createdAt: "", updatedAt: "" },
      ] as Annotation[],
    );
    expect(notes.summary).toBe("Tóm tắt mới");
    expect(notes.qa.map((q) => q.answer)).toEqual(["Tóm tắt cũ", "Trả lời 1"]);
    expect(notes.qa[1]!.question).toContain("Hỏi gì?");
    expect(notes.highlights).toContain("«gate»");
    expect(notes.highlights).toContain("quan trọng");
    expect(notes.highlights).not.toContain("Vẽ tay");
  });
});

describe("Tham số gọi Claude Code khi dựng đồ thị", () => {
  const base = { claude: { command: "c", prefixArgs: [], shell: false, path: "c", source: "t" }, cwd: ".", systemPromptFile: "s.txt", content: [] };
  it("rẽ nhánh chỉ khi nối tiếp phiên; schema và không lưu phiên", () => {
    const fork = buildTurnArgs({ ...base, sessionId: "s1", resume: true, forkSession: true, noSessionPersistence: true, jsonSchema: { type: "object" }, model: "claude-haiku-5-5", effort: "low" });
    expect(fork.join(" ")).toContain("--resume s1 --fork-session --no-session-persistence --json-schema");
    expect(fork[fork.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
    expect(fork.slice(-4)).toEqual(["--model", "claude-haiku-5-5", "--effort", "low"]);
    const fresh = buildTurnArgs({ ...base, sessionId: "s2", resume: false, forkSession: true });
    expect(fresh).not.toContain("--fork-session");
    expect(fresh).not.toContain("--no-session-persistence");
    expect(fresh).not.toContain("--json-schema");
  });
});

describe("GraphService với Claude Code giả lập", () => {
  let dataDir: string;
  let library: Library;
  let settings: SettingsStore;
  let chat: ChatService;
  let graphs: GraphService;
  let paperId: string;
  const changes: string[] = [];

  beforeAll(async () => {
    dataDir = join(tmp, "data");
    settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude() });
    graphs = new GraphService({ library, settings, chat, locateClaude: () => findClaude() });
    graphs.onChange((id) => changes.push(id));
    paperId = (await library.addUpload(await readFile(FIXTURE_PDF), "Toy - 2026 - Sparse Gated Widgets.pdf", "")).id;
  });
  beforeEach(async () => {
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
    delete process.env.FAKE_CLAUDE_NO_STRUCTURED;
  });

  const transcripts = async () => {
    const dir = await claudeSessionDir(chat.claudeCwd);
    return existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort() : [];
  };

  it("chưa có ghi chú thì không dựng từ ghi chú được", async () => {
    await expect(graphs.enqueue(paperId, "notes")).rejects.toThrow(/chưa có tóm tắt/);
    expect((await graphs.info(paperId)).hasNotes).toBe(false);
  });

  it("dựng từ ghi chú: phiên tạm không gửi PDF, không đụng tới phiên hỏi đáp", async () => {
    const summary = await chat.runTurn(paperId, { kind: "summary" });
    expect(summary.status).toBe("done");
    const before = await chat.getState(paperId);
    const transcriptsBefore = await transcripts();
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });

    const info = await graphs.info(paperId);
    expect(info).toMatchObject({ hasNotes: true, hasSession: true, graph: null, job: { state: "idle" } });
    await graphs.enqueue(paperId, "notes", "claude-haiku-5-5");
    await graphs.idle();

    const after = await graphs.info(paperId);
    expect(after.job.state).toBe("idle");
    const graph = after.graph!;
    expect(graph).toMatchObject({ source: "notes", model: "claude-haiku-5-5", topics: ["Few-shot Learning", "Sparse Models"] });
    expect(graph.oneLiner).toContain("ghi chú, lượt 1, phiên mới");
    expect(graph.concepts.find((c) => c.id === "sgw")).toMatchObject({ label: "Sparse Gated Widgets", aliases: ["SGW"] });
    expect(graph.relations.some((r) => r.source === "paper" && r.relation === "proposes" && r.target === "sgw")).toBe(true);
    expect(changes).toContain(paperId);

    const [args] = await fakeCalls();
    expect(args).toContain("--json-schema");
    expect(args).toContain("--no-session-persistence");
    expect(args).not.toContain("--resume");
    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual(["--effort", "low"]);
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2)).toEqual(["--model", "claude-haiku-5-5"]);
    // Lịch sử hỏi đáp, phiên và bản ghi phiên giữ nguyên.
    const state = await chat.getState(paperId);
    expect(state.turns).toHaveLength(before.turns.length);
    expect(state.sessionId).toBe(before.sessionId);
    expect(await transcripts()).toEqual(transcriptsBefore);
  });

  it("đọc cả bài khi đã có phiên hỏi đáp: rẽ nhánh phiên, phiên gốc giữ nguyên", async () => {
    const before = await chat.getState(paperId);
    const sessionFile = join(chat.claudeCwd, "fake-sessions", `${before.sessionId}.json`);
    const sessionBefore = await readFile(sessionFile, "utf8");
    await graphs.setTopics(paperId, ["Digital Twin", "digital twins", "Few-shot Learning"]);

    await graphs.enqueue(paperId, "pdf");
    await graphs.idle();
    const graph = (await graphs.get(paperId))!;
    expect(graph.source).toBe("pdf");
    expect(graph.oneLiner).toContain("tài liệu base64, lượt 2, rẽ nhánh");
    // Chủ đề bạn đã sửa được giữ lại khi dựng lại.
    expect(graph.userTopics).toEqual(["Digital Twin", "Few-shot Learning"]);

    const [args] = await fakeCalls();
    expect(args.join(" ")).toContain(`--resume ${before.sessionId} --fork-session --no-session-persistence`);
    expect(await readFile(sessionFile, "utf8")).toBe(sessionBefore);
    const state = await chat.getState(paperId);
    expect(state.turns).toHaveLength(before.turns.length);
    expect(state.sessionId).toBe(before.sessionId);
    expect(await transcripts()).toContain(`${before.sessionId}.jsonl`);

    // Câu hỏi tiếp theo vẫn nối tiếp đúng phiên gốc (lượt 2 của phiên gốc, không phải lượt 3).
    const next = await chat.runTurn(paperId, { kind: "ask", question: "Hỏi tiếp" });
    expect(next.answer.map((b) => b.text).join("")).toContain("lượt 2");
  });

  it("đọc cả bài khi chưa có phiên: phiên tạm gửi kèm PDF, không để lại bản ghi", async () => {
    const other = (await library.addUpload(await pdfVariant("other"), "Other - 2025 - Copy.pdf", "")).id;
    const transcriptsBefore = await transcripts();
    await graphs.enqueue(other, "pdf");
    await graphs.idle();
    const graph = (await graphs.get(other))!;
    expect(graph.oneLiner).toContain("tài liệu base64, lượt 1, phiên mới");
    expect((await chat.getState(other)).turns).toHaveLength(0);
    expect(await transcripts()).toEqual(transcriptsBefore);
    // Hai bài cùng chủ đề gộp thành một cây; khái niệm trùng gộp làm một.
    const lib = await graphs.libraryGraph();
    expect(lib.topics.find((t) => t.label === "Few-shot Learning")!.paperIds.sort()).toEqual([other, paperId].sort());
    expect(lib.concepts.find((c) => c.label === "Sparse Gated Widgets")!.occurrences).toHaveLength(2);
    await graphs.remove(other);
  });

  it("không có structured output thì đọc JSON trong phần chữ; JSON hỏng thì báo lỗi", async () => {
    process.env.FAKE_CLAUDE_NO_STRUCTURED = "1";
    await graphs.enqueue(paperId, "notes");
    await graphs.idle();
    expect((await graphs.info(paperId)).job.state).toBe("idle");
    expect((await graphs.get(paperId))!.source).toBe("notes");
    delete process.env.FAKE_CLAUDE_NO_STRUCTURED;

    const annotations = { version: 1, items: [{ id: "n1", type: "note", page: 1, color: "yellow", note: "GRAPH_BAD_JSON", x: 0.1, y: 0.1, createdAt: "", updatedAt: "" }] };
    await writeJson(library.annotationsPath(paperId), annotations);
    const previous = await graphs.get(paperId);
    await graphs.enqueue(paperId, "notes");
    await graphs.idle();
    const info = await graphs.info(paperId);
    expect(info.job).toMatchObject({ state: "error", source: "notes" });
    expect(info.job.message).toMatch(/định dạng/);
    // Đồ thị cũ vẫn giữ nguyên khi lần dựng lại thất bại.
    expect(info.graph).toEqual(previous);
    await writeJson(library.annotationsPath(paperId), { version: 1, items: [] });
  });

  it("sửa chủ đề, dựng hàng loạt các bài đã hỏi đáp, hủy và xóa", async () => {
    await graphs.setTopics(paperId, []);
    expect(effectiveTopics((await graphs.get(paperId))!)).toEqual([]);
    await graphs.setTopics(paperId, null);
    expect((await graphs.get(paperId))!.userTopics).toBeUndefined();
    await expect(graphs.setTopics(paperId, "x")).rejects.toThrow(/không hợp lệ/);

    const a = (await library.addUpload(await pdfVariant("a"), "A - 2024 - One.pdf", "")).id;
    const b = (await library.addUpload(await pdfVariant("b"), "B - 2024 - Two.pdf", "")).id;
    await chat.runTurn(a, { kind: "summary" });
    await chat.runTurn(b, { kind: "summary" });
    expect((await graphs.candidates()).sort()).toEqual([a, b].sort());
    const overview = await graphs.overview();
    expect(overview).toMatchObject({ papersWithGraph: 1, candidates: 2 });

    const count = await graphs.enqueueCandidates("claude-haiku-5-5");
    expect(count).toBe(2);
    // Bài đang chờ hủy được; bài đang chạy vẫn xong.
    const queued = [a, b].find((id) => graphs.job(id).state === "queued");
    if (queued) graphs.cancelPaper(queued);
    await graphs.idle();
    const built = [a, b].filter((id) => existsSync(join(library.paperDir(id), "graph.json")));
    expect(built.length).toBe(queued ? 1 : 2);

    await graphs.remove(a);
    await graphs.remove(b);
    expect(await graphs.get(a)).toBeNull();
    expect((await graphs.overview()).papersWithGraph).toBe(1);
  });
});

describe("Tự dựng đồ thị nhỏ sau câu trả lời", () => {
  let library: Library;
  let settings: SettingsStore;
  let chat: ChatService;
  let graphs: GraphService;

  beforeAll(async () => {
    const dataDir = join(tmp, "data-auto");
    settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude() });
    graphs = new GraphService({ library, settings, chat, locateClaude: () => findClaude() });
  });
  beforeEach(async () => {
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
  });

  const modelArg = (args: string[]) => args[args.indexOf("--model") + 1];

  it("mặc định dùng Haiku; hỏi đáp bằng model khác thì mở phiên mới gửi PDF; đọc được tên bài", async () => {
    const id = (await library.addUpload(await pdfVariant("auto-1"), "sgw_preprint_v2.pdf", "")).id;
    expect((await library.get(id))!).toMatchObject({ title: "sgw preprint v2", titleSource: "file" });
    expect((await chat.runTurn(id, { kind: "ask", question: "Bài nói gì?" })).model).toBe("claude-fake-1");
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });

    expect(await graphs.autoBuild(id)).toBe(true);
    // Đang chờ hoặc đang chạy: không xếp thêm lần nữa.
    expect(await graphs.autoBuild(id)).toBe(false);
    await graphs.idle();
    const graph = (await graphs.get(id))!;
    expect(graph).toMatchObject({ source: "pdf", model: "claude-haiku-5-5" });
    expect(graph.oneLiner).toContain("tài liệu base64, lượt 1, phiên mới");
    const calls = await fakeCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--resume");
    expect(modelArg(calls[0]!)).toBe("claude-haiku-5-5");

    expect((await library.get(id))!).toMatchObject({
      title: "Sparse Gated Widgets for Toy Classification",
      titleSource: "ai",
      authors: "Toy, A. · Widget, B.",
      year: "2026",
      concepts: graph.concepts.length,
    });
    // Đã có đồ thị: không dựng lại.
    expect(await graphs.autoBuild(id)).toBe(false);
  });

  it("cùng model với phiên hỏi đáp thì rẽ nhánh phiên; tên bạn tự đặt được giữ", async () => {
    const id = (await library.addUpload(await pdfVariant("auto-2"), "Le - 2024 - Toy.pdf", "")).id;
    await library.rename(id, "Tên tôi tự đặt");
    await chat.runTurn(id, { kind: "summary", model: "claude-haiku-5-5" });
    const sessionId = (await chat.getState(id)).sessionId;
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });

    expect(await graphs.autoBuild(id)).toBe(true);
    await graphs.idle();
    const [args] = await fakeCalls();
    expect(args!.join(" ")).toContain(`--resume ${sessionId} --fork-session --no-session-persistence`);
    expect((await graphs.get(id))!.oneLiner).toContain("rẽ nhánh");
    expect((await library.get(id))!).toMatchObject({ title: "Tên tôi tự đặt", titleSource: "user", authors: "Toy, A. · Widget, B." });
    // Phiên hỏi đáp gốc vẫn dùng tiếp được.
    expect((await chat.getState(id)).sessionId).toBe(sessionId);
  });

  it("tắt trong Cài đặt thì không dựng; model dựng đồ thị đổi được", async () => {
    const id = (await library.addUpload(await pdfVariant("auto-3"), "Third.pdf", "")).id;
    await settings.update({ autoGraph: false });
    expect(await graphs.autoBuild(id)).toBe(false);
    expect(await fakeCalls()).toHaveLength(0);

    await settings.update({ autoGraph: true, graphModel: "claude-sonnet-5-5" });
    expect(await graphs.autoBuild(id)).toBe(true);
    await graphs.idle();
    expect(modelArg((await fakeCalls())[0]!)).toBe("claude-sonnet-5-5");
    await settings.update({ graphModel: "claude-haiku-5-5" });
  });

  it("lỗi thì không tự thử lại, chờ bạn bấm Thử lại", async () => {
    const id = (await library.addUpload(await pdfVariant("auto-4"), "Fourth.pdf", "")).id;
    await writeJson(library.annotationsPath(id), { version: 1, items: [] });
    const original = process.env.PAPER_READER_CLAUDE;
    process.env.PAPER_READER_CLAUDE = join(tmp, "missing-claude.mjs");
    try {
      expect(await graphs.autoBuild(id)).toBe(true);
      await graphs.idle();
    } finally {
      process.env.PAPER_READER_CLAUDE = original;
    }
    expect(graphs.job(id).state).toBe("error");
    expect(await graphs.autoBuild(id)).toBe(false);
    // "Thử lại" = xếp lại bằng tay.
    await graphs.enqueue(id, "pdf");
    await graphs.idle();
    expect(graphs.job(id).state).toBe("idle");
    expect(await graphs.get(id)).not.toBeNull();
  });
});

describe("API đồ thị", () => {
  let server: Server;
  let base: string;
  let app: ReturnType<typeof createApp>;
  const port = 5900 + Math.floor(Math.random() * 90);
  const headers = { "X-Paper-Reader": "1", "Content-Type": "application/json" };

  beforeAll(async () => {
    const libDir = join(tmp, "http-library");
    app = createApp({
      dataDir: join(tmp, "http-data"),
      webDir: join(tmp, "web"),
      port,
      defaultLibraryDir: async () => libDir,
      watchLibrary: false,
      trashItem: async (path) => {
        await rm(path, { force: true });
      },
    });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/library/setup`, { method: "POST", headers, body: "{}" });
  });
  afterAll(() => {
    app.close();
    return new Promise<void>((r) => server.close(() => r()));
  });

  it("dựng, đọc, sửa chủ đề và xóa đồ thị qua HTTP", async () => {
    const pdf = await readFile(FIXTURE_PDF);
    const up = await fetch(`${base}/api/library/upload`, { method: "POST", headers: { "X-Paper-Reader": "1", "X-File-Name": "toy.pdf" }, body: pdf });
    const { id } = (await up.json()) as { id: string };

    const bad = await fetch(`${base}/api/papers/${id}/graph`, { method: "POST", headers, body: JSON.stringify({ source: "x" }) });
    expect(bad.status).toBe(400);
    const noNotes = await fetch(`${base}/api/papers/${id}/graph`, { method: "POST", headers, body: JSON.stringify({ source: "notes" }) });
    expect(noNotes.status).toBe(400);

    const started = await fetch(`${base}/api/papers/${id}/graph`, { method: "POST", headers, body: JSON.stringify({ source: "pdf", model: "claude-haiku-5-5" }) });
    expect(started.status).toBe(200);
    await app.graphs.idle();
    let info = (await (await fetch(`${base}/api/papers/${id}/graph`)).json()) as PaperGraphInfo;
    expect(info.graph?.concepts.length).toBeGreaterThan(3);
    expect(info.knownTopics).toEqual(["Few-shot Learning", "Sparse Models"]);

    info = (await (await fetch(`${base}/api/papers/${id}/graph/topics`, { method: "PUT", headers, body: JSON.stringify({ topics: ["Toy Tasks"] }) })).json()) as PaperGraphInfo;
    expect(info.graph?.userTopics).toEqual(["Toy Tasks"]);

    const overview = (await (await fetch(`${base}/api/graph`)).json()) as { papersWithGraph: number; topics: { label: string; papers: number }[] };
    expect(overview.papersWithGraph).toBe(1);
    expect(overview.topics).toEqual([{ label: "Toy Tasks", papers: 1 }]);

    info = (await (await fetch(`${base}/api/papers/${id}/graph`, { method: "DELETE", headers })).json()) as PaperGraphInfo;
    expect(info.graph).toBeNull();
    const del = await fetch(`${base}/api/papers/${id}`, { method: "DELETE", headers });
    expect(del.status).toBe(200);
  });
});

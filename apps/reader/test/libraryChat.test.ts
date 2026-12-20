import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildLibraryGraph, type ConceptKind, matchWords, type PaperGraph, type RelationKind } from "../shared/graph.ts";
import { referencedPaperIds, splitPaperRefs } from "../shared/paperRefs.ts";
import type { LibraryChatInfo, LibraryContextPreview, LibraryScope, LibraryTurn, StreamEvent } from "../shared/types.ts";
import { createApp } from "../server/app.ts";
import { ChatService } from "../server/chat.ts";
import { claudeSessionDir, findClaude } from "../server/claudeCli.ts";
import { GraphService, type PaperNotes } from "../server/graph.ts";
import type { Library } from "../server/library.ts";
import { LibraryChatService } from "../server/libraryChat.ts";
import { buildLibraryContext, LIBRARY_CONTEXT, type LibraryPaperEntry, type LibrarySnapshot, rankLibraryPapers } from "../server/libraryContext.ts";
import { SettingsStore } from "../server/settings.ts";
import { tempLibrary } from "./helpers.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));

let tmp: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-library-"));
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

async function pdfVariant(tag: string): Promise<Buffer> {
  return Buffer.concat([await readFile(FIXTURE_PDF), Buffer.from(`\n% variant ${tag}\n`)]);
}

async function fakeCalls(): Promise<string[][]> {
  const path = process.env.FAKE_CLAUDE_LOG!;
  if (!existsSync(path)) return [];
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as string[]);
}

const argOf = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

// ---------- Thư viện mẫu (không cần Claude) ----------

type ConceptRow = [id: string, label: string, kind: ConceptKind, aliases: string[], definition: string, pages: number[]];
type RelationRow = [source: string, relation: RelationKind, target: string];

function graphOf(paperId: string, topics: string[], oneLiner: string, concepts: ConceptRow[], relations: RelationRow[]): PaperGraph {
  return {
    version: 1,
    paperId,
    builtAt: "2026-01-01T00:00:00.000Z",
    source: "notes",
    topics,
    oneLiner,
    concepts: concepts.map(([id, label, kind, aliases, definition, pages]) => ({ id, label, kind, aliases, definition, pages })),
    relations: relations.map(([source, relation, target]) => ({ source, target, relation, pages: [], confidence: "EXTRACTED" as const })),
  };
}

function entry(id: string, title: string, graph: PaperGraph | null, notes: Partial<PaperNotes> = {}): LibraryPaperEntry {
  return { id, title, graph, notes: { qa: [], highlights: "", ...notes } };
}

const A = "f-aaaa111111";
const B = "f-bbbb222222";
const C = "f-cccccccccccccccccccc";
const D = "f-dddd444444";
const E = "f-eeee555555";
const F = "f-ffff666666";

function sampleLibrary(extra: LibraryPaperEntry[] = []): LibrarySnapshot {
  const papers: LibraryPaperEntry[] = [
    entry(
      A,
      "Digital Twin for CNC Machining",
      graphOf(
        A,
        ["Digital Twin", "Smart Manufacturing"],
        "Digital twin dự đoán độ mòn dao cho máy CNC bằng LSTM.",
        [
          ["dt", "Digital Twin", "method", ["DT"], "Bản sao số của máy CNC cập nhật theo dữ liệu cảm biến.", [1, 2]],
          ["wear", "Tool wear prediction", "problem", ["tool wear"], "Dự đoán độ mòn dao cắt.", [1]],
          ["cnc", "CNC machining", "domain", [], "Gia công CNC.", [1]],
          ["lstm", "LSTM", "model", [], "Mạng hồi quy dự đoán chuỗi thời gian.", [4]],
        ],
        [
          ["paper", "proposes", "dt"],
          ["paper", "addresses", "wear"],
          ["dt", "applied_to", "cnc"],
          ["lstm", "applied_to", "wear"],
          ["dt", "uses", "lstm"],
        ],
      ),
      {
        summary:
          "## Vấn đề\nMáy CNC bị mòn dao làm giảm chất lượng bề mặt chi tiết gia công.\n\n## Phương pháp\nDigital twin kết hợp LSTM dự đoán độ mòn dao từ tín hiệu rung và lực cắt.\n\n## Kết quả\nSai số RMSE giảm 23% so với baseline hồi quy tuyến tính (tr. 6).",
        qa: [{ question: "Dataset nào được dùng?", answer: "Bộ dữ liệu PHM 2010 gồm 315 lần cắt (tr. 5)." }],
      },
    ),
    entry(
      B,
      "Digital Twins in Healthcare",
      graphOf(
        B,
        ["Digital Twin", "Healthcare"],
        "Tổng quan digital twin cho theo dõi bệnh nhân.",
        [
          ["dt2", "Digital Twins", "method", [], "Mô hình số của bệnh nhân.", [2]],
          ["pm", "Patient monitoring", "task", [], "Theo dõi bệnh nhân liên tục.", [3]],
          ["fl", "Federated learning", "method", [], "Học phân tán giữ dữ liệu tại bệnh viện.", [6]],
        ],
        [
          ["paper", "addresses", "pm"],
          ["dt2", "applied_to", "pm"],
          ["fl", "part_of", "dt2"],
        ],
      ),
      { summary: "Bài tổng quan về digital twin trong y tế, nhấn mạnh quyền riêng tư dữ liệu bệnh nhân khi chia sẻ giữa các bệnh viện." },
    ),
    entry(
      C,
      "Sparse Gated Widgets",
      graphOf(
        C,
        ["Few-shot Learning"],
        "SGW đạt 97.3% top-1 trên ToyBench với 50 nhãn.",
        [
          ["sgw", "Sparse Gated Widgets", "method", ["SGW"], "Gating chọn ít đặc trưng.", [1]],
          ["toybench", "ToyBench", "dataset", [], "10 lớp, 5.000 ảnh.", [3]],
          ["l1", "L1 sparsity penalty", "concept", [], "Phạt L1 trên gate.", [2]],
        ],
        [
          ["paper", "proposes", "sgw"],
          ["sgw", "evaluated_on", "toybench"],
          ["sgw", "uses", "l1"],
        ],
      ),
      { summary: "SGW chọn ít đặc trưng nhờ phạt L1 nên học được với rất ít nhãn." },
    ),
    entry(
      D,
      "Traffic Forecasting with LSTM",
      graphOf(
        D,
        ["Time Series"],
        "LSTM dự báo lưu lượng giao thông đô thị.",
        [
          ["lstm", "LSTM", "model", [], "Mạng hồi quy.", [2]],
          ["traffic", "Traffic forecasting", "task", [], "Dự báo lưu lượng xe.", [1]],
        ],
        [
          ["paper", "proposes", "lstm"],
          ["lstm", "applied_to", "traffic"],
        ],
      ),
    ),
    entry(E, "Privacy notes", null, { summary: "Federated learning bảo vệ quyền riêng tư; differential privacy thêm nhiễu vào gradient để che dữ liệu từng người." }),
    entry(F, "Chưa đọc", null),
    ...extra,
  ];
  return { papers, graph: buildLibraryGraph(papers) };
}

describe("Mã bài trong câu trả lời", () => {
  const known = (id: string) => [A, C].includes(id);

  it("đổi [bài …, tr. N] thành nút, giữ chữ xung quanh", () => {
    expect(splitPaperRefs(`Theo [bài ${A}, tr. 5], kết quả tốt.`, known)).toEqual(["Theo ", { ref: { id: A, page: 5 } }, ", kết quả tốt."]);
    expect(splitPaperRefs(`[bài ${A}; bài ${C}, tr. 3–4]`, known)).toEqual([{ ref: { id: A } }, { ref: { id: C, page: 3, endPage: 4 } }]);
    expect(splitPaperRefs(`[${A} và ${C}]`, known)).toEqual([{ ref: { id: A } }, { ref: { id: C } }]);
  });

  it("ngoặc có chữ khác: chỉ đổi mã thành nút; mã lạ và [tr. N] giữ nguyên", () => {
    expect(splitPaperRefs(`[xem bài ${A} để biết thêm]`, known)).toEqual(["[xem ", { ref: { id: A } }, " để biết thêm]"]);
    expect(splitPaperRefs("Mã lạ [bài f-zzzz999999] và [tr. 3].", known)).toEqual(["Mã lạ [bài f-zzzz999999] và [tr. 3]."]);
    expect(splitPaperRefs(`như bài ${C} đã nói`, known)).toEqual(["như ", { ref: { id: C } }, " đã nói"]);
    expect(splitPaperRefs("l-BFGS và [U-Net]", known)).toEqual(["l-BFGS và [U-Net]"]);
    expect(referencedPaperIds(`[bài ${C}] rồi [bài ${A}, tr. 2] và lại ${C}`, known)).toEqual([C, A]);
  });
});

describe("Tìm ngữ cảnh trong thư viện (không tốn token)", () => {
  it("so khớp không dấu, số ít/số nhiều", () => {
    expect(matchWords("các Digital Twins")).toEqual(["cac", "digital", "twin"]);
  });

  it("chọn đúng bài theo khái niệm và chủ đề; lượt đầu kèm danh mục các bài còn lại", () => {
    const lib = sampleLibrary();
    const ctx = buildLibraryContext(lib, "Digital twin được dùng trong sản xuất CNC thế nào?");
    expect(ctx.papers.map((p) => p.id)).toEqual([A, B]);
    expect(ctx.fallback).toBe(false);
    expect(ctx.text).toContain(`## [bài ${A}] Digital Twin for CNC Machining`);
    expect(ctx.text).toContain("Chủ đề: Digital Twin; Smart Manufacturing");
    expect(ctx.text).toContain("- **Digital Twin** (còn gọi: DT) (Phương pháp; tr. 1, 2)");
    expect(ctx.text).toContain("- Digital Twin → áp dụng cho → CNC machining");
    // Tiêu đề Markdown trong bản tóm tắt thành chữ đậm.
    expect(ctx.text).toContain("**Phương pháp**\nDigital twin kết hợp LSTM");
    expect(ctx.text).not.toContain("## Phương pháp");
    // Danh mục: các bài có ghi chú nhưng không được chọn; bài chưa có ghi chú không có mặt.
    const catalog = ctx.text.slice(ctx.text.indexOf("# Danh mục các bài đã đọc"));
    expect(catalog).toContain(`- [bài ${C}] Sparse Gated Widgets — chủ đề: Few-shot Learning — SGW đạt 97.3%`);
    expect(catalog).toContain(`[bài ${E}] Privacy notes — Federated learning bảo vệ quyền riêng tư`);
    expect(ctx.text).not.toContain(F);
    // Số nhiều, không dấu cho cùng kết quả.
    expect(buildLibraryContext(lib, "cac digital twins").papers.map((p) => p.id)).toEqual([A, B]);
  });

  it("alias, mã bài trong câu hỏi, bài chỉ có tóm tắt (chưa có đồ thị)", () => {
    const lib = sampleLibrary();
    expect(buildLibraryContext(lib, "SGW đạt bao nhiêu phần trăm?").papers.map((p) => p.id)).toEqual([C]);
    const privacy = buildLibraryContext(lib, "Differential privacy là gì?");
    expect(privacy.papers.map((p) => p.id)).toEqual([E]);
    expect(privacy.text).toContain("### Tóm tắt đã lưu (trích)\nFederated learning bảo vệ quyền riêng tư");
    const both = buildLibraryContext(lib, `So sánh bài ${C} với bài ${D}`);
    expect(both.papers.map((p) => p.id).sort()).toEqual([C, D].sort());
  });

  it("lan theo quan hệ: bài khác có khái niệm nối với khái niệm trong câu hỏi được cộng điểm", () => {
    const ranked = rankLibraryPapers(sampleLibrary(), "Dự đoán tool wear");
    expect(ranked[0]!.id).toBe(A);
    const d = ranked.find((r) => r.id === D)!;
    const c = ranked.find((r) => r.id === C)!;
    // D dùng LSTM, mà LSTM "áp dụng cho" Tool wear prediction trong bài A.
    expect(d.relevance).toBeGreaterThanOrEqual(3);
    expect(c.relevance).toBe(0);
  });

  it("câu hỏi chung: dùng phần cốt lõi của các bài mở gần đây; hỏi tiếp thì không gửi thêm gì", () => {
    const lib = sampleLibrary();
    const general = buildLibraryContext(lib, "Tổng hợp giúp tôi");
    expect(general.fallback).toBe(true);
    expect(general.papers.map((p) => p.id)).toEqual([A, B, C, D, E]);
    expect(general.text).not.toContain("# Danh mục");
    // Đoạn ít quan trọng (hỏi đáp không liên quan) không được gửi.
    expect(general.text).not.toContain("PHM 2010");
    expect(buildLibraryContext(lib, "Tổng hợp giúp tôi", { followUp: true })).toMatchObject({ papers: [], text: "", fallback: false });
  });

  it("không gửi lại đoạn đã gửi; câu hỏi mới chỉ gửi phần bổ sung", () => {
    const lib = sampleLibrary();
    const question = "Digital twin được dùng trong sản xuất CNC thế nào?";
    const first = buildLibraryContext(lib, question);
    const again = buildLibraryContext(lib, question, { sent: first.sentChunks, followUp: true });
    expect(again.papers.map((p) => p.id)).toEqual([A, B]);
    expect(again.text).toBe("");
    const more = buildLibraryContext(lib, "Dataset PHM 2010 có bao nhiêu lần cắt?", { sent: first.sentChunks, followUp: true });
    expect(more.papers.map((p) => p.id)).toEqual([A]);
    expect(more.text).toContain(`## [bài ${A}] Digital Twin for CNC Machining (bổ sung)`);
    expect(more.text).toContain("**Đáp:** Bộ dữ liệu PHM 2010 gồm 315 lần cắt (tr. 5).");
    expect(more.text).not.toContain("Chủ đề: Digital Twin");
    expect(more.text).not.toContain("# Danh mục");
  });

  it("giữ trong ngân sách ký tự và số bài tối đa", () => {
    const long = Array.from({ length: 60 }, (_, i) => `Đoạn ${i + 1}: digital twin cập nhật trạng thái máy theo dữ liệu cảm biến. ${"Chi tiết kỹ thuật. ".repeat(40)}`).join("\n\n");
    const many = Array.from({ length: 12 }, (_, i) =>
      entry(`z-MANY${String(i).padStart(4, "0")}`, `Digital twin study ${i + 1}`, null, { summary: `Nghiên cứu digital twin số ${i + 1}. ${long}` }),
    );
    const lib = sampleLibrary(many);
    const ctx = buildLibraryContext(lib, "digital twin", { followUp: true });
    expect(ctx.papers.length).toBe(LIBRARY_CONTEXT.maxPapers);
    expect(ctx.text.length).toBeLessThanOrEqual(LIBRARY_CONTEXT.budget * 1.05);
    for (const block of ctx.text.split(/\n(?=## \[bài )/)) expect(block.length).toBeLessThanOrEqual(LIBRARY_CONTEXT.perPaperMax + 500);
  });
});

const ALL: LibraryScope = { kind: "all" };

describe("Hỏi các bài đã đọc với Claude Code giả lập", () => {
  let dataDir: string;
  let library: Library;
  let settings: SettingsStore;
  let chat: ChatService;
  let graphs: GraphService;
  let service: LibraryChatService;
  let paperA: string;
  let paperB: string;

  beforeAll(async () => {
    dataDir = join(tmp, "data");
    settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude() });
    graphs = new GraphService({ library, settings, chat, locateClaude: () => findClaude() });
    service = new LibraryChatService({ dataDir, settings, graphs, chat, locateClaude: () => findClaude() });
    paperA = (await library.addUpload(await pdfVariant("a"), "Toy - 2026 - Sparse Gated Widgets.pdf", "")).id;
    paperB = (await library.addUpload(await pdfVariant("b"), "Other - 2025 - Unrelated Paper.pdf", "")).id;
  });
  beforeEach(async () => {
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
  });

  const transcripts = async () => {
    const dir = await claudeSessionDir(chat.claudeCwd);
    return existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort() : [];
  };
  const fakeSession = async (id: string) => JSON.parse(await readFile(join(chat.claudeCwd, "fake-sessions", `${id}.json`), "utf8")) as { lastPrompt: string };
  const stateFile = async (key = "all") =>
    JSON.parse(await readFile(join(dataDir, "library-chat", `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`), "utf8")) as {
      sessionId?: string;
      sent?: Record<string, string[]>;
      scope?: string;
    };

  it("chưa có bài nào có ghi chú thì báo rõ", async () => {
    await expect(service.runTurn({ question: "SGW là gì?", scope: ALL })).rejects.toThrow(/chưa có ghi chú hay đồ thị/);
    expect((await service.info(ALL)).stats).toEqual({ papers: 2, withNotes: 0, withGraph: 0 });
  });

  it("hỏi, hỏi tiếp (--resume, chỉ gửi phần mới), phiên mất thì gửi lại, bắt đầu lại", async () => {
    expect((await chat.runTurn(paperA, { kind: "summary" })).status).toBe("done");
    await graphs.enqueue(paperA, "notes");
    await graphs.idle();
    expect((await graphs.get(paperA))?.concepts.length).toBeGreaterThan(3);
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
    const before = await transcripts();

    const preview = await service.preview(ALL, "SGW đạt kết quả gì?");
    expect(preview).toMatchObject({ papers: [{ id: paperA, title: "Sparse Gated Widgets", year: "2026" }], fallback: false, followUp: false });
    expect(preview.chars).toBeGreaterThan(200);

    const events: StreamEvent<LibraryTurn>[] = [];
    const first = await service.runTurn({ question: "SGW đạt kết quả gì?", model: "claude-haiku-5-5", scope: ALL }, (e) => events.push(e));
    expect(first).toMatchObject({ status: "done", newSession: true, papers: [{ id: paperA }], model: "claude-haiku-5-5" });
    expect(first.contextChars).toBe(preview.chars);
    const answer = first.answer.map((b) => b.text).join("");
    expect(answer).toContain(`[bài ${paperA}, tr. 2]`);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["turn", "status", "update", "rate-limit", "done"]));

    let [args] = await fakeCalls();
    expect(argOf(args!, "--system-prompt-file")).toMatch(/library-vi\.txt$/);
    expect(argOf(args!, "--model")).toBe("claude-haiku-5-5");
    expect(args).toContain("--session-id");
    expect(args).not.toContain("--resume");
    expect(args).not.toContain("--json-schema");
    expect(args).not.toContain("--no-session-persistence");
    const state = await stateFile();
    const sessionId = state.sessionId!;
    expect(Object.keys(state.sent ?? {})).toEqual([paperA]);
    let prompt = (await fakeSession(sessionId)).lastPrompt;
    expect(prompt).toContain(`## [bài ${paperA}] Sparse Gated Widgets`);
    expect(prompt).toContain("SGW đạt 97.3% top-1");
    expect(prompt.endsWith("Câu hỏi: SGW đạt kết quả gì?")).toBe(true);
    // Bài kia chưa có ghi chú: không có danh mục.
    expect(prompt).not.toContain("# Danh mục");
    expect(await transcripts()).toEqual([...before, `${sessionId}.jsonl`].sort());

    // Hỏi tiếp cùng câu: không gửi lại ghi chú, nối tiếp phiên.
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
    const second = await service.runTurn({ question: "SGW đạt kết quả gì?", scope: ALL });
    expect(second).toMatchObject({ status: "done", papers: [{ id: paperA }], contextChars: 0 });
    expect(second.newSession).toBeUndefined();
    [args] = await fakeCalls();
    expect(argOf(args!, "--resume")).toBe(sessionId);
    prompt = (await fakeSession(sessionId)).lastPrompt;
    expect(prompt).toBe("Câu hỏi: SGW đạt kết quả gì?");
    expect(second.answer.map((b) => b.text).join("")).toContain(`[bài ${paperA}, tr. 2]`);

    const info: LibraryChatInfo = await service.info(ALL);
    expect(info.state.turns).toHaveLength(2);
    expect(info.state).not.toHaveProperty("sent");
    expect(info.stats).toEqual({ papers: 2, withNotes: 1, withGraph: 1 });

    // Phiên Claude Code bị xóa: mở phiên mới, gửi lại ghi chú.
    await rm(join(chat.claudeCwd, "fake-sessions", `${sessionId}.json`));
    await rm(process.env.FAKE_CLAUDE_LOG!, { force: true });
    const third = await service.runTurn({ question: "SGW dùng dataset nào?", scope: ALL });
    expect(third).toMatchObject({ status: "done", newSession: true });
    // Lần nối tiếp phiên cũ thất bại (Claude Code giả thoát trước khi ghi nhật ký), rồi mở phiên mới.
    const calls = await fakeCalls();
    expect(calls.map((a) => (a.includes("--resume") ? "resume" : "new"))).toEqual(["new"]);
    const newId = (await stateFile()).sessionId!;
    expect(newId).not.toBe(sessionId);
    expect((await fakeSession(newId)).lastPrompt).toContain(`## [bài ${paperA}] Sparse Gated Widgets`);
    expect(await transcripts()).not.toContain(`${sessionId}.jsonl`);

    // Cuộc trò chuyện mới: xóa lịch sử và bản ghi phiên.
    await service.reset(ALL);
    expect((await service.info(ALL)).state).toEqual({ version: 1, turns: [] });
    expect(await transcripts()).toEqual(before);
    void paperB;
  });

  it("dừng giữa chừng, không cho hỏi hai câu cùng lúc", async () => {
    const running = service.runTurn({ question: "SLOW: SGW hoạt động thế nào?", scope: ALL });
    await new Promise((r) => setTimeout(r, 400));
    expect(service.isBusy(ALL)).toBe(true);
    await expect(service.runTurn({ question: "SGW?", scope: ALL })).rejects.toMatchObject({ status: 409 });
    expect(service.cancel(ALL)).toBe(true);
    const turn = await running;
    expect(turn.status).toBe("cancelled");
    expect(service.isBusy(ALL)).toBe(false);
    await service.reset(ALL);
  });

  it("mỗi thư mục một cuộc trò chuyện riêng, chỉ dùng bài trong thư mục; đổi tên thư mục giữ lịch sử", async () => {
    await library.createFolder("", "Digital Twin");
    await library.move(paperA, "Digital Twin");
    const folder: LibraryScope = { kind: "folder", path: "Digital Twin" };
    expect((await service.info(folder)).stats).toEqual({ papers: 1, withNotes: 1, withGraph: 1 });
    expect((await service.info({ kind: "unfiled" })).stats).toMatchObject({ papers: 1, withNotes: 0 });
    await expect(service.runTurn({ question: "SGW?", scope: { kind: "unfiled" } })).rejects.toThrow(/chưa có ghi chú hay đồ thị/);

    const turn = await service.runTurn({ question: "SGW đạt kết quả gì?", scope: folder });
    expect(turn).toMatchObject({ status: "done", newSession: true, papers: [{ id: paperA }] });
    expect((await service.info(folder)).state.turns).toHaveLength(1);
    expect((await service.info(ALL)).state.turns).toHaveLength(0);
    expect((await stateFile("folder:digital twin")).scope).toBe("folder:digital twin");

    // Đổi tên thư mục: cuộc trò chuyện đi theo thư mục.
    const renamed = await library.renameFolder("Digital Twin", "Song sinh số");
    expect(renamed).toBe("Song sinh số");
    await service.moveFolder("Digital Twin", renamed);
    const moved: LibraryScope = { kind: "folder", path: "Song sinh số" };
    expect((await service.info(moved)).state.turns).toHaveLength(1);
    expect((await service.info(moved)).stats.papers).toBe(1);
    expect((await service.info(folder)).state.turns).toHaveLength(0);
    await service.reset(moved);
  });
});

describe("API hỏi các bài đã đọc", () => {
  let server: Server;
  let base: string;
  const port = 5990 + Math.floor(Math.random() * 9);
  const headers = { "X-Paper-Reader": "1", "Content-Type": "application/json" };

  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const libDir = join(tmp, "http-library");
    app = createApp({ dataDir: join(tmp, "http-data"), webDir: join(tmp, "web"), port, defaultLibraryDir: async () => libDir, watchLibrary: false });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/library/setup`, { method: "POST", headers, body: "{}" });
    await fetch(`${base}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ autoGraph: false }) });
  });
  afterAll(() => {
    app.close();
    return new Promise<void>((r) => server.close(() => r()));
  });

  const ndjson = async (res: Response) =>
    (await res.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StreamEvent<LibraryTurn>);

  it("xem trước, hỏi (luồng NDJSON), đọc lịch sử và bắt đầu lại qua HTTP", async () => {
    const up = await fetch(`${base}/api/library/upload`, { method: "POST", headers: { "X-Paper-Reader": "1", "X-File-Name": "toy.pdf" }, body: await readFile(FIXTURE_PDF) });
    const { id } = (await up.json()) as { id: string };

    let info = (await (await fetch(`${base}/api/library-chat`)).json()) as LibraryChatInfo;
    expect(info).toMatchObject({ busy: false, state: { turns: [] }, stats: { papers: 1, withNotes: 0 } });
    // Lỗi trước khi bắt đầu trả lời vẫn là JSON (không phải luồng rỗng).
    const early = await fetch(`${base}/api/library-chat`, { method: "POST", headers, body: JSON.stringify({ question: "calibration constant?" }) });
    expect(early.status).toBe(400);
    expect(((await early.json()) as { error: string }).error).toMatch(/chưa có ghi chú hay đồ thị/);
    const empty = await fetch(`${base}/api/library-chat`, { method: "POST", headers, body: JSON.stringify({ question: "  " }) });
    expect(empty.status).toBe(400);

    // Bài có bản tóm tắt (chưa có đồ thị) vẫn hỏi được.
    await ndjson(await fetch(`${base}/api/papers/${id}/chat`, { method: "POST", headers, body: JSON.stringify({ kind: "summary" }) }));
    const preview = (await (
      await fetch(`${base}/api/library-chat/preview`, { method: "POST", headers, body: JSON.stringify({ question: "Secret calibration constant là bao nhiêu?" }) })
    ).json()) as LibraryContextPreview;
    expect(preview.papers.map((p) => p.id)).toEqual([id]);

    const res = await fetch(`${base}/api/library-chat`, { method: "POST", headers, body: JSON.stringify({ question: "Secret calibration constant là bao nhiêu?" }) });
    expect(res.headers.get("content-type")).toContain("ndjson");
    const events = await ndjson(res);
    const done = events.at(-1)!;
    expect(done.type).toBe("done");
    if (done.type === "done") {
      expect(done.turn).toMatchObject({ status: "done", papers: [{ id, title: "toy" }] });
      expect(done.turn.answer.map((b) => b.text).join("")).toContain(`[bài ${id}, tr. 2]`);
    }
    expect((await fetch(`${base}/api/library-chat/live`)).status).toBe(204);

    info = (await (await fetch(`${base}/api/library-chat`)).json()) as LibraryChatInfo;
    expect(info.state.turns).toHaveLength(1);
    expect(info.stats).toMatchObject({ papers: 1, withNotes: 1, withGraph: 0 });
    info = (await (await fetch(`${base}/api/library-chat/reset`, { method: "POST", headers })).json()) as LibraryChatInfo;
    expect(info.state.turns).toEqual([]);
    expect((await fetch(`${base}/api/library-chat/nope`, { method: "POST", headers })).status).toBe(404);
  });
});

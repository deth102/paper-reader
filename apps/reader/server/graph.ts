/*
 * Dựng đồ thị kiến thức cho từng bài (kiểu Graphify) bằng Claude Code, chạy lần lượt trong một hàng đợi.
 * Hai nguồn:
 *  - "notes": từ bản tóm tắt, hỏi đáp và đoạn đánh dấu đã lưu (không gửi PDF, tốn rất ít);
 *  - "pdf": Claude đọc cả bài. Nếu phiên hỏi đáp của bài dùng cùng model và đang rảnh thì rẽ nhánh phiên đó
 *    (--fork-session): dùng lại bài Claude đã đọc (có cache) và không chen vào lịch sử chat. Khác model thì
 *    mở phiên mới gửi kèm PDF (với Haiku đây là cách rẻ nhất).
 * Tự dựng: sau câu trả lời đầu tiên của bài, nếu bài chưa có đồ thị (Cài đặt: autoGraph, graphModel).
 * Đồ thị của thư mục gộp từ đồ thị các bài trong thư mục (gồm thư mục con).
 */
import { randomUUID } from "node:crypto";
import { access, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildGraphPrompt, buildPaperNotesContext, GRAPH_SYSTEM_PROMPT } from "@paper-reader/core/prompts";
import {
  buildLibraryGraph,
  effectiveTopics,
  extractJsonObject,
  GRAPH_JSON_SCHEMA,
  type GraphJobStatus,
  type GraphOverviewResponse,
  type GraphSource,
  type LibraryGraph,
  type LibraryPaperInput,
  type PaperGraph,
  type PaperGraphInfo,
  sanitizePaperGraph,
  uniqueLabels,
} from "../shared/graph.ts";
import { buildGraphView, type GraphView } from "../shared/graphView.ts";
import { annotationsToMarkdown, answerToMarkdown, latestSummary, turnTitle } from "../shared/notes.ts";
import {
  type Annotation,
  type AnnotationsFile,
  type ChatState,
  type DocMode,
  inScope,
  type LibraryScope,
  MAX_PDF_BYTES,
  MODEL_RE,
  type PaperRecord,
  sameModel,
} from "../shared/types.ts";
import type { ChatService } from "./chat.ts";
import { classifyError, isMissingSession } from "./chat.ts";
import { type ClaudeCommand, deleteClaudeSession, runClaudeTurn, type RunTurnResult } from "./claudeCli.ts";
import { detectCommunities } from "./communities.ts";
import { RequestError } from "./errors.ts";
import type { Library, StoredPaper } from "./library.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, writeJson } from "./storage.ts";

/** Giới hạn ghi chú gửi kèm khi dựng từ ghi chú (ký tự), để lượt này luôn rẻ. */
const NOTES_LIMIT = { summary: 12_000, answer: 2_500, qaTotal: 24_000, highlights: 8_000 };
/** Số khái niệm có sẵn tối đa gửi kèm làm "từ vựng" của thư viện. */
const VOCAB_CONCEPTS = 300;

export interface GraphServiceDeps {
  library: Library;
  settings: SettingsStore;
  chat: ChatService;
  locateClaude: () => Promise<ClaudeCommand | null>;
}

interface Job {
  paperId: string;
  source: GraphSource;
  model?: string;
  /** Tự dựng sau câu trả lời đầu tiên (không phải do bạn bấm). */
  auto?: boolean;
}

export interface PaperNotes {
  summary?: string;
  qa: { question: string; answer: string }[];
  highlights: string;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…(đã rút gọn)` : text;
}

/** Ghi chú đã lưu của một bài: bản tóm tắt mới nhất, các lượt hỏi đáp khác, đoạn đánh dấu. */
export function collectNotes(state: ChatState, annotations: readonly Annotation[]): PaperNotes {
  const done = state.turns.filter((t) => t.status === "done" && t.answer.length > 0);
  const summaryTurn = latestSummary(state.turns);
  const qa: PaperNotes["qa"] = [];
  for (const turn of done) {
    if (turn === summaryTurn) continue;
    const question = [turnTitle(turn), turn.selection ? `«${turn.selection.text.replace(/\s+/g, " ").slice(0, 400)}»` : ""].filter(Boolean).join(" ");
    qa.push({ question, answer: answerToMarkdown(turn.answer, turn.docMode) });
  }
  const marked = annotations.filter((a) => a.type !== "ink" || a.note.trim());
  return {
    summary: summaryTurn ? answerToMarkdown(summaryTurn.answer, summaryTurn.docMode) : undefined,
    qa,
    highlights: marked.length ? annotationsToMarkdown(marked, 4) : "",
  };
}

export function hasNotes(notes: PaperNotes): boolean {
  return Boolean(notes.summary?.trim() || notes.qa.length || notes.highlights.trim());
}

export class GraphService {
  readonly #deps: GraphServiceDeps;
  readonly #queue: Job[] = [];
  readonly #errors = new Map<string, { source: GraphSource; message: string }>();
  readonly #listeners = new Set<(paperId: string) => void>();
  #running: (Job & { controller: AbortController }) | null = null;
  #pump: Promise<void> | null = null;

  constructor(deps: GraphServiceDeps) {
    this.#deps = deps;
  }

  /** Báo khi đồ thị hoặc trạng thái dựng đồ thị của một bài thay đổi. */
  onChange(listener: (paperId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(paperId: string): void {
    for (const l of this.#listeners) {
      try {
        l(paperId);
      } catch {
        // Bỏ qua lỗi của bên nghe.
      }
    }
  }

  #graphPath(paperId: string): string {
    return join(this.#deps.library.paperDir(paperId), "graph.json");
  }

  async get(paperId: string): Promise<PaperGraph | null> {
    const graph = await readJson<PaperGraph | null>(this.#graphPath(paperId), null);
    return graph && graph.version === 1 && Array.isArray(graph.concepts) ? graph : null;
  }

  async notes(paperId: string): Promise<PaperNotes> {
    const [state, annotations] = await Promise.all([
      readJson<ChatState>(this.#deps.library.chatPath(paperId), { version: 1, turns: [] }),
      readJson<AnnotationsFile>(this.#deps.library.annotationsPath(paperId), { version: 1, items: [] }),
    ]);
    return collectNotes(state, annotations.items);
  }

  job(paperId: string): GraphJobStatus {
    if (this.#running?.paperId === paperId) return { state: "running", source: this.#running.source };
    const queued = this.#queue.find((j) => j.paperId === paperId);
    if (queued) return { state: "queued", source: queued.source };
    const error = this.#errors.get(paperId);
    if (error) return { state: "error", source: error.source, message: error.message };
    return { state: "idle" };
  }

  async info(paperId: string): Promise<PaperGraphInfo> {
    const [graph, notes, state, all] = await Promise.all([
      this.get(paperId),
      this.notes(paperId),
      readJson<ChatState>(this.#deps.library.chatPath(paperId), { version: 1, turns: [] }),
      this.libraryGraph(),
    ]);
    return {
      graph,
      job: this.job(paperId),
      hasNotes: hasNotes(notes),
      hasSession: Boolean(state.sessionId),
      knownTopics: all.topics.map((t) => t.label),
    };
  }

  /** Các bài trong phạm vi (cả thư viện, bài chưa xếp thư mục, hoặc một thư mục gồm cả thư mục con). */
  papersIn(scope: LibraryScope = { kind: "all" }): PaperRecord[] {
    return this.#deps.library.list().filter((p) => inScope(p.folder, scope));
  }

  /** Đồ thị gộp từ đồ thị từng bài trong phạm vi (mặc định cả thư viện). */
  async libraryGraph(scope: LibraryScope = { kind: "all" }): Promise<LibraryGraph> {
    const inputs: LibraryPaperInput[] = await Promise.all(
      this.papersIn(scope).map(async (p) => ({ id: p.id, title: p.title, authors: p.authors, year: p.year, folder: p.folder, graph: await this.get(p.id) })),
    );
    return buildLibraryGraph(inputs);
  }

  /** Điểm và đường nối để vẽ: đồ thị của một thư mục (gộp các bài), hoặc đồ thị nhỏ của một bài. */
  async view(target: { scope: LibraryScope } | { paperId: string }, sharedOnly: boolean | "auto" = "auto"): Promise<GraphView> {
    let lib: LibraryGraph;
    if ("paperId" in target) {
      const paper = await this.#deps.library.get(target.paperId);
      if (!paper) throw new RequestError("Không tìm thấy bài báo.", 404);
      lib = buildLibraryGraph([{ id: paper.id, title: paper.title, authors: paper.authors, year: paper.year, folder: paper.folder, graph: await this.get(paper.id) }]);
      sharedOnly = false;
    } else {
      lib = await this.libraryGraph(target.scope);
    }
    const { communities, nodeCommunity } = detectCommunities(lib);
    return buildGraphView(lib, {
      sharedOnly,
      community: (id) => nodeCommunity.get(id),
      communities: communities.map((c) => ({ id: c.id, label: c.label, size: c.paperIds.length + c.conceptKeys.length })),
    });
  }

  async overview(scope: LibraryScope = { kind: "all" }): Promise<GraphOverviewResponse> {
    const graph = await this.libraryGraph(scope);
    const candidates = await this.candidates(graph);
    const running = this.#running ? graph.papers.find((p) => p.id === this.#running!.paperId) : undefined;
    return {
      papers: graph.papers.length,
      papersWithGraph: graph.papers.filter((p) => p.graph).length,
      concepts: graph.concepts.length,
      topics: graph.topics.map((t) => ({ label: t.label, papers: t.paperIds.length })),
      candidates: candidates.length,
      ...(running && this.#running ? { running: { paperId: running.id, title: running.title, source: this.#running.source } } : {}),
      queued: this.#queue.length,
    };
  }

  /** Bài đã có tóm tắt hoặc hỏi đáp nhưng chưa có đồ thị (dựng hàng loạt từ ghi chú). */
  async candidates(graph?: LibraryGraph): Promise<string[]> {
    const lib = graph ?? (await this.libraryGraph());
    const ids: string[] = [];
    for (const p of lib.papers) {
      if (p.graph) continue;
      const state = await readJson<ChatState>(this.#deps.library.chatPath(p.id), { version: 1, turns: [] });
      if (state.turns.some((t) => t.status === "done" && t.answer.length > 0)) ids.push(p.id);
    }
    return ids;
  }

  /** Đưa một bài vào hàng đợi dựng đồ thị. */
  async enqueue(paperId: string, source: GraphSource, model?: string, auto = false): Promise<GraphJobStatus> {
    const paper = await this.#deps.library.get(paperId);
    if (!paper || paper.missing) throw new RequestError("Không tìm thấy bài báo.", 404);
    if (source === "notes" && !hasNotes(await this.notes(paperId))) {
      throw new RequestError("Bài này chưa có tóm tắt, hỏi đáp hay đoạn đánh dấu nào. Hãy chọn \"Đọc cả bài\".");
    }
    const cleanModel = typeof model === "string" && (model === "" || MODEL_RE.test(model)) ? model : undefined;
    this.#errors.delete(paperId);
    const existing = this.#queue.find((j) => j.paperId === paperId);
    if (existing) Object.assign(existing, { source, model: cleanModel, auto });
    else if (this.#running?.paperId !== paperId) this.#queue.push({ paperId, source, model: cleanModel, auto });
    this.#emit(paperId);
    this.#start();
    return this.job(paperId);
  }

  /**
   * Tự dựng đồ thị nhỏ của bài (gọi sau mỗi câu trả lời thành công). Chỉ chạy khi Cài đặt bật, bài chưa có
   * đồ thị và chưa có việc dựng nào đang chờ, đang chạy hay vừa lỗi (lỗi thì chờ bạn bấm "Thử lại").
   */
  async autoBuild(paperId: string): Promise<boolean> {
    const config = await this.#deps.settings.get();
    if (!config.autoGraph) return false;
    if (this.job(paperId).state !== "idle") return false;
    if (await this.get(paperId)) return false;
    await this.enqueue(paperId, "pdf", config.graphModel || config.model, true);
    return true;
  }

  /** Dựng đồ thị từ ghi chú cho mọi bài (trong phạm vi) đã tóm tắt/hỏi đáp mà chưa có đồ thị. */
  async enqueueCandidates(model?: string, scope: LibraryScope = { kind: "all" }): Promise<number> {
    const ids = await this.candidates(await this.libraryGraph(scope));
    for (const id of ids) await this.enqueue(id, "notes", model).catch(() => {});
    return ids.length;
  }

  /** Hủy việc đang chạy và xóa hàng đợi. */
  cancel(): void {
    const ids = this.#queue.map((j) => j.paperId);
    this.#queue.length = 0;
    for (const id of ids) this.#emit(id);
    this.#running?.controller.abort();
  }

  /** Hủy việc dựng đồ thị của một bài (đang chờ hoặc đang chạy). */
  cancelPaper(paperId: string): void {
    const before = this.#queue.length;
    this.#queue.splice(0, this.#queue.length, ...this.#queue.filter((j) => j.paperId !== paperId));
    if (this.#queue.length !== before) this.#emit(paperId);
    if (this.#running?.paperId === paperId) this.#running.controller.abort();
  }

  /** Chờ hàng đợi chạy xong (dùng trong test). */
  async idle(): Promise<void> {
    while (this.#pump) await this.#pump;
  }

  #start(): void {
    if (this.#pump) return;
    this.#pump = (async () => {
      try {
        while (this.#queue.length) {
          const job = this.#queue.shift()!;
          const controller = new AbortController();
          this.#running = { ...job, controller };
          this.#emit(job.paperId);
          try {
            await this.#build(job, controller.signal);
            this.#errors.delete(job.paperId);
          } catch (error) {
            if (!controller.signal.aborted) this.#errors.set(job.paperId, { source: job.source, message: (error as Error).message });
          } finally {
            this.#running = null;
            this.#emit(job.paperId);
          }
        }
      } finally {
        this.#pump = null;
      }
    })();
  }

  /** Tên chủ đề và khái niệm đã có (trừ chính bài này), để Claude dùng lại đúng tên. */
  async #vocabulary(paperId: string): Promise<{ topics: string[]; concepts: string[] }> {
    const graph = await this.libraryGraph();
    const others = graph.concepts.filter((c) => c.occurrences.some((o) => o.paperId !== paperId));
    return {
      topics: graph.topics.filter((t) => t.paperIds.some((id) => id !== paperId)).map((t) => t.label),
      concepts: others.slice(0, VOCAB_CONCEPTS).map((c) => c.label),
    };
  }

  async #build(job: Job, signal: AbortSignal): Promise<void> {
    const { library, settings, chat } = this.#deps;
    const paper = await library.get(job.paperId);
    if (!paper || paper.missing) throw new Error("Bài báo không còn trong thư viện.");
    const claude = await this.#deps.locateClaude();
    if (!claude) throw new Error("Không tìm thấy Claude Code trên máy.");
    const config = await settings.get();
    const model = (job.model ?? config.model) || undefined;
    const vocab = await this.#vocabulary(job.paperId);
    const state = await readJson<ChatState>(library.chatPath(job.paperId), { version: 1, turns: [] });

    let run: RunTurnResult;
    if (job.source === "notes") {
      const notes = await this.notes(job.paperId);
      if (!hasNotes(notes)) throw new Error("Bài này chưa có tóm tắt, hỏi đáp hay đoạn đánh dấu nào.");
      let qaBudget = NOTES_LIMIT.qaTotal;
      const qa = notes.qa
        .map((t) => ({ question: t.question, answer: clip(t.answer, NOTES_LIMIT.answer) }))
        .filter((t) => (qaBudget -= t.question.length + t.answer.length) > 0);
      const context = buildPaperNotesContext({
        title: paper.title,
        authors: paper.authors,
        year: paper.year,
        summary: notes.summary ? clip(notes.summary, NOTES_LIMIT.summary) : undefined,
        qa,
        highlights: clip(notes.highlights, NOTES_LIMIT.highlights),
      });
      run = await this.#run(claude, {
        sessionId: randomUUID(),
        resume: false,
        systemPromptFile: await chat.promptFile("graph", GRAPH_SYSTEM_PROMPT),
        content: [
          { type: "text", text: context },
          { type: "text", text: buildGraphPrompt(vocab, "notes") },
        ],
        model,
        signal,
      });
    } else {
      const systemPromptFile = await chat.systemPromptFile(config.language);
      const prompt = { type: "text", text: buildGraphPrompt(vocab, "pdf") };
      // Phiên PDF của bài quá lớn không thật sự chứa bài (Claude Code đã bỏ file): không rẽ nhánh phiên đó.
      // Chỉ rẽ nhánh khi phiên hỏi đáp đang rảnh và dùng cùng model (khác model thì không dùng được cache,
      // gửi lại cả cuộc trò chuyện còn tốn hơn mở phiên mới chỉ với PDF).
      const lastModel = [...state.turns].reverse().find((t) => t.status === "done" && t.model)?.model;
      const sameAsChat = !model || sameModel(lastModel, model);
      const usable =
        state.sessionId && sameAsChat && !chat.isBusy(job.paperId) && !((state.docMode ?? "pdf") === "pdf" && paper.size > MAX_PDF_BYTES)
          ? state.sessionId
          : undefined;
      run = usable
        ? await this.#run(claude, { sessionId: usable, resume: true, fork: true, systemPromptFile, content: [prompt], model, signal })
        : await this.#freshPdfRun(claude, paper, systemPromptFile, prompt, model, signal);
      if (usable && !run.cancelled && isMissingSession(run)) {
        run = await this.#freshPdfRun(claude, paper, systemPromptFile, prompt, model, signal);
      }
    }

    if (run.cancelled) throw new Error("Đã hủy.");
    if (!run.result || run.result.isError) throw new Error(classifyError(run).message);
    const text = run.blocks.map((b) => b.text).join("\n");
    const raw = run.result.structuredOutput ?? extractJsonObject(text);
    const graph = sanitizePaperGraph(raw, { paperId: job.paperId, source: job.source, model: run.model ?? model });
    const previous = await this.get(job.paperId);
    if (previous?.userTopics) graph.userTopics = previous.userTopics;
    await writeJson(this.#graphPath(job.paperId), graph);
    // Tên bài, tác giả, năm Claude đọc được: thay cho tên file (tên bạn tự sửa thì giữ nguyên).
    if (graph.metadata && job.source === "pdf") await library.setMetadata(job.paperId, graph.metadata, "ai");
    else if (graph.metadata) await library.setMetadata(job.paperId, { authors: graph.metadata.authors, year: graph.metadata.year }, "pdf");
    await library.updateStats(job.paperId, { concepts: graph.concepts.length, oneLiner: graph.oneLiner });
  }

  /** Mở phiên tạm gửi kèm bài báo (bài chưa có phiên hỏi đáp). */
  async #freshPdfRun(
    claude: ClaudeCommand,
    paper: StoredPaper,
    systemPromptFile: string,
    prompt: { type: string; text: string },
    model: string | undefined,
    signal: AbortSignal,
  ): Promise<RunTurnResult> {
    const { chat, library } = this.#deps;
    let docMode: DocMode = "pdf";
    if (paper.size > MAX_PDF_BYTES) {
      const dir = library.paperDir(paper.id);
      const hasText = await access(join(dir, "text-pages.json")).then(() => true, () => false);
      if (!hasText) {
        throw new Error("Bài quá lớn để gửi nguyên file. Hãy hỏi Claude một câu về bài này trước (để phần mềm trích chữ và chụp ảnh các trang), hoặc dựng từ ghi chú.");
      }
      docMode = (await chat.pageImages.list(paper.id)).pages.length ? "pages" : "text";
    }
    const content = [...(await chat.documentContent(paper, docMode)), prompt];
    return this.#run(claude, { sessionId: randomUUID(), resume: false, systemPromptFile, content, model, signal });
  }

  async #run(
    claude: ClaudeCommand,
    options: { sessionId: string; resume: boolean; fork?: boolean; systemPromptFile: string; content: unknown[]; model?: string; signal: AbortSignal },
  ): Promise<RunTurnResult> {
    const { chat } = this.#deps;
    await mkdir(chat.claudeCwd, { recursive: true });
    const run = await runClaudeTurn({
      claude,
      cwd: chat.claudeCwd,
      sessionId: options.sessionId,
      resume: options.resume,
      forkSession: options.fork,
      noSessionPersistence: true,
      jsonSchema: GRAPH_JSON_SCHEMA,
      systemPromptFile: options.systemPromptFile,
      model: options.model,
      // Trích khái niệm không cần suy nghĩ sâu: tiết kiệm hạn mức.
      effort: "low",
      content: options.content,
      signal: options.signal,
      onEvent: (event) => {
        if (event.type === "rate-limit") chat.lastRateLimit = event.rateLimit;
      },
    });
    // Phòng khi Claude Code vẫn ghi bản ghi phiên tạm: xóa đi. Phiên hỏi đáp gốc (khi rẽ nhánh) không bao giờ bị xóa.
    const temp = new Set<string>();
    if (!options.resume) temp.add(options.sessionId);
    if (run.sessionId && run.sessionId !== options.sessionId) temp.add(run.sessionId);
    for (const id of temp) await deleteClaudeSession(chat.claudeCwd, id);
    return run;
  }

  /**
   * Sửa chủ đề của bài (gom bài vào "cây lớn" theo ý bạn).
   * `null` = dùng lại chủ đề AI đề xuất; danh sách rỗng = bài không thuộc chủ đề nào.
   */
  async setTopics(paperId: string, topics: unknown): Promise<PaperGraph> {
    const graph = await this.get(paperId);
    if (!graph) throw new RequestError("Bài này chưa có đồ thị.", 404);
    if (topics === null) delete graph.userTopics;
    else if (Array.isArray(topics)) graph.userTopics = uniqueLabels(topics.filter((t): t is string => typeof t === "string"), 6);
    else throw new RequestError("Danh sách chủ đề không hợp lệ.");
    await writeJson(this.#graphPath(paperId), graph);
    this.#emit(paperId);
    return graph;
  }

  async remove(paperId: string): Promise<void> {
    this.cancelPaper(paperId);
    this.#errors.delete(paperId);
    await rm(this.#graphPath(paperId), { force: true });
    await this.#deps.library.updateStats(paperId, { concepts: undefined, oneLiner: undefined });
    this.#emit(paperId);
  }

  /** Chủ đề đang dùng của một bài (để hiển thị). */
  static topicsOf(graph: PaperGraph): string[] {
    return effectiveTopics(graph);
  }
}

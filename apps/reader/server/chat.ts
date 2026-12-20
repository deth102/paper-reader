/*
 * Trợ lý AI cho từng bài báo: dựng prompt, gọi Claude Code, lưu lịch sử
 * và đẩy câu trả lời về giao diện trong lúc Claude đang viết.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildAnnotationsPrompt,
  buildAskPrompt,
  buildExplainPrompt,
  buildSystemPrompt,
  buildSummaryPrompt,
} from "@paper-reader/core/prompts";
import {
  ANNOTATION_TYPE_LABELS,
  type AnswerBlock,
  type ChatState,
  type ChatTurn,
  type DocMode,
  type ErrorKind,
  type ExplainMode,
  type RateLimitInfo,
  type Rect,
  type StreamEvent,
  type SummaryDetail,
  type TurnKind,
  type TurnRequest,
  formatMegabytes,
  MAX_PDF_BYTES,
  MODEL_RE,
} from "../shared/types.ts";
import { type ClaudeCommand, deleteClaudeSession, runClaudeTurn, type RunTurnResult } from "./claudeCli.ts";
import { RequestError } from "./errors.ts";
import type { Library, StoredPaper } from "./library.ts";
import { PageImageStore } from "./pageImages.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, writeJson } from "./storage.ts";

function pdfTooLarge(bytes: number): RequestError {
  return Object.assign(
    new RequestError(
      `PDF nặng ${formatMegabytes(bytes)}, vượt mức khoảng ${formatMegabytes(MAX_PDF_BYTES)} mà Claude Code gửi được. Hãy thử lại với chữ + ảnh các trang (Claude đọc chữ trích từ PDF và xem ảnh chụp từng trang).`,
    ),
    { errorKind: "pdf" as ErrorKind },
  );
}

export { RequestError };

const KINDS: readonly TurnKind[] = ["summary", "ask", "explain", "annotations"];
const MODES: readonly ExplainMode[] = ["explain", "translate-explain", "math"];

function str(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

function validRects(value: unknown): Rect[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rects: Rect[] = [];
  for (const r of value.slice(0, 500)) {
    const { x, y, w, h } = (r ?? {}) as Record<string, unknown>;
    if ([x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n))) {
      rects.push({ x: x as number, y: y as number, w: w as number, h: h as number });
    }
  }
  return rects;
}

/** Kiểm tra dữ liệu giao diện gửi lên. */
export function parseTurnRequest(body: unknown): TurnRequest {
  const raw = (body ?? {}) as Record<string, unknown>;
  const kind = raw.kind as TurnKind;
  if (!KINDS.includes(kind)) throw new RequestError("Loại yêu cầu không hợp lệ.");
  const req: TurnRequest = { kind };
  if (kind === "explain") {
    req.mode = MODES.includes(raw.mode as ExplainMode) ? (raw.mode as ExplainMode) : "explain";
  }
  const question = str(raw.question, 20_000)?.trim();
  if (question) req.question = question;
  if (raw.selection && typeof raw.selection === "object") {
    const sel = raw.selection as Record<string, unknown>;
    const text = str(sel.text, 20_000)?.trim();
    const page = Number(sel.page);
    if (text && Number.isInteger(page) && page >= 1 && page <= 100_000) {
      req.selection = { text, page, rects: validRects(sel.rects) };
    }
  }
  if (Array.isArray(raw.annotations)) {
    req.annotations = raw.annotations.slice(0, 1000).flatMap((a) => {
      const item = (a ?? {}) as Record<string, unknown>;
      const page = Number(item.page);
      const type = item.type as keyof typeof ANNOTATION_TYPE_LABELS;
      if (!Number.isInteger(page) || !(type in ANNOTATION_TYPE_LABELS)) return [];
      return [{ page, type, color: str(item.color, 40) ?? "", text: str(item.text, 5000), note: str(item.note, 20_000) }];
    });
  }
  if (Array.isArray(raw.textPages)) {
    const pages = raw.textPages.slice(0, 5000).map((p) => str(p, 200_000) ?? "");
    const total = pages.reduce((n, p) => n + p.length, 0);
    if (total > 8_000_000) throw new RequestError("Bài báo quá dài để gửi ở chế độ văn bản.");
    req.textPages = pages;
    if (raw.pageImages === true) req.pageImages = true;
  }
  if (typeof raw.model === "string" && (raw.model === "" || MODEL_RE.test(raw.model))) req.model = raw.model;
  if (kind === "ask" && !req.question) throw new RequestError("Chưa có câu hỏi.");
  if (kind === "explain" && !req.selection) throw new RequestError("Chưa chọn đoạn nào để giải thích.");
  if (kind === "annotations" && !req.annotations?.length) throw new RequestError("Chưa có chú thích nào.");
  return req;
}

/** Claude Code coi tin nhắn bắt đầu bằng "/" là lệnh; thêm tiền tố để luôn là câu hỏi. */
export function guardSlashCommand(prompt: string): string {
  return /^\s*\//.test(prompt) ? `Câu hỏi: ${prompt.trim()}` : prompt;
}

export function buildPrompt(req: TurnRequest, summaryDetail: SummaryDetail = "short"): string {
  const selection = req.selection ? { text: req.selection.text, pageIndex: req.selection.page - 1 } : undefined;
  let prompt: string;
  switch (req.kind) {
    case "summary":
      prompt = buildSummaryPrompt(summaryDetail);
      break;
    case "explain":
      prompt = buildExplainPrompt(selection!, req.mode ?? "explain");
      break;
    case "ask":
      prompt = buildAskPrompt(req.question ?? "", selection);
      break;
    case "annotations":
      prompt = buildAnnotationsPrompt(
        (req.annotations ?? []).map((a) => ({
          page: a.page,
          label: a.type === "highlight" && a.color ? `bôi màu ${a.color}` : ANNOTATION_TYPE_LABELS[a.type].toLowerCase(),
          text: a.text,
          note: a.note,
        })),
        req.question,
      );
      break;
  }
  return guardSlashCommand(prompt);
}

function resetTime(text: string): string | undefined {
  const match = /\|(\d{10})\b/.exec(text) ?? /resets?\D{0,20}(\d{10})\b/i.exec(text);
  if (!match) return undefined;
  return new Date(Number(match[1]) * 1000).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

/** Đổi lỗi của Claude Code thành thông báo tiếng Việt dễ hiểu. */
export function classifyError(run: Pick<RunTurnResult, "result" | "stderr" | "spawnError" | "exitCode">): {
  kind: ErrorKind;
  message: string;
} {
  if (run.spawnError) {
    return {
      kind: "claude-missing",
      message: `Không chạy được Claude Code (${run.spawnError}). Kiểm tra đường dẫn tới chương trình claude trong Cài đặt.`,
    };
  }
  const text = [run.result?.resultText, run.stderr].filter(Boolean).join("\n");
  if (/usage limit|limit reached|out of (extra )?usage|rate[_ ]limit|weekly limit|5-hour limit/i.test(text)) {
    const when = resetTime(text);
    return {
      kind: "limit",
      message: `Đã dùng hết hạn mức của gói Claude${when ? `; hạn mức được làm mới lúc ${when}` : ""}. Bạn có thể đổi sang model nhẹ hơn (Sonnet, Haiku) trong Cài đặt.`,
    };
  }
  if (/not logged in|please run \/login|invalid api key|authentication|oauth token|unauthorized|\b401\b/i.test(text)) {
    return {
      kind: "auth",
      message:
        "Claude Code chưa đăng nhập hoặc phiên đăng nhập đã hết hạn. Mở Claude Code (trong VS Code hoặc gõ `claude` trong terminal) và đăng nhập lại bằng tài khoản Claude của bạn.",
    };
  }
  if (/prompt is too long|context (length|window)|too many tokens|exceeds? .*context/i.test(text)) {
    return {
      kind: "too-long",
      message: "Bài báo quá dài so với giới hạn của model. Thử lại chỉ với phần chữ, hoặc bắt đầu cuộc trò chuyện mới.",
    };
  }
  if (/\bpdf\b|document/i.test(text) && /invalid|could not|unable|too large|exceed|password|encrypt|process|parse|corrupt/i.test(text)) {
    return {
      kind: "pdf",
      message: "Claude không đọc được file PDF này (file scan, bị mã hóa hoặc quá lớn). Bạn có thể thử lại với chữ + ảnh các trang.",
    };
  }
  const detail = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" · ")
    .slice(0, 400);
  return {
    kind: "other",
    message: detail ? `Claude Code báo lỗi: ${detail}` : `Claude Code dừng bất thường (mã thoát ${run.exitCode ?? "?"}).`,
  };
}

export function isMissingSession(run: RunTurnResult): boolean {
  const text = `${run.result?.resultText ?? ""}\n${run.stderr}`;
  return /no conversation found|session .*not found|could not find session/i.test(text);
}

type Listener = (event: StreamEvent) => void;

interface LiveTurn {
  turn: ChatTurn;
  status: Extract<StreamEvent, { type: "status" }>["status"];
  controller: AbortController;
  listeners: Set<Listener>;
}

export interface ChatServiceDeps {
  dataDir: string;
  library: Library;
  settings: SettingsStore;
  locateClaude: () => Promise<ClaudeCommand | null>;
  /** Đọc nội dung PDF gửi cho Claude (mặc định: đọc nguyên file). */
  readPdf?: (paperId: string) => Promise<Buffer | null>;
}

export class ChatService {
  readonly #deps: ChatServiceDeps;
  readonly #live = new Map<string, LiveTurn>();
  readonly claudeCwd: string;
  /** Ảnh chụp các trang cho chế độ "chữ + ảnh trang". */
  readonly pageImages: PageImageStore;
  lastRateLimit: RateLimitInfo | undefined;

  constructor(deps: ChatServiceDeps) {
    this.#deps = deps;
    this.claudeCwd = join(deps.dataDir, "claude-workdir");
    this.pageImages = new PageImageStore((id) => deps.library.paperDir(id));
  }

  async getState(paperId: string): Promise<ChatState> {
    const state = await readJson<ChatState>(this.#deps.library.chatPath(paperId), { version: 1, turns: [] });
    const live = this.#live.get(paperId);
    for (const turn of state.turns) {
      if (turn.status !== "pending") continue;
      if (live?.turn.id === turn.id) Object.assign(turn, live.turn);
      else {
        // Lượt bị gián đoạn (ví dụ phần mềm bị tắt giữa chừng).
        turn.status = "error";
        turn.error = { kind: "cancelled", message: "Lượt này bị gián đoạn." };
      }
    }
    return state;
  }

  isBusy(paperId: string): boolean {
    return this.#live.has(paperId);
  }

  /** Theo dõi lượt đang chạy (ví dụ sau khi tải lại trang). Trả về false nếu không có. */
  subscribe(paperId: string, listener: Listener): (() => void) | null {
    const live = this.#live.get(paperId);
    if (!live) return null;
    listener({ type: "turn", turn: live.turn });
    listener({ type: "status", status: live.status });
    if (live.turn.answer.length) listener({ type: "update", answer: live.turn.answer });
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }

  cancel(paperId: string): boolean {
    const live = this.#live.get(paperId);
    if (!live) return false;
    live.controller.abort();
    return true;
  }

  async reset(paperId: string): Promise<ChatState> {
    if (this.#live.has(paperId)) throw new RequestError("Đang có câu trả lời chạy dở; hãy dừng nó trước.", 409);
    await this.discardSession(paperId);
    const state: ChatState = { version: 1, turns: [] };
    await writeJson(this.#deps.library.chatPath(paperId), state);
    return state;
  }

  /** Xóa bản ghi phiên Claude Code của bài (khi bắt đầu lại hoặc khi xóa bài khỏi phần mềm). */
  async discardSession(paperId: string): Promise<void> {
    const state = await readJson<ChatState | null>(this.#deps.library.chatPath(paperId), null);
    await deleteClaudeSession(this.claudeCwd, state?.sessionId);
  }

  /** File system prompt của trợ lý đọc bài (theo ngôn ngữ trả lời). */
  systemPromptFile(language: Parameters<typeof buildSystemPrompt>[0]): Promise<string> {
    return this.promptFile(`system-${language}`, buildSystemPrompt(language));
  }

  /** Ghi một system prompt ra file (chỉ ghi khi nội dung đổi) và trả về đường dẫn. */
  async promptFile(name: string, content: string): Promise<string> {
    const dir = join(this.#deps.dataDir, "prompts");
    const path = join(dir, `${name}.txt`);
    let current: string | null = null;
    try {
      current = await readFile(path, "utf8");
    } catch {
      // Chưa có file.
    }
    if (current !== content) {
      await mkdir(dir, { recursive: true });
      await writeFile(path, content, "utf8");
    }
    return path;
  }

  /** Các khối nội dung đưa bài báo cho Claude ở đầu phiên mới. */
  async documentContent(paper: StoredPaper, docMode: DocMode, textPages?: string[]): Promise<unknown[]> {
    const title = [paper.title, paper.authors, paper.year].filter(Boolean).join(" — ").slice(0, 500);
    if (docMode === "text" || docMode === "pages") {
      const pagesPath = join(this.#deps.library.paperDir(paper.id), "text-pages.json");
      let pages = textPages;
      if (pages) await writeJson(pagesPath, pages);
      else pages = await readJson<string[] | null>(pagesPath, null) ?? undefined;
      if (!pages?.length) throw new RequestError("Thiếu nội dung chữ của bài báo cho chế độ văn bản.");
      const document = {
        type: "document",
        // Mỗi trang là một content block: trích dẫn trả về chỉ số block = trang - 1.
        source: {
          type: "content",
          content: pages.map((text, i) => ({ type: "text", text: text.trim() || `(Trang ${i + 1} không có chữ)` })),
        },
        title,
        citations: { enabled: true },
      };
      if (docMode === "text") return [document];
      const images = await this.pageImages.load(paper.id, pages.length);
      if (!images.length) throw new RequestError("Chưa có ảnh chụp các trang của bài báo. Hãy thử lại.");
      const last = images[images.length - 1]!.page;
      const intro =
        "Ảnh chụp các trang của bài báo ở trên (để xem hình vẽ, biểu đồ, bảng và công thức); trước mỗi ảnh có ghi số trang." +
        (last < pages.length ? ` Chỉ có ảnh tới trang ${last}; các trang sau chỉ có phần chữ.` : "");
      return [
        document,
        { type: "text", text: intro },
        ...images.flatMap(({ page, data }) => [
          { type: "text", text: `Ảnh trang ${page}:` },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: data.toString("base64") } },
        ]),
      ];
    }
    const bytes = await (this.#deps.readPdf ?? ((id: string) => this.#deps.library.readPdf(id)))(paper.id);
    if (!bytes) throw new RequestError("Không đọc được file PDF của bài báo (file đã bị xóa hoặc đổi chỗ?).", 404);
    if (bytes.length > MAX_PDF_BYTES) throw pdfTooLarge(bytes.length);
    return [
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") },
        title,
        citations: { enabled: true },
      },
    ];
  }

  /**
   * Chạy một lượt hỏi đáp. `listener` nhận các sự kiện để đẩy về giao diện.
   * Trả về lượt đã hoàn tất (kể cả khi lỗi).
   */
  async runTurn(paperId: string, req: TurnRequest, listener?: Listener): Promise<ChatTurn> {
    if (this.#live.has(paperId)) throw new RequestError("Trợ lý đang trả lời một câu khác cho bài này.", 409);
    const paper = await this.#deps.library.get(paperId);
    if (!paper) throw new RequestError("Không tìm thấy bài báo.", 404);

    const state = await this.getState(paperId);
    const settings = await this.#deps.settings.get();
    const textMode = Array.isArray(req.textPages);
    const docMode: DocMode = textMode ? (req.pageImages ? "pages" : "text") : (state.docMode ?? "pdf");
    let newSession = textMode || !state.sessionId;

    const turn: ChatTurn = {
      id: randomUUID(),
      kind: req.kind,
      mode: req.mode,
      question: req.question,
      selection: req.selection,
      annotationCount: req.annotations?.length,
      answer: [],
      status: "pending",
      docMode,
      createdAt: new Date().toISOString(),
    };
    const live: LiveTurn = { turn, status: "starting", controller: new AbortController(), listeners: new Set() };
    if (listener) live.listeners.add(listener);
    this.#live.set(paperId, live);
    const emit = (event: StreamEvent) => {
      if (event.type === "status") live.status = event.status;
      for (const l of live.listeners) {
        try {
          l(event);
        } catch {
          live.listeners.delete(l);
        }
      }
    };

    state.turns.push(turn);
    const chatPath = this.#deps.library.chatPath(paperId);
    await writeJson(chatPath, state);
    emit({ type: "turn", turn });
    emit({ type: "status", status: "starting" });

    let pendingUpdate: ReturnType<typeof setTimeout> | null = null;
    const flushUpdate = () => {
      if (pendingUpdate) clearTimeout(pendingUpdate);
      pendingUpdate = null;
      emit({ type: "update", answer: turn.answer });
    };

    try {
      // Kể cả phiên PDF cũ: Claude Code đã bỏ file quá lớn, hỏi tiếp trong phiên đó cũng vô ích.
      if (docMode === "pdf" && paper.size > MAX_PDF_BYTES) throw pdfTooLarge(paper.size);
      const claude = await this.#deps.locateClaude();
      if (!claude) {
        turn.status = "error";
        turn.error = {
          kind: "claude-missing",
          message:
            "Không tìm thấy Claude Code trên máy. Cài extension Claude Code cho VS Code hoặc Claude Code CLI, đăng nhập bằng tài khoản Claude, rồi mở lại phần mềm.",
        };
        return turn;
      }
      const systemPromptFile = await this.systemPromptFile(settings.language);
      await mkdir(this.claudeCwd, { recursive: true });
      const prompt = buildPrompt(req, settings.summaryDetail);

      for (let attempt = 0; ; attempt++) {
        const sessionId = newSession ? randomUUID() : state.sessionId!;
        let content: unknown[];
        if (newSession) {
          content = [...(await this.documentContent(paper, docMode, req.textPages)), { type: "text", text: prompt }];
          emit({ type: "status", status: "reading" });
        } else {
          content = [{ type: "text", text: prompt }];
        }
        turn.answer = [];
        const run = await runClaudeTurn({
          claude,
          cwd: this.claudeCwd,
          sessionId,
          resume: !newSession,
          systemPromptFile,
          model: (req.model ?? settings.model) || undefined,
          effort: settings.effort || undefined,
          content,
          signal: live.controller.signal,
          onEvent: (event) => {
            if (event.type === "init") turn.model = event.model;
            else if (event.type === "thinking") emit({ type: "status", status: "thinking" });
            else if (event.type === "writing") emit({ type: "status", status: "writing" });
            else if (event.type === "rate-limit") {
              this.lastRateLimit = event.rateLimit;
              emit({ type: "rate-limit", rateLimit: event.rateLimit });
            } else if (event.type === "blocks") {
              turn.answer = event.blocks;
              pendingUpdate ??= setTimeout(flushUpdate, 80);
            }
          },
        });
        if (pendingUpdate) flushUpdate();

        // Phiên cũ không còn (ví dụ đã xóa lịch sử Claude Code): mở phiên mới, gửi lại bài báo.
        if (!newSession && attempt === 0 && !run.cancelled && isMissingSession(run)) {
          newSession = true;
          continue;
        }

        turn.durationMs = run.durationMs;
        turn.model = run.model ?? turn.model;
        turn.answer = run.blocks as AnswerBlock[];
        if (newSession) turn.newSession = true;
        if (run.cancelled) {
          turn.status = "cancelled";
        } else if (run.result && !run.result.isError) {
          turn.usage = run.result.usage;
          turn.stopReason = run.result.stopReason;
          if (run.result.stopReason === "refusal") {
            turn.status = "error";
            turn.error = { kind: "refusal", message: "Claude từ chối trả lời yêu cầu này. Hãy thử diễn đạt lại câu hỏi." };
          } else {
            turn.status = "done";
          }
          // Phiên chỉ được ghi nhận khi lượt mở phiên thành công; phiên cũ (nếu có) bỏ đi.
          const previous = state.sessionId;
          state.sessionId = run.sessionId ?? sessionId;
          state.docMode = docMode;
          if (previous && previous !== state.sessionId) await deleteClaudeSession(this.claudeCwd, previous);
        } else {
          turn.status = "error";
          turn.error = classifyError(run);
        }
        // Phiên mới mở không thành công thì không dùng lại được: xóa bản ghi dở dang của nó.
        if (newSession && state.sessionId !== sessionId) await deleteClaudeSession(this.claudeCwd, sessionId);
        return turn;
      }
    } catch (error) {
      turn.status = "error";
      const kind = (error as { errorKind?: ErrorKind }).errorKind ?? "other";
      turn.error = { kind, message: (error as Error).message };
      return turn;
    } finally {
      if (pendingUpdate) clearTimeout(pendingUpdate);
      if (turn.status === "pending") turn.status = "error";
      const index = state.turns.findIndex((t) => t.id === turn.id);
      if (index >= 0) state.turns[index] = turn;
      await writeJson(chatPath, state).catch(() => {});
      this.#live.delete(paperId);
      emit({ type: "done", turn, sessionId: state.sessionId });
    }
  }
}

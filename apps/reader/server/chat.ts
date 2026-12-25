/*
 * Trợ lý AI cho từng bài báo: dựng prompt, gọi Claude Code hoặc Codex, lưu lịch sử
 * và đẩy câu trả lời về giao diện trong lúc trợ lý đang viết.
 */
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import {
  buildAnnotationsPrompt,
  buildAskPrompt,
  buildExplainPrompt,
  buildHistoryContext,
  buildSystemPrompt,
  buildSummaryPrompt,
} from "@paper-reader/core/prompts";
import { t } from "../shared/i18n.ts";
import { answerToMarkdown, turnRequestText } from "../shared/notes.ts";
import {
  ANNOTATION_TYPE_LABELS,
  type AnswerBlock,
  type ChatState,
  type ChatTurn,
  type DocMode,
  type ErrorKind,
  type ExplainMode,
  type Provider,
  type RateLimitInfo,
  type Rect,
  type StreamEvent,
  type SummaryDetail,
  type TurnKind,
  type TurnRequest,
  formatMegabytes,
  isValidModel,
  MAX_PDF_BYTES,
  providerName,
} from "../shared/types.ts";
import { AiRunner, classifyAiError, isMissingAiSession, missingProgramError, type PaperDocument } from "./ai.ts";
import type { ClaudeCommand } from "./claudeCli.ts";
import type { CodexCommand } from "./codexCli.ts";
import { RequestError } from "./errors.ts";
import type { Library, StoredPaper } from "./library.ts";
import { PageImageStore } from "./pageImages.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, writeJson } from "./storage.ts";

function pdfTooLarge(bytes: number): RequestError {
  return Object.assign(
    new RequestError(
      t("PDF nặng {bytes}, vượt mức khoảng {MAX_PDF_BYTES} mà Claude Code gửi được. Hãy thử lại với chữ + ảnh các trang (Claude đọc chữ trích từ PDF và xem ảnh chụp từng trang).", { bytes: formatMegabytes(bytes), MAX_PDF_BYTES: formatMegabytes(MAX_PDF_BYTES) }),
    ),
    { errorKind: "pdf" as ErrorKind },
  );
}

/** Codex không nhận file PDF: cần chữ trích từ PDF (và ảnh các trang), do giao diện gửi lên hoặc đã lưu. */
function codexNeedsPages(): RequestError {
  return Object.assign(
    new RequestError(
      t("Codex không đọc thẳng file PDF: phần mềm cần gửi chữ trích từ PDF kèm ảnh chụp các trang. Hãy thử lại với chữ + ảnh các trang."),
    ),
    { errorKind: "pdf" as ErrorKind },
  );
}

export { RequestError };
// Tên cũ (trước khi có Codex), giữ cho các chỗ gọi và kiểm thử sẵn có.
export { classifyClaudeError as classifyError, isMissingClaudeSession as isMissingSession } from "./ai.ts";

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
  if (!KINDS.includes(kind)) throw new RequestError(t("Loại yêu cầu không hợp lệ."));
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
    if (total > 8_000_000) throw new RequestError(t("Bài báo quá dài để gửi ở chế độ văn bản."));
    req.textPages = pages;
    if (raw.pageImages === true) req.pageImages = true;
  }
  if (isValidModel(raw.model)) req.model = raw.model;
  if (kind === "ask" && !req.question) throw new RequestError(t("Chưa có câu hỏi."));
  if (kind === "explain" && !req.selection) throw new RequestError(t("Chưa chọn đoạn nào để giải thích."));
  if (kind === "annotations" && !req.annotations?.length) throw new RequestError(t("Chưa có chú thích nào."));
  return req;
}

/** Claude Code coi tin nhắn bắt đầu bằng "/" là lệnh; thêm tiền tố để luôn là câu hỏi. */
export function guardSlashCommand(prompt: string): string {
  return /^\s*\//.test(prompt) ? `Câu hỏi: ${prompt.trim()}` : prompt; // i18n-skip: gửi cho AI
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
          label: a.type === "highlight" && a.color ? `bôi màu ${a.color}` : ANNOTATION_TYPE_LABELS[a.type].toLowerCase(), // i18n-skip: gửi cho AI
          text: a.text,
          note: a.note,
        })),
        req.question,
      );
      break;
  }
  return guardSlashCommand(prompt);
}

/** Lịch sử hỏi đáp đã xong của bài (trừ lượt đang chạy), gửi kèm khi phải mở phiên mới. */
export function chatHistory(turns: readonly ChatTurn[], exceptId?: string): string {
  return buildHistoryContext(
    turns
      .filter((t) => t.id !== exceptId && t.status === "done" && t.answer.length > 0)
      .map((t) => ({ request: turnRequestText(t), answer: answerToMarkdown(t.answer, t.docMode) })),
  );
}

/** Bên đang giữ phiên hỏi đáp của bài (bản cũ chưa ghi bên nào: Claude). */
export function sessionProviderOf(state: Pick<ChatState, "sessionId" | "provider">): Provider | undefined {
  return state.sessionId ? (state.provider ?? "claude") : undefined;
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
  /** Tìm Codex (không có: máy không dùng Codex). */
  locateCodex?: () => Promise<CodexCommand | null>;
  /** Đọc nội dung PDF gửi cho Claude (mặc định: đọc nguyên file). */
  readPdf?: (paperId: string) => Promise<Buffer | null>;
}

export class ChatService {
  readonly #deps: ChatServiceDeps;
  readonly #live = new Map<string, LiveTurn>();
  /** Gọi Claude Code hoặc Codex; dùng chung với việc dựng đồ thị và hỏi các bài trong thư viện. */
  readonly ai: AiRunner;
  readonly claudeCwd: string;
  /** Ảnh chụp các trang cho chế độ "chữ + ảnh trang". */
  readonly pageImages: PageImageStore;
  lastRateLimit: RateLimitInfo | undefined;

  constructor(deps: ChatServiceDeps) {
    this.#deps = deps;
    this.ai = new AiRunner(deps.dataDir, { locateClaude: deps.locateClaude, locateCodex: deps.locateCodex });
    this.claudeCwd = this.ai.claudeCwd;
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
        turn.error = { kind: "cancelled", message: t("Lượt này bị gián đoạn.") };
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
    if (this.#live.has(paperId)) throw new RequestError(t("Đang có câu trả lời chạy dở; hãy dừng nó trước."), 409);
    await this.discardSession(paperId);
    const state: ChatState = { version: 1, turns: [] };
    await writeJson(this.#deps.library.chatPath(paperId), state);
    return state;
  }

  /** Xóa bản ghi phiên Claude Code hoặc Codex của bài (khi bắt đầu lại hoặc khi xóa bài khỏi phần mềm). */
  async discardSession(paperId: string): Promise<void> {
    const state = await readJson<ChatState | null>(this.#deps.library.chatPath(paperId), null);
    if (state?.sessionId) await this.ai.deleteSession(sessionProviderOf(state)!, state.sessionId);
  }

  /** Lời dặn hệ thống của trợ lý đọc bài, theo ngôn ngữ trả lời và chương trình (Codex tự ghi số trang [tr. N]). */
  systemPrompt(language: Parameters<typeof buildSystemPrompt>[0], provider: Provider): { name: string; text: string } {
    return provider === "codex"
      ? { name: `system-${language}-codex`, text: buildSystemPrompt(language, { pageMarkers: true }) }
      : { name: `system-${language}`, text: buildSystemPrompt(language) };
  }

  #textPagesPath(paperId: string): string {
    return join(this.#deps.library.paperDir(paperId), "text-pages.json");
  }

  /** Gửi bài bằng phần đã lưu: "pages" nếu có chữ và ảnh các trang, "text" nếu chỉ có chữ, undefined nếu chưa có chữ. */
  async storedDocMode(paperId: string): Promise<"pages" | "text" | undefined> {
    const hasText = await access(this.#textPagesPath(paperId)).then(
      () => true,
      () => false,
    );
    if (!hasText) return undefined;
    return (await this.pageImages.list(paperId)).pages.length ? "pages" : "text";
  }

  /** Bài báo đưa cho trợ lý ở đầu phiên mới: file PDF, chữ từng trang, hoặc chữ kèm ảnh các trang. */
  async paperDocument(paper: StoredPaper, docMode: DocMode, textPages?: string[]): Promise<PaperDocument> {
    const title = [paper.title, paper.authors, paper.year].filter(Boolean).join(" — ").slice(0, 500);
    if (docMode === "text" || docMode === "pages") {
      const pagesPath = this.#textPagesPath(paper.id);
      let pages = textPages;
      if (pages) await writeJson(pagesPath, pages);
      else pages = (await readJson<string[] | null>(pagesPath, null)) ?? undefined;
      if (!pages?.length) throw new RequestError(t("Thiếu nội dung chữ của bài báo cho chế độ văn bản."));
      if (docMode === "text") return { mode: "text", title, pages };
      const images = await this.pageImages.files(paper.id, pages.length);
      if (!images.length) throw new RequestError(t("Chưa có ảnh chụp các trang của bài báo. Hãy thử lại."));
      return { mode: "pages", title, pages, images };
    }
    const bytes = await (this.#deps.readPdf ?? ((id: string) => this.#deps.library.readPdf(id)))(paper.id);
    if (!bytes) throw new RequestError(t("Không đọc được file PDF của bài báo (file đã bị xóa hoặc đổi chỗ?)."), 404);
    if (bytes.length > MAX_PDF_BYTES) throw pdfTooLarge(bytes.length);
    return { mode: "pdf", title, pdf: bytes };
  }

  /**
   * Chạy một lượt hỏi đáp. `listener` nhận các sự kiện để đẩy về giao diện.
   * Trả về lượt đã hoàn tất (kể cả khi lỗi).
   */
  async runTurn(paperId: string, req: TurnRequest, listener?: Listener): Promise<ChatTurn> {
    if (this.#live.has(paperId)) throw new RequestError(t("Trợ lý đang trả lời một câu khác cho bài này."), 409);
    const paper = await this.#deps.library.get(paperId);
    if (!paper) throw new RequestError(t("Không tìm thấy bài báo."), 404);

    const state = await this.getState(paperId);
    const settings = await this.#deps.settings.get();
    const target = await this.ai.resolve(req.model ?? settings.model);
    const { provider } = target;
    const sessionProvider = sessionProviderOf(state);
    const textMode = Array.isArray(req.textPages);
    // Đổi giữa Claude và Codex: mở phiên mới ở bên kia, gửi lại bài kèm lịch sử hỏi đáp.
    let newSession = textMode || !state.sessionId || sessionProvider !== provider;
    let docMode: DocMode;
    if (textMode) docMode = req.pageImages ? "pages" : "text";
    else if (!newSession) docMode = state.docMode ?? "pdf";
    // Codex chỉ đọc được chữ và ảnh các trang: dùng phần đã lưu (giao diện thường gửi kèm ở lượt mở phiên).
    else if (provider === "codex") docMode = (await this.storedDocMode(paperId)) ?? "pdf";
    // Từ Codex quay về Claude: Claude đọc thẳng file PDF nếu file không quá lớn.
    else if (sessionProvider === "codex" && paper.size <= MAX_PDF_BYTES) docMode = "pdf";
    else docMode = state.docMode ?? "pdf";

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
      // Codex không báo tên model: ghi model đã chọn ("codex:<tên>").
      ...(provider === "codex" ? { model: target.model } : {}),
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
      if (provider === "codex" && docMode === "pdf") throw codexNeedsPages();
      // Kể cả phiên PDF cũ: Claude Code đã bỏ file quá lớn, hỏi tiếp trong phiên đó cũng vô ích.
      if (docMode === "pdf" && paper.size > MAX_PDF_BYTES) throw pdfTooLarge(paper.size);
      if (!target.program) {
        turn.status = "error";
        turn.error = missingProgramError(provider);
        return turn;
      }
      const system = this.systemPrompt(settings.language, provider);
      const prompt = buildPrompt(req, settings.summaryDetail);

      for (let attempt = 0; ; attempt++) {
        let document: PaperDocument | undefined;
        const parts: string[] = [];
        if (newSession) {
          document = await this.paperDocument(paper, docMode, req.textPages);
          parts.push(chatHistory(state.turns, turn.id));
          emit({ type: "status", status: "reading" });
        }
        parts.push(prompt);
        turn.answer = [];
        const run = await this.ai.run(target, {
          sessionId: newSession ? undefined : state.sessionId,
          system,
          document,
          parts,
          effort: settings.effort,
          signal: live.controller.signal,
          onEvent: (event) => {
            if (event.type === "init") {
              if (event.model) turn.model = event.model;
            } else if (event.type === "thinking") emit({ type: "status", status: "thinking" });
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

        // Phiên cũ không còn (ví dụ đã xóa lịch sử Claude Code hay Codex): mở phiên mới, gửi lại bài báo.
        if (!newSession && attempt === 0 && !run.cancelled && isMissingAiSession(provider, run)) {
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
            turn.error = { kind: "refusal", message: t("{provider} từ chối trả lời yêu cầu này. Hãy thử diễn đạt lại câu hỏi.", { provider: providerName(provider) }) };
          } else {
            turn.status = "done";
          }
          // Phiên chỉ được ghi nhận khi lượt mở phiên thành công; phiên cũ (nếu có, kể cả ở bên kia) bỏ đi.
          const previous = state.sessionId;
          state.sessionId = run.sessionId;
          state.provider = provider;
          state.docMode = docMode;
          if (previous && previous !== state.sessionId) await this.ai.deleteSession(sessionProvider ?? "claude", previous);
        } else {
          turn.status = "error";
          turn.error = classifyAiError(provider, run);
        }
        // Phiên mới mở không thành công thì không dùng lại được: xóa bản ghi dở dang của nó.
        if (newSession && run.sessionId && state.sessionId !== run.sessionId) await this.ai.deleteSession(provider, run.sessionId);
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
      emit({ type: "done", turn, sessionId: state.sessionId, provider: sessionProviderOf(state) });
    }
  }
}

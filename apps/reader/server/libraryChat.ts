/*
 * "Hỏi các bài": hỏi AI (Claude hoặc Codex) về các bài trong một thư mục (gồm thư mục con) hoặc cả thư viện,
 * dựa trên đồ thị kiến thức và ghi chú đã lưu, không gửi lại PDF. Ngữ cảnh được tìm ngay trên máy (libraryContext.ts).
 * Mỗi phạm vi có một cuộc trò chuyện và một phiên riêng (library-chat/<khóa>.json); hỏi tiếp thì nối tiếp phiên
 * và chỉ gửi thêm những đoạn ghi chú chưa gửi. Đổi giữa Claude và Codex thì mở phiên mới kèm lịch sử hỏi đáp.
 */
import { createHash, randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildHistoryContext, buildLibraryAskPrompt, buildLibrarySystemPrompt } from "@paper-reader/core/prompts";
import { t } from "../shared/i18n.ts";
import { answerToMarkdown } from "../shared/notes.ts";
import {
  type AnswerBlock,
  type ErrorKind,
  isValidModel,
  type LibraryChatInfo,
  type LibraryChatState,
  type LibraryContextPreview,
  type LibraryScope,
  type LibraryStats,
  type LibraryTurn,
  providerName,
  type StreamEvent,
} from "../shared/types.ts";
import { classifyAiError, isMissingAiSession, missingProgramError } from "./ai.ts";
import { type ChatService, sessionProviderOf } from "./chat.ts";
import { RequestError } from "./errors.ts";
import type { GraphService } from "./graph.ts";
import { buildLibraryContext, hasContent, type LibrarySnapshot } from "./libraryContext.ts";
import { parseRel } from "./libraryFs.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, writeJson } from "./storage.ts";

type Listener = (event: StreamEvent<LibraryTurn>) => void;

export interface LibraryChatDeps {
  dataDir: string;
  settings: SettingsStore;
  graphs: GraphService;
  /** Dùng chung lớp gọi AI (chat.ai) và thông tin hạn mức với trợ lý từng bài. */
  chat: ChatService;
}

export interface LibraryTurnRequest {
  question: string;
  model?: string;
  scope: LibraryScope;
}

/** Phạm vi do giao diện gửi lên: "all", "unfiled", hoặc "folder" kèm đường dẫn thư mục. */
export function parseScope(kind: unknown, path?: unknown): LibraryScope {
  if (kind === undefined || kind === null || kind === "" || kind === "all") return { kind: "all" };
  if (kind === "unfiled") return { kind: "unfiled" };
  if (kind === "folder") {
    const parts = parseRel(path);
    return parts.length ? { kind: "folder", path: parts.join("/") } : { kind: "all" };
  }
  throw new RequestError(t("Phạm vi không hợp lệ."));
}

/** Khóa của phạm vi (không phân biệt hoa thường, như Windows). */
export function scopeKey(scope: LibraryScope): string {
  return scope.kind === "folder" ? `folder:${scope.path.toLowerCase()}` : scope.kind;
}

/** Kiểm tra dữ liệu giao diện gửi lên. */
export function parseLibraryRequest(body: unknown): LibraryTurnRequest {
  const raw = (body ?? {}) as Record<string, unknown>;
  const question = typeof raw.question === "string" ? raw.question.trim().slice(0, 20_000) : "";
  if (!question) throw new RequestError(t("Chưa có câu hỏi."));
  const scopeRaw = (raw.scope ?? {}) as Record<string, unknown>;
  const req: LibraryTurnRequest = { question, scope: parseScope(scopeRaw.kind, scopeRaw.path) };
  if (isValidModel(raw.model)) req.model = raw.model;
  return req;
}

/** Lịch sử hỏi đáp đã xong (trừ lượt đang chạy), gửi kèm khi phải mở phiên mới. */
function libraryHistory(turns: readonly LibraryTurn[], exceptId: string): string {
  return buildHistoryContext(
    turns
      .filter((turn) => turn.id !== exceptId && turn.status === "done" && turn.answer.length > 0)
      .map((turn) => ({ request: turn.question ?? "Câu hỏi", answer: answerToMarkdown(turn.answer) })), // i18n-skip: gửi cho AI
  );
}

interface LiveTurn {
  turn: LibraryTurn;
  status: Extract<StreamEvent, { type: "status" }>["status"];
  controller: AbortController;
  listeners: Set<Listener>;
}

export class LibraryChatService {
  readonly #deps: LibraryChatDeps;
  readonly #dir: string;
  readonly #live = new Map<string, LiveTurn>();

  constructor(deps: LibraryChatDeps) {
    this.#deps = deps;
    this.#dir = join(deps.dataDir, "library-chat");
  }

  #path(key: string): string {
    return join(this.#dir, `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`);
  }

  async #read(scope: LibraryScope): Promise<LibraryChatState> {
    const key = scopeKey(scope);
    const state = await readJson<LibraryChatState>(this.#path(key), { version: 1, turns: [] });
    state.scope = key;
    const live = this.#live.get(key);
    for (const turn of state.turns) {
      if (turn.status !== "pending") continue;
      if (live?.turn.id === turn.id) Object.assign(turn, live.turn);
      else {
        turn.status = "error";
        turn.error = { kind: "cancelled", message: t("Lượt này bị gián đoạn.") };
      }
    }
    return state;
  }

  /** Đồ thị và ghi chú của các bài trong phạm vi, bài mở gần đây trước (đọc từ đĩa, không tốn token). */
  async snapshot(scope: LibraryScope): Promise<LibrarySnapshot> {
    const graph = await this.#deps.graphs.libraryGraph(scope);
    const opened = new Map(this.#deps.graphs.papersIn(scope).map((p) => [p.id, p.lastOpenedAt ?? ""]));
    const ordered = [...graph.papers].sort((a, b) => (opened.get(b.id) ?? "").localeCompare(opened.get(a.id) ?? ""));
    const papers = await Promise.all(ordered.map(async (p) => ({ ...p, notes: await this.#deps.graphs.notes(p.id) })));
    return { papers, graph };
  }

  /** Thư mục vừa được đổi tên: chuyển các cuộc trò chuyện của thư mục (và thư mục con) sang tên mới. */
  async moveFolder(from: string, to: string): Promise<void> {
    const oldKey = scopeKey({ kind: "folder", path: from });
    let files: string[] = [];
    try {
      files = (await readdir(this.#dir)).filter((f) => f.endsWith(".json"));
    } catch {
      return;
    }
    for (const file of files) {
      const path = join(this.#dir, file);
      const state = await readJson<LibraryChatState | null>(path, null);
      const key = state?.scope;
      if (!state || !key || (key !== oldKey && !key.startsWith(`${oldKey}/`)) || this.#live.has(key)) continue;
      const newKey = scopeKey({ kind: "folder", path: to + state.scope!.slice(oldKey.length) });
      const target = this.#path(newKey);
      if (target === path) continue;
      await writeJson(target, { ...state, scope: newKey });
      await rm(path, { force: true });
    }
  }

  static stats(snapshot: LibrarySnapshot): LibraryStats {
    return {
      papers: snapshot.papers.length,
      withNotes: snapshot.papers.filter(hasContent).length,
      withGraph: snapshot.papers.filter((p) => p.graph).length,
    };
  }

  async info(scope: LibraryScope): Promise<LibraryChatInfo> {
    const [{ sent: _sent, scope: _scope, ...state }, snapshot] = await Promise.all([this.#read(scope), this.snapshot(scope)]);
    return { state, busy: this.isBusy(scope), stats: LibraryChatService.stats(snapshot) };
  }

  isBusy(scope: LibraryScope): boolean {
    return this.#live.has(scopeKey(scope));
  }

  /**
   * Xem trước các bài sẽ được gửi kèm câu hỏi (không gọi AI). `model`: model đang chọn; khác bên với phiên
   * hiện tại thì lượt tới mở phiên mới (gửi lại đủ ghi chú).
   */
  async preview(scope: LibraryScope, question: string, model?: string): Promise<LibraryContextPreview> {
    const [state, snapshot] = await Promise.all([this.#read(scope), this.snapshot(scope)]);
    const sessionProvider = sessionProviderOf(state);
    const followUp = Boolean(sessionProvider) && (model === undefined || (await this.#deps.chat.ai.resolve(model)).provider === sessionProvider);
    const context = buildLibraryContext(snapshot, question, { sent: state.sent, followUp });
    return {
      papers: context.papers.map(({ score: _score, ...p }) => p),
      chars: context.text.length,
      fallback: context.fallback,
      followUp,
    };
  }

  subscribe(scope: LibraryScope, listener: Listener): (() => void) | null {
    const live = this.#live.get(scopeKey(scope));
    if (!live) return null;
    listener({ type: "turn", turn: live.turn });
    listener({ type: "status", status: live.status });
    if (live.turn.answer.length) listener({ type: "update", answer: live.turn.answer });
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }

  cancel(scope: LibraryScope): boolean {
    const live = this.#live.get(scopeKey(scope));
    if (!live) return false;
    live.controller.abort();
    return true;
  }

  /** Bắt đầu cuộc trò chuyện mới: xóa lịch sử và bản ghi phiên (Claude Code hoặc Codex) của phạm vi này. */
  async reset(scope: LibraryScope): Promise<void> {
    const key = scopeKey(scope);
    if (this.#live.has(key)) throw new RequestError(t("Đang có câu trả lời chạy dở; hãy dừng nó trước."), 409);
    const state = await this.#read(scope);
    if (state.sessionId) await this.#deps.chat.ai.deleteSession(sessionProviderOf(state)!, state.sessionId);
    await writeJson(this.#path(key), { version: 1, scope: key, turns: [] } satisfies LibraryChatState);
  }

  async runTurn(req: LibraryTurnRequest, listener?: Listener): Promise<LibraryTurn> {
    const key = scopeKey(req.scope);
    const path = this.#path(key);
    if (this.#live.has(key)) throw new RequestError(t("Trợ lý đang trả lời một câu hỏi khác ở đây."), 409);
    const { chat, settings: settingsStore } = this.#deps;
    const snapshot = await this.snapshot(req.scope);
    if (!snapshot.papers.length) throw new RequestError(t("Chưa có bài nào ở đây."));
    if (!snapshot.papers.some(hasContent)) {
      throw new RequestError(t("Các bài ở đây chưa có ghi chú hay đồ thị. Hãy tóm tắt hoặc hỏi đáp vài bài trước."));
    }
    const state = await this.#read(req.scope);
    const settings = await settingsStore.get();
    const target = await chat.ai.resolve(req.model ?? settings.model);
    const { provider } = target;
    const sessionProvider = sessionProviderOf(state);
    // Đổi giữa Claude và Codex: mở phiên mới ở bên kia (gửi lại ghi chú kèm lịch sử hỏi đáp).
    let newSession = !state.sessionId || sessionProvider !== provider;
    const previousPapers = [...state.turns].reverse().find((t) => t.status === "done" && t.papers.length)?.papers ?? [];

    const turn: LibraryTurn = {
      id: randomUUID(),
      kind: "ask",
      question: req.question,
      answer: [],
      status: "pending",
      papers: [],
      createdAt: new Date().toISOString(),
      // Codex không báo tên model: ghi model đã chọn ("codex:<tên>").
      ...(provider === "codex" ? { model: target.model } : {}),
    };
    const live: LiveTurn = { turn, status: "starting", controller: new AbortController(), listeners: new Set() };
    if (listener) live.listeners.add(listener);
    this.#live.set(key, live);
    const emit = (event: StreamEvent<LibraryTurn>) => {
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
    await writeJson(path, state);
    emit({ type: "turn", turn });
    emit({ type: "status", status: "starting" });

    let pendingUpdate: ReturnType<typeof setTimeout> | null = null;
    const flushUpdate = () => {
      if (pendingUpdate) clearTimeout(pendingUpdate);
      pendingUpdate = null;
      emit({ type: "update", answer: turn.answer });
    };

    try {
      if (!target.program) {
        turn.status = "error";
        turn.error = missingProgramError(provider);
        return turn;
      }
      const system = { name: `library-${settings.language}`, text: buildLibrarySystemPrompt(settings.language) };

      for (let attempt = 0; ; attempt++) {
        const context = buildLibraryContext(snapshot, req.question, { sent: newSession ? {} : state.sent, followUp: !newSession });
        // Hỏi tiếp mà không khớp bài nào: Claude dùng ghi chú đã gửi trong cuộc trò chuyện.
        turn.papers = context.papers.length ? context.papers.map(({ score: _score, ...p }) => p) : newSession ? [] : previousPapers;
        turn.contextChars = context.text.length;
        if (context.fallback) turn.fallback = true;
        else delete turn.fallback;
        emit({ type: "turn", turn });

        turn.answer = [];
        const run = await chat.ai.run(target, {
          sessionId: newSession ? undefined : state.sessionId,
          system,
          parts: [newSession ? libraryHistory(state.turns, turn.id) : "", buildLibraryAskPrompt(context.text, req.question)],
          effort: settings.effort,
          signal: live.controller.signal,
          onEvent: (event) => {
            if (event.type === "init") {
              if (event.model) turn.model = event.model;
            } else if (event.type === "thinking") emit({ type: "status", status: "thinking" });
            else if (event.type === "writing") emit({ type: "status", status: "writing" });
            else if (event.type === "rate-limit") {
              chat.lastRateLimit = event.rateLimit;
              emit({ type: "rate-limit", rateLimit: event.rateLimit });
            } else if (event.type === "blocks") {
              turn.answer = event.blocks;
              pendingUpdate ??= setTimeout(flushUpdate, 80);
            }
          },
        });
        if (pendingUpdate) flushUpdate();

        // Phiên cũ không còn (ví dụ đã xóa lịch sử Claude Code hay Codex): mở phiên mới, gửi lại ghi chú.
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
          const previous = state.sessionId;
          state.sessionId = run.sessionId;
          state.provider = provider;
          // Ghi nhớ các đoạn đã gửi trong phiên này để lần sau không gửi lại.
          const sent = newSession ? {} : { ...(state.sent ?? {}) };
          for (const [id, hashes] of Object.entries(context.sentChunks)) {
            sent[id] = [...new Set([...(sent[id] ?? []), ...hashes])].slice(-400);
          }
          state.sent = sent;
          if (previous && previous !== state.sessionId) await chat.ai.deleteSession(sessionProvider ?? "claude", previous);
        } else {
          turn.status = "error";
          turn.error = classifyAiError(provider, run);
        }
        // Phiên mới mở không thành công thì không dùng lại được: xóa bản ghi dở dang của nó.
        if (newSession && run.sessionId && state.sessionId !== run.sessionId) await chat.ai.deleteSession(provider, run.sessionId);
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
      await writeJson(path, state).catch(() => {});
      this.#live.delete(key);
      emit({ type: "done", turn, sessionId: state.sessionId, provider: sessionProviderOf(state) });
    }
  }
}

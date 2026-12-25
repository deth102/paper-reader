/*
 * Trạng thái khung "Hỏi" của một phạm vi (cả thư viện, bài chưa xếp, một thư mục):
 * lịch sử, lượt đang chạy, số liệu. Mỗi phạm vi là một cuộc trò chuyện riêng trên máy chủ.
 */
import { type LibraryScope, type LibraryStats, type LibraryTurn, type Provider, providerOf, type StreamEvent } from "../../../shared/types.ts";
import { api, streamLibraryLive, streamLibraryTurn } from "../api.ts";
import { currentModel } from "../ModelPicker.tsx";
import { providerFor } from "../models.tsx";
import type { LiveStatus } from "../reader/chat.ts";
import { appStatus, updateRateLimit } from "../store.ts";

export class LibraryChatController {
  readonly scope: LibraryScope;
  turns: LibraryTurn[] = [];
  stats: LibraryStats | null = null;
  busy = false;
  loaded = false;
  liveStatus: LiveStatus = null;
  /** Phiên hiện tại thuộc chương trình nào (không có: chưa có phiên). */
  sessionProvider: Provider | undefined;
  /** Chương trình đang trả lời lượt đang chạy. */
  liveProvider: Provider | undefined;
  error: string | null = null;
  #listeners = new Set<() => void>();
  #disposed = false;

  constructor(scope: LibraryScope) {
    this.scope = scope;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    if (this.#disposed) return;
    for (const l of [...this.#listeners]) l();
  }

  dispose(): void {
    this.#disposed = true;
    this.#listeners.clear();
  }

  async load(): Promise<void> {
    try {
      const info = await api.libraryChat(this.scope);
      this.turns = info.state.turns;
      this.stats = info.stats;
      // Phiên của các bản trước không ghi bên nào: đó là Claude.
      this.sessionProvider = info.state.sessionId ? (info.state.provider ?? "claude") : undefined;
      this.loaded = true;
      this.#notify();
      if (info.busy && !this.busy) void this.#attachLive();
    } catch (error) {
      this.error = (error as Error).message;
      this.loaded = true;
      this.#notify();
    }
  }

  async #attachLive(): Promise<void> {
    this.busy = true;
    this.#notify();
    try {
      await streamLibraryLive(this.scope, (event) => this.#onEvent(event));
    } finally {
      this.busy = false;
      this.liveStatus = null;
      this.liveProvider = undefined;
      this.#notify();
    }
  }

  /** Chương trình sẽ trả lời lượt tới với model này. */
  nextProvider(model = currentModel()): Provider {
    return providerFor(appStatus.get(), model);
  }

  #onEvent(event: StreamEvent<LibraryTurn>): void {
    switch (event.type) {
      case "turn": {
        const index = this.turns.findIndex((t) => t.id === event.turn.id);
        if (index >= 0) this.turns = this.turns.map((t, i) => (i === index ? event.turn : t));
        else this.turns = [...this.turns, event.turn];
        // Lượt Codex ghi sẵn model "codex:<tên>" ngay từ đầu; lượt chưa có model là của Claude.
        if (event.turn.status === "pending") this.liveProvider ??= providerOf(event.turn.model ?? "");
        break;
      }
      case "status":
        this.liveStatus = event.status;
        break;
      case "update": {
        const last = this.turns.at(-1);
        if (last && last.status === "pending") this.turns = [...this.turns.slice(0, -1), { ...last, answer: event.answer }];
        break;
      }
      case "rate-limit":
        updateRateLimit(event.rateLimit);
        return;
      case "done":
        this.turns = this.turns.map((t) => (t.id === event.turn.id ? event.turn : t));
        this.sessionProvider = event.sessionId ? (event.provider ?? "claude") : undefined;
        this.liveStatus = null;
        this.liveProvider = undefined;
        break;
    }
    this.#notify();
  }

  async send(question: string): Promise<void> {
    if (this.busy || !question.trim()) return;
    this.busy = true;
    this.error = null;
    this.liveStatus = "starting";
    const model = currentModel();
    this.liveProvider = this.nextProvider(model);
    this.#notify();
    let turnId: string | null = null;
    try {
      await streamLibraryTurn({ question, model, scope: this.scope }, (event) => {
        if (event.type === "turn") turnId = event.turn.id;
        this.#onEvent(event);
      });
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
      this.liveStatus = null;
      this.liveProvider = undefined;
      // Kết nối bị ngắt giữa chừng: tải lại lịch sử từ máy chủ.
      if (turnId && this.turns.find((t) => t.id === turnId)?.status === "pending") void this.load();
      this.#notify();
    }
  }

  async cancel(): Promise<void> {
    await api.cancelLibraryTurn(this.scope).catch(() => {});
  }

  async reset(): Promise<void> {
    try {
      const info = await api.resetLibraryChat(this.scope);
      this.turns = info.state.turns;
      this.stats = info.stats;
      this.sessionProvider = undefined;
      this.error = null;
    } catch (error) {
      this.error = (error as Error).message;
    }
    this.#notify();
  }

  clearError(): void {
    this.error = null;
    this.#notify();
  }
}

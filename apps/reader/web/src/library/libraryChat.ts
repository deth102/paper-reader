/*
 * Trạng thái khung "Hỏi" của một phạm vi (cả thư viện, bài chưa xếp, một thư mục):
 * lịch sử, lượt đang chạy, số liệu. Mỗi phạm vi là một cuộc trò chuyện riêng trên máy chủ.
 */
import type { LibraryScope, LibraryStats, LibraryTurn, StreamEvent } from "../../../shared/types.ts";
import { api, streamLibraryLive, streamLibraryTurn } from "../api.ts";
import { currentModel } from "../ModelPicker.tsx";
import type { LiveStatus } from "../reader/chat.ts";
import { updateRateLimit } from "../store.ts";

export class LibraryChatController {
  readonly scope: LibraryScope;
  turns: LibraryTurn[] = [];
  stats: LibraryStats | null = null;
  busy = false;
  loaded = false;
  liveStatus: LiveStatus = null;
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
      this.#notify();
    }
  }

  #onEvent(event: StreamEvent<LibraryTurn>): void {
    switch (event.type) {
      case "turn": {
        const index = this.turns.findIndex((t) => t.id === event.turn.id);
        if (index >= 0) this.turns = this.turns.map((t, i) => (i === index ? event.turn : t));
        else this.turns = [...this.turns, event.turn];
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
        this.liveStatus = null;
        break;
    }
    this.#notify();
  }

  async send(question: string): Promise<void> {
    if (this.busy || !question.trim()) return;
    this.busy = true;
    this.error = null;
    this.liveStatus = "starting";
    this.#notify();
    let turnId: string | null = null;
    try {
      await streamLibraryTurn({ question, model: currentModel(), scope: this.scope }, (event) => {
        if (event.type === "turn") turnId = event.turn.id;
        this.#onEvent(event);
      });
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
      this.liveStatus = null;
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

/*
 * Theo dõi việc ghi chú thích vào chính file PDF (máy chủ làm việc ghi):
 * tải ảnh ô chữ lên máy chủ khi nội dung ô chữ đổi, và cập nhật trạng thái để hiện trên thanh công cụ.
 */
import { textBoxAppearanceKey } from "../../../shared/pdfAnnotations.ts";
import type { EmbedStatus } from "../../../shared/types.ts";
import { api } from "../api.ts";
import type { AnnotationStore } from "./annotations.ts";
import { renderTextBoxPng } from "./exportPdf.ts";

export class EmbedSync {
  status: EmbedStatus | null = null;
  readonly #paperId: string;
  readonly #store: AnnotationStore;
  /** Bề rộng trang (point) theo hướng hiển thị, để vẽ ô chữ đúng tỉ lệ. */
  readonly #pageWidth: (page: number) => Promise<number | null>;
  readonly #listeners = new Set<() => void>();
  readonly #uploaded = new Map<string, string>();
  #uploadTimer: ReturnType<typeof setTimeout> | undefined;
  #pollTimer: ReturnType<typeof setTimeout> | undefined;
  #unsubscribe: (() => void) | undefined;
  #lastItems: unknown = null;
  #lastSaveState = "saved";
  #uploading: Promise<void> = Promise.resolve();
  #destroyed = false;

  constructor(paperId: string, store: AnnotationStore, pageWidth: (page: number) => Promise<number | null>) {
    this.#paperId = paperId;
    this.#store = store;
    this.#pageWidth = pageWidth;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const l of [...this.#listeners]) l();
  }

  /** Bắt đầu theo dõi (gọi sau khi đã tải chú thích). */
  start(): void {
    if (this.#destroyed || this.#unsubscribe) return;
    for (const [id, key] of Object.entries(this.#store.appearanceKeys)) this.#uploaded.set(id, key);
    this.#lastItems = this.#store.items;
    this.#lastSaveState = this.#store.saveState;
    this.#unsubscribe = this.#store.subscribe(() => this.#onStoreChange());
    // Ô chữ tạo từ trước khi có tính năng này cũng cần ảnh.
    this.#scheduleUpload(300);
    void this.refresh();
  }

  #onStoreChange(): void {
    const store = this.#store;
    if (store.items !== this.#lastItems) {
      this.#lastItems = store.items;
      this.#scheduleUpload(600);
    }
    // Vừa lưu xong lên máy chủ: máy chủ sẽ ghi vào file, theo dõi trạng thái.
    if (this.#lastSaveState !== "saved" && store.saveState === "saved") void this.refresh();
    this.#lastSaveState = store.saveState;
  }

  #scheduleUpload(delay: number): void {
    clearTimeout(this.#uploadTimer);
    this.#uploadTimer = setTimeout(() => {
      this.#uploading = this.#uploading.then(() => this.#uploadAppearances()).catch(() => {});
    }, delay);
  }

  async #uploadAppearances(): Promise<void> {
    let uploaded = false;
    for (const a of this.#store.items) {
      if (this.#destroyed) return;
      if (a.type !== "textbox" || !a.text.trim()) continue;
      const key = textBoxAppearanceKey(a);
      if (this.#uploaded.get(a.id) === key) continue;
      const width = await this.#pageWidth(a.page);
      if (!width) continue;
      const png = await renderTextBoxPng(a, width);
      await api.saveAppearance(this.#paperId, a.id, key, png);
      this.#uploaded.set(a.id, key);
      uploaded = true;
    }
    if (uploaded) void this.refresh();
  }

  async refresh(): Promise<void> {
    clearTimeout(this.#pollTimer);
    if (this.#destroyed) return;
    let status: EmbedStatus;
    try {
      status = await api.embedStatus(this.#paperId);
    } catch {
      return;
    }
    if (this.#destroyed) return;
    this.status = status;
    this.#notify();
    // Đang ghi, hoặc máy chủ sẽ tự thử lại (file đang mở ở ứng dụng khác): hỏi lại sau.
    const retrying = status.state === "error" && /thử lại/.test(status.message ?? "");
    if (status.state === "pending" || retrying) {
      this.#pollTimer = setTimeout(() => void this.refresh(), status.state === "pending" ? 700 : 5000);
    }
  }

  async setEnabled(enabled: boolean): Promise<EmbedStatus> {
    const status = await api.setEmbed(this.#paperId, enabled);
    this.status = status;
    this.#notify();
    return status;
  }

  destroy(): void {
    this.#destroyed = true;
    clearTimeout(this.#uploadTimer);
    clearTimeout(this.#pollTimer);
    this.#unsubscribe?.();
    this.#listeners.clear();
  }
}

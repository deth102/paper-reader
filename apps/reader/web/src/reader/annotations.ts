/*
 * Danh sách chú thích của một bài báo: thêm/sửa/xóa, tự lưu về máy chủ.
 */
import { t } from "../../../shared/i18n.ts";
import type { Annotation, AnnotationColor, AnnotationDigest, HighlightAnnotation, Rect } from "../../../shared/types.ts";
import { ANNOTATION_TYPE_LABELS, COLORS, HIGHLIGHT_LABELS } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { debounce, uid } from "../util.ts";
import { topOf } from "../../../shared/notes.ts";

export type SaveState = "saved" | "saving" | "error";

type AnnotationPatch = { [K in keyof Annotation]?: unknown } & Record<string, unknown>;

export class AnnotationStore {
  readonly paperId: string;
  items: Annotation[] = [];
  saveState: SaveState = "saved";
  loaded = false;
  /** Phiên bản danh sách trên máy chủ (tăng khi máy chủ nhập chú thích từ file PDF). */
  rev = 0;
  /** Khóa ảnh ô chữ máy chủ đang giữ (để biết ô chữ nào cần vẽ lại ảnh). */
  appearanceKeys: Record<string, string> = {};
  /** Số chú thích vừa nhập lại từ file PDF khi mở bài. */
  importedCount = 0;
  #listeners = new Set<() => void>();
  /** Các lần xóa gần đây (mới nhất ở cuối), để hoàn tác từng bước. */
  #deleted: Annotation[][] = [];
  #save = debounce(() => void this.#persist(false), 500);
  #chain: Promise<void> = Promise.resolve();

  constructor(paperId: string) {
    this.paperId = paperId;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const l of [...this.#listeners]) l();
  }

  async load(): Promise<void> {
    const file = await api.annotations(this.paperId);
    this.items = file.items ?? [];
    this.rev = file.rev ?? 0;
    this.appearanceKeys = file.appearanceKeys ?? {};
    this.importedCount = file.imported ?? 0;
    this.loaded = true;
    this.#notify();
  }

  /** Máy chủ có chú thích mà giao diện chưa biết (vừa nhập từ file PDF): thêm vào, không bỏ gì ở đây. */
  async #mergeFromServer(): Promise<void> {
    const file = await api.annotations(this.paperId);
    const local = new Set(this.items.map((a) => a.id));
    const extra = (file.items ?? []).filter((a) => !local.has(a.id));
    this.rev = file.rev ?? this.rev;
    this.appearanceKeys = file.appearanceKeys ?? this.appearanceKeys;
    if (extra.length) this.items = [...this.items, ...extra];
    this.#notify();
  }

  /**
   * Gửi toàn bộ danh sách hiện tại lên máy chủ. Các lần lưu chạy nối tiếp nhau để bản cũ
   * không bao giờ ghi đè bản mới; riêng lúc rời trang (keepalive) thì gửi ngay.
   */
  #persist(keepalive: boolean): Promise<void> {
    const run = async () => {
      this.saveState = "saving";
      this.#notify();
      try {
        const result = await api.saveAnnotations(this.paperId, this.items, this.rev, keepalive);
        if (result?.reload && !keepalive) await this.#mergeFromServer();
        if (!this.#save.pending()) this.saveState = "saved";
      } catch {
        this.saveState = "error";
      }
      this.#notify();
    };
    if (keepalive) return run();
    this.#chain = this.#chain.then(run);
    return this.#chain;
  }

  #changed(): void {
    this.saveState = "saving";
    this.#notify();
    this.#save();
  }

  /** Lưu ngay (ví dụ trước khi rời trang). */
  flush(keepalive = false): Promise<void> | void {
    if (this.#save.pending()) {
      this.#save.cancel();
      return this.#persist(keepalive);
    }
    if (!keepalive) return this.#chain;
  }

  get(id: string): Annotation | undefined {
    return this.items.find((a) => a.id === id);
  }

  add(annotation: Annotation): Annotation {
    this.items = [...this.items, annotation];
    this.#changed();
    return annotation;
  }

  update(id: string, patch: AnnotationPatch): void {
    let changed = false;
    this.items = this.items.map((a) => {
      if (a.id !== id) return a;
      changed = true;
      return { ...a, ...patch, updatedAt: new Date().toISOString() } as Annotation;
    });
    if (changed) this.#changed();
  }

  remove(ids: string | string[]): Annotation[] {
    const set = new Set(Array.isArray(ids) ? ids : [ids]);
    const removed = this.items.filter((a) => set.has(a.id));
    if (!removed.length) return [];
    this.items = this.items.filter((a) => !set.has(a.id));
    this.#deleted = [...this.#deleted.slice(-29), removed];
    this.#changed();
    return removed;
  }

  /** Còn lần xóa để hoàn tác (nút hoàn tác trên iPad, nơi không có Ctrl+Z). */
  get canUndoDelete(): boolean {
    return this.#deleted.length > 0;
  }

  /** Khôi phục lần xóa gần nhất (gọi nhiều lần để lùi tiếp). */
  undoDelete(): boolean {
    const batch = this.#deleted.pop();
    if (!batch) return false;
    const ids = new Set(this.items.map((a) => a.id));
    this.items = [...this.items, ...batch.filter((a) => !ids.has(a.id))];
    this.#changed();
    return true;
  }

  createHighlight(page: number, rects: Rect[], text: string, color: AnnotationColor, note = "", source: "user" | "ai" = "user"): HighlightAnnotation {
    const now = new Date().toISOString();
    const annotation: HighlightAnnotation = { id: uid("h"), type: "highlight", page, rects, text, color, note, createdAt: now, updatedAt: now, source };
    this.add(annotation);
    return annotation;
  }

  /** Sắp xếp theo trang rồi theo vị trí từ trên xuống. */
  sorted(items = this.items): Annotation[] {
    return [...items].sort((a, b) => a.page - b.page || topOf(a) - topOf(b));
  }
}

export { topOf };

export function leftOf(a: Annotation): number {
  switch (a.type) {
    case "highlight":
      return Math.min(...a.rects.map((r) => r.x), 1);
    case "ink":
      return Math.min(...a.paths.flatMap((p) => p.filter((_v, i) => i % 2 === 0)), 1);
    default:
      return a.x;
  }
}

export function describeAnnotation(a: Annotation): string {
  return a.type === "highlight" ? t(HIGHLIGHT_LABELS[a.color] ?? ANNOTATION_TYPE_LABELS.highlight) : t(ANNOTATION_TYPE_LABELS[a.type]);
}

/** Rút gọn chú thích để gửi cho trợ lý AI (bỏ nét vẽ tay vì không có chữ). */
export function digestAnnotations(items: Annotation[]): AnnotationDigest[] {
  return items.flatMap((a): AnnotationDigest[] => {
    if (a.type === "ink" && !a.note.trim()) return [];
    return [
      {
        page: a.page,
        type: a.type,
        // Tên màu tiếng Việt (gửi cho AI), không dịch.
        color: COLORS[a.color].label,
        text: a.type === "highlight" ? a.text : a.type === "textbox" ? a.text : undefined,
        note: a.note || undefined,
      },
    ];
  });
}

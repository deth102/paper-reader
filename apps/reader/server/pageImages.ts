/*
 * Ảnh chụp các trang (JPEG) cho chế độ "chữ + ảnh trang", dùng khi PDF quá lớn để gửi nguyên file
 * và khi hỏi bằng Codex (Codex không nhận file PDF).
 * Giao diện vẽ ảnh bằng PDF.js rồi gửi lên; lưu ở papers/<id>/page-images/ để dùng lại.
 */
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { t } from "../shared/i18n.ts";
import { MAX_PAGE_IMAGES, PAGE_IMAGES_MAX_BYTES } from "../shared/types.ts";
import { RequestError } from "./errors.ts";
import { readJson, renameWithRetry, writeJson } from "./storage.ts";

interface PageImageIndex {
  version: 1;
  /** Cạnh dài của ảnh (px); đổi kích thước thì bộ ảnh cũ bị bỏ. */
  longEdge: number;
  /** Số trang → dung lượng ảnh (byte). */
  pages: Record<string, number>;
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function fileName(page: number): string {
  return `p${String(page).padStart(4, "0")}.jpg`;
}

export class PageImageStore {
  readonly #paperDir: (id: string) => string;
  readonly #locks = new Map<string, Promise<unknown>>();

  constructor(paperDir: (id: string) => string) {
    this.#paperDir = paperDir;
  }

  #dir(id: string): string {
    return join(this.#paperDir(id), "page-images");
  }

  #index(id: string): Promise<PageImageIndex | null> {
    return readJson<PageImageIndex | null>(join(this.#dir(id), "index.json"), null);
  }

  #lock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = (this.#locks.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
    this.#locks.set(id, run);
    void run.finally(() => {
      if (this.#locks.get(id) === run) this.#locks.delete(id);
    }).catch(() => {});
    return run;
  }

  async list(id: string): Promise<{ longEdge: number | null; pages: number[] }> {
    const index = await this.#index(id);
    if (!index) return { longEdge: null, pages: [] };
    return { longEdge: index.longEdge, pages: Object.keys(index.pages).map(Number).sort((a, b) => a - b) };
  }

  async save(id: string, page: number, longEdge: number, bytes: Uint8Array): Promise<void> {
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE_IMAGES) throw new RequestError(t("Số trang không hợp lệ."));
    if (!Number.isInteger(longEdge) || longEdge < 200 || longEdge > 4000) throw new RequestError(t("Kích thước ảnh không hợp lệ."));
    if (bytes.length > MAX_IMAGE_BYTES) throw new RequestError(t("Ảnh trang quá lớn."), 413);
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new RequestError(t("Ảnh trang không phải JPEG."));
    await this.#lock(id, async () => {
      const dir = this.#dir(id);
      let index = await this.#index(id);
      if (!index || index.longEdge !== longEdge) {
        await rm(dir, { recursive: true, force: true });
        index = { version: 1, longEdge, pages: {} };
      }
      await mkdir(dir, { recursive: true });
      const target = join(dir, fileName(page));
      const tmp = `${target}.${process.pid}.tmp`;
      await writeFile(tmp, bytes);
      await renameWithRetry(tmp, target);
      index.pages[String(page)] = bytes.length;
      await writeJson(join(dir, "index.json"), index);
    });
  }

  /**
   * Đường dẫn ảnh của các trang 1..numPages theo thứ tự, dừng khi vượt giới hạn số ảnh hoặc dung lượng
   * (Claude nhận nội dung ảnh, Codex nhận đường dẫn file).
   */
  async files(id: string, numPages: number): Promise<{ page: number; path: string }[]> {
    const index = await this.#index(id);
    if (!index) return [];
    const out: { page: number; path: string }[] = [];
    let total = 0;
    for (let page = 1; page <= Math.min(numPages, MAX_PAGE_IMAGES); page++) {
      if (!index.pages[String(page)]) continue;
      const path = join(this.#dir(id), fileName(page));
      let size: number;
      try {
        size = (await stat(path)).size;
      } catch {
        continue;
      }
      if (total + size > PAGE_IMAGES_MAX_BYTES) break;
      total += size;
      out.push({ page, path });
    }
    return out;
  }
}

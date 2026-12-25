/*
 * Chụp ảnh các trang bằng PDF.js và gửi lên máy chủ (dùng cho chế độ "chữ + ảnh trang",
 * khi file PDF quá lớn để gửi nguyên file cho Claude, và khi hỏi bằng Codex vốn không đọc thẳng file PDF).
 * Ảnh đã có trên máy chủ thì không chụp lại.
 * Trên iPad (qua mạng, có khi là 3G) ảnh nhỏ hơn một bậc để gửi lên máy tính nhanh hơn; bộ ảnh nét hơn
 * mà máy tính đã chụp thì vẫn dùng lại.
 */
import { MAX_PAGE_IMAGES } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { isRemote } from "../store.ts";
import type { PdfView } from "./pdfView.ts";

/** Cạnh dài (px) của ảnh trang: bài dài thì nhỏ hơn để vừa giới hạn của AI; trên iPad nhỏ thêm một bậc. */
export function pageImageEdge(numPages: number, remote: boolean): number {
  if (remote) return numPages > 50 ? 850 : 1000;
  return numPages > 50 ? 1000 : 1200;
}

/** Trả về số trang có ảnh. */
export async function preparePageImages(
  paperId: string,
  view: PdfView,
  onProgress: (done: number, total: number) => void,
): Promise<number> {
  const total = Math.min(view.numPages, MAX_PAGE_IMAGES);
  if (!total) return 0;
  const wanted = pageImageEdge(view.numPages, isRemote());
  const existing = await api.pageImages(paperId).catch(() => ({ longEdge: null, pages: [] as number[] }));
  // Bộ ảnh có sẵn không nhỏ hơn mức cần (ví dụ máy tính đã chụp nét hơn) thì dùng tiếp, chỉ chụp thêm trang thiếu.
  const best = pageImageEdge(view.numPages, false);
  const longEdge = existing.longEdge !== null && existing.longEdge >= wanted && existing.longEdge <= best ? existing.longEdge : wanted;
  const have = new Set(existing.longEdge === longEdge ? existing.pages : []);
  onProgress(0, total);
  for (let page = 1; page <= total; page++) {
    if (!have.has(page)) {
      const jpeg = await view.pageImage(page, longEdge);
      await api.savePageImage(paperId, page, longEdge, jpeg);
    }
    onProgress(page, total);
  }
  return total;
}

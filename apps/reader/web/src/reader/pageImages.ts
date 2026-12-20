/*
 * Chụp ảnh các trang bằng PDF.js và gửi lên máy chủ (dùng cho chế độ "chữ + ảnh trang",
 * khi file PDF quá lớn để gửi nguyên file cho Claude). Ảnh đã có trên máy chủ thì không chụp lại.
 */
import { MAX_PAGE_IMAGES } from "../../../shared/types.ts";
import { api } from "../api.ts";
import type { PdfView } from "./pdfView.ts";

/** Trả về số trang có ảnh. */
export async function preparePageImages(
  paperId: string,
  view: PdfView,
  onProgress: (done: number, total: number) => void,
): Promise<number> {
  const total = Math.min(view.numPages, MAX_PAGE_IMAGES);
  if (!total) return 0;
  // Bài dài thì ảnh nhỏ hơn một chút để vừa giới hạn của Claude.
  const longEdge = view.numPages > 50 ? 1000 : 1200;
  const existing = await api.pageImages(paperId).catch(() => ({ longEdge: null, pages: [] as number[] }));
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

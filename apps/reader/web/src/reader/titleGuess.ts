/*
 * Đoán tên bài từ trang đầu PDF: dòng chữ lớn nhất ở nửa trên trang (bỏ qua tên tạp chí, số tập...).
 * Chỉ dùng khi tên bài còn lấy từ tên file; tên Claude đọc được hay tên bạn tự đặt luôn được ưu tiên hơn.
 */
import type { PDFDocumentProxy } from "pdfjs-dist";

interface TextItemLike {
  str: string;
  transform: number[];
}

/** Dòng đầu trang thường gặp không phải tên bài. */
const NOT_TITLE =
  /^(arxiv|preprint|journal|proceedings|transactions|letters|conference|symposium|workshop|vol\.?\s|volume|issue|doi|https?:|www\.|elsevier|springer|ieee|acm|mdpi|wiley|taylor|sciencedirect|contents lists|available online|research article|original article|review article|article|review|abstract|keywords|received|accepted|published|copyright|©)/i;

function plausible(text: string): boolean {
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return text.length >= 8 && text.length <= 300 && words.length >= 2 && !NOT_TITLE.test(text);
}

function clean(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s*[*†‡§¶]+\s*$/u, "")
    .trim();
}

export async function guessTitleFromPdf(doc: PDFDocumentProxy): Promise<string | null> {
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = (content.items as TextItemLike[])
      .filter((it) => typeof it.str === "string" && it.str.trim() && Array.isArray(it.transform))
      .map((it) => ({
        text: it.str,
        size: Math.round(Math.hypot(it.transform[2] ?? 0, it.transform[3] ?? 0) * 10) / 10,
        x: it.transform[4] ?? 0,
        y: viewport.height - (it.transform[5] ?? 0),
      }))
      .filter((it) => it.y < viewport.height * 0.62 && it.size > 0);
    if (!items.length) return null;

    // Thử từ cỡ chữ lớn nhất xuống dần (bỏ chữ cái đầu đoạn phóng to, tên tạp chí...).
    const sizes = [...new Set(items.filter((it) => it.text.trim().length >= 2).map((it) => it.size))].sort((a, b) => b - a).slice(0, 4);
    for (const size of sizes) {
      const big = items.filter((it) => Math.abs(it.size - size) <= size * 0.08).sort((a, b) => a.y - b.y || a.x - b.x);
      if (!big.length) continue;
      // Gom thành dòng, rồi lấy các dòng liền nhau từ dòng đầu tiên.
      const lines: { y: number; parts: typeof big }[] = [];
      for (const it of big) {
        const line = lines.find((l) => Math.abs(l.y - it.y) < size * 0.5);
        if (line) line.parts.push(it);
        else lines.push({ y: it.y, parts: [it] });
      }
      lines.sort((a, b) => a.y - b.y);
      const picked: string[] = [];
      let lastY = lines[0]!.y;
      for (const line of lines) {
        if (picked.length && line.y - lastY > size * 2.2) break;
        const text = clean(
          line.parts
            .sort((a, b) => a.x - b.x)
            .map((p) => p.text)
            .join(" "),
        );
        if (!picked.length && !plausible(text) && text.length < 8) continue;
        picked.push(text);
        lastY = line.y;
        if (picked.join(" ").length > 260) break;
      }
      const title = clean(picked.join(" ").replace(/-\s+(\p{Ll})/gu, "$1"));
      if (plausible(title)) return title;
    }
    return null;
  } catch {
    return null;
  }
}

/*
 * Mã bài trong câu trả lời "Hỏi các bài đã đọc": Claude ghi [bài f-a1b2c3d4e5] hoặc [bài f-a1b2c3d4e5, tr. 5];
 * giao diện biến chúng thành nút mở đúng bài (và đúng trang). Hàm thuần, không phụ thuộc DOM.
 */

export interface PaperRef {
  id: string;
  page?: number;
  endPage?: number;
}

/** Một mẩu chữ thường, hoặc một tham chiếu tới bài. */
export type PaperRefPiece = string | { ref: PaperRef };

const ID = String.raw`f-[a-z0-9]{6,32}`;
const PAGE = String.raw`(?:\s*[,;:·]?\s*(?:tr\.|trang|pp?\.|page)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?)?`;
/** "bài f-a1b2c3d4e5, tr. 5" (chữ "bài" và số trang không bắt buộc). */
const REF_RE = new RegExp(String.raw`(?<![A-Za-z0-9-])(?:(?:bài|bai|paper)\s*:?\s*)?(${ID})(?![A-Za-z0-9])${PAGE}`, "gi"); // i18n-skip: regex
const BRACKET_RE = /\[([^[\]\n]{3,300})\]/g;

function toRef(id: string, start?: string, end?: string): PaperRef {
  const page = start ? Number(start) : undefined;
  const endPage = end ? Number(end) : undefined;
  return {
    id,
    ...(page && page >= 1 ? { page } : {}),
    ...(page && endPage && endPage > page ? { endPage } : {}),
  };
}

/** Tách mã bài đứng trần (không trong ngoặc vuông) trong một đoạn chữ. */
function splitBare(text: string, isKnown: (id: string) => boolean, out: PaperRefPiece[]): void {
  let last = 0;
  for (const match of text.matchAll(REF_RE)) {
    const id = match[1]!;
    if (!isKnown(id)) continue;
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    out.push({ ref: toRef(id, match[2], match[3]) });
    last = index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
}

/**
 * Tách các tham chiếu tới bài trong một đoạn chữ. `isKnown` kiểm tra mã có phải bài trong thư viện không
 * (mã lạ, ví dụ Claude ghi nhầm, được giữ nguyên là chữ).
 * Ngoặc vuông chỉ chứa mã bài, ví dụ "[bài A, tr. 3; bài B]", được thay hẳn bằng các nút.
 */
export function splitPaperRefs(text: string, isKnown: (id: string) => boolean): PaperRefPiece[] {
  const out: PaperRefPiece[] = [];
  let last = 0;
  for (const match of text.matchAll(BRACKET_RE)) {
    const inner = match[1]!;
    const refs: PaperRef[] = [];
    let rest = inner;
    for (const ref of inner.matchAll(REF_RE)) {
      if (!isKnown(ref[1]!)) continue;
      refs.push(toRef(ref[1]!, ref[2], ref[3]));
      rest = rest.replace(ref[0], " ");
    }
    // Trong ngoặc còn chữ khác (ví dụ "[xem bài A để biết thêm]"): giữ nguyên chữ, chỉ đổi mã thành nút.
    const leftover = rest.split(/[\s,;·]+/).filter((w) => w && !/^(và|and)$/i.test(w));
    if (!refs.length || leftover.length) continue;
    const index = match.index ?? 0;
    if (index > last) splitBare(text.slice(last, index), isKnown, out);
    for (const ref of refs) out.push({ ref });
    last = index + match[0].length;
  }
  if (last < text.length) splitBare(text.slice(last), isKnown, out);
  return out.filter((piece) => piece !== "");
}

/** Các mã bài (không trùng, theo thứ tự xuất hiện) được nhắc tới trong câu trả lời. */
export function referencedPaperIds(text: string, isKnown: (id: string) => boolean): string[] {
  const ids: string[] = [];
  for (const piece of splitPaperRefs(text, isKnown)) {
    if (typeof piece !== "string" && !ids.includes(piece.ref.id)) ids.push(piece.ref.id);
  }
  return ids;
}

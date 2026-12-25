/**
 * Khối nội dung tối thiểu mà `renderAnswer` cần. Khớp với content block của
 * Anthropic SDK lẫn bản rút gọn mà app desktop lưu lại.
 */
export interface RenderableBlock {
  type: string;
  text?: string;
  citations?: readonly unknown[] | null;
}

export interface RenderOptions {
  /**
   * Tài liệu được gửi dạng "custom content" mà mỗi content block là một trang
   * (block 0 = trang 1). Khi đó trích dẫn `content_block_location` được đổi ra số trang.
   */
  contentBlocksArePages?: boolean;
}

/** Một trích dẫn đã chuẩn hóa để hiển thị. */
export interface CitationRef {
  /** Trang bắt đầu, đánh số từ 1 (trang vật lý trong PDF). Không có với tài liệu text. */
  startPage?: number;
  /** Trang kết thúc (bao gồm), đánh số từ 1. */
  endPage?: number;
  citedText: string;
}

export interface RenderedAnswer {
  /**
   * Markdown của câu trả lời; mỗi trích dẫn được thay bằng một marker
   * `⟦c:N⟧` (N là chỉ số trong `citations`). UI thay marker bằng chip bấm được.
   */
  markdown: string;
  citations: CitationRef[];
}

export const CITATION_MARKER_RE = /⟦c:(\d+)⟧/g;

/**
 * Với PDF, API trả về `page_location` với `end_page_number` là trang kết thúc
 * KHÔNG bao gồm (exclusive). Chuẩn hóa thành khoảng bao gồm cả hai đầu.
 */
function toRef(citation: unknown, options: RenderOptions): CitationRef | null {
  const c = citation as {
    type?: string;
    cited_text?: string;
    start_page_number?: number;
    end_page_number?: number;
    start_block_index?: number;
    end_block_index?: number;
  };
  if (c.type === "page_location" && typeof c.start_page_number === "number") {
    const start = c.start_page_number;
    const endExclusive = c.end_page_number ?? start + 1;
    return {
      startPage: start,
      endPage: Math.max(start, endExclusive - 1),
      citedText: c.cited_text ?? "",
    };
  }
  if (
    c.type === "content_block_location" &&
    options.contentBlocksArePages &&
    typeof c.start_block_index === "number"
  ) {
    // end_block_index cũng là chỉ số KHÔNG bao gồm; block i là trang i + 1.
    const start = c.start_block_index + 1;
    const endExclusive = c.end_block_index ?? c.start_block_index + 1;
    return {
      startPage: start,
      endPage: Math.max(start, endExclusive),
      citedText: c.cited_text ?? "",
    };
  }
  if (c.type === "char_location" || c.type === "content_block_location") {
    return { citedText: c.cited_text ?? "" };
  }
  return null;
}

function refKey(ref: CitationRef): string {
  return `${ref.startPage ?? ""}-${ref.endPage ?? ""}-${ref.citedText}`;
}

/**
 * Ghép các text block (đã bị API cắt nhỏ quanh trích dẫn) thành một chuỗi
 * Markdown liền mạch, chèn marker trích dẫn ngay sau đoạn được trích.
 * Các block không phải text (thinking, fallback...) bị bỏ qua.
 */
export function renderAnswer(
  blocks: readonly RenderableBlock[],
  options: RenderOptions = {},
): RenderedAnswer {
  const citations: CitationRef[] = [];
  const indexByKey = new Map<string, number>();
  let markdown = "";

  for (const block of blocks) {
    if (block.type !== "text") continue;
    let text = block.text ?? "";
    const markers: string[] = [];
    const seenPages = new Set<string>();
    for (const raw of block.citations ?? []) {
      const ref = toRef(raw, options);
      if (!ref) continue;
      // Gộp các trích dẫn cùng khoảng trang trong một block thành một chip.
      const pageKey =
        ref.startPage !== undefined ? `${ref.startPage}-${ref.endPage}` : null;
      if (pageKey && seenPages.has(pageKey)) continue;
      if (pageKey) seenPages.add(pageKey);
      const key = refKey(ref);
      let index = indexByKey.get(key);
      if (index === undefined) {
        index = citations.length;
        citations.push(ref);
        indexByKey.set(key, index);
      }
      markers.push(`⟦c:${index}⟧`);
    }
    if (markers.length > 0) {
      // Chèn marker trước khoảng trắng/xuống dòng ở cuối để không phá cấu trúc Markdown.
      const match = /\s*$/.exec(text);
      const cut = match ? match.index : text.length;
      text = text.slice(0, cut) + markers.join("") + text.slice(cut);
    }
    markdown += text;
  }

  return { markdown, citations };
}

/** Chữ trong nhãn trích dẫn. Mặc định tiếng Việt (cũng là chữ gửi cho AI); giao diện tiếng Anh truyền bản đã dịch. */
export interface CitationWords {
  /** Viết tắt của "trang", ví dụ "tr." hoặc "p.". */
  page: string;
  /** Nhãn khi trích dẫn không có số trang. */
  quote: string;
}

export const VI_CITATION_WORDS: CitationWords = { page: "tr.", quote: "trích" };

/** Nhãn ngắn cho chip trích dẫn, ví dụ "tr. 5" hoặc "tr. 5–6". */
export function citationLabel(ref: CitationRef, words: CitationWords = VI_CITATION_WORDS): string {
  if (ref.startPage === undefined) return words.quote;
  if (ref.endPage !== undefined && ref.endPage !== ref.startPage) {
    return `${words.page} ${ref.startPage}–${ref.endPage}`;
  }
  return `${words.page} ${ref.startPage}`;
}

/** Thay marker bằng chữ thường, ví dụ "(tr. 5)" — dùng khi xuất note. */
export function replaceMarkersWithText(rendered: RenderedAnswer, words: CitationWords = VI_CITATION_WORDS): string {
  return rendered.markdown.replace(CITATION_MARKER_RE, (_m, i: string) => {
    const ref = rendered.citations[Number(i)];
    return ref ? ` (${citationLabel(ref, words)})` : "";
  });
}

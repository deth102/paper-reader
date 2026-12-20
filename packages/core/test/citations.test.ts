import { describe, expect, it } from "vitest";
import {
  citationLabel,
  renderAnswer,
  replaceMarkersWithText,
} from "../src/citations.ts";
import type { RenderableBlock } from "../src/citations.ts";

function textBlock(text: string, citations: unknown[] | null = null): RenderableBlock {
  return { type: "text", text, citations } as RenderableBlock;
}

function pageCite(start: number, endExclusive: number, cited = "x") {
  return {
    type: "page_location",
    cited_text: cited,
    document_index: 0,
    document_title: "Paper",
    start_page_number: start,
    end_page_number: endExclusive,
    file_id: null,
  };
}

describe("renderAnswer", () => {
  it("ghép các text block và chèn marker sau đoạn được trích", () => {
    const result = renderAnswer([
      textBlock("### 1. TL;DR\n"),
      textBlock("Bài báo đề xuất Transformer", [pageCite(1, 2, "We propose")]),
      textBlock(".\n"),
    ]);
    expect(result.markdown).toBe("### 1. TL;DR\nBài báo đề xuất Transformer⟦c:0⟧.\n");
    expect(result.citations).toEqual([
      { startPage: 1, endPage: 1, citedText: "We propose" },
    ]);
  });

  it("đặt marker trước xuống dòng ở cuối block để không phá Markdown", () => {
    const result = renderAnswer([
      textBlock("- BLEU 28.4 trên WMT14\n\n", [pageCite(8, 9)]),
      textBlock("### 6. Đóng góp\n"),
    ]);
    expect(result.markdown).toBe("- BLEU 28.4 trên WMT14⟦c:0⟧\n\n### 6. Đóng góp\n");
  });

  it("chuyển end_page_number (không bao gồm) thành khoảng bao gồm", () => {
    const result = renderAnswer([textBlock("Hai trang", [pageCite(5, 7)])]);
    expect(result.citations[0]).toMatchObject({ startPage: 5, endPage: 6 });
    expect(citationLabel(result.citations[0]!)).toBe("tr. 5–6");
  });

  it("gộp trích dẫn cùng trang trong một block và dùng lại chỉ số giữa các block", () => {
    const same = pageCite(3, 4, "same");
    const result = renderAnswer([
      textBlock("A", [same, pageCite(3, 4, "other text same page")]),
      textBlock(" B", [same]),
    ]);
    expect(result.markdown).toBe("A⟦c:0⟧ B⟦c:0⟧");
    expect(result.citations).toHaveLength(1);
  });

  it("bỏ qua thinking block và hỗ trợ trích dẫn dạng text (không có trang)", () => {
    const result = renderAnswer([
      { type: "thinking", thinking: "", signature: "sig" } as any,
      textBlock("Ý chính", [
        { type: "char_location", cited_text: "abc", start_char_index: 0, end_char_index: 3 },
      ]),
    ]);
    expect(result.markdown).toBe("Ý chính⟦c:0⟧");
    expect(citationLabel(result.citations[0]!)).toBe("trích");
  });

  it("replaceMarkersWithText thay marker bằng (tr. N)", () => {
    const rendered = renderAnswer([textBlock("Kết quả tốt", [pageCite(4, 5)])]);
    expect(replaceMarkersWithText(rendered)).toBe("Kết quả tốt (tr. 4)");
  });

  it("đổi content_block_location ra số trang khi mỗi block là một trang", () => {
    const cite = {
      type: "content_block_location",
      cited_text: "SGW reaches 97.3%",
      document_index: 0,
      start_block_index: 2,
      end_block_index: 4,
    };
    const asPages = renderAnswer([textBlock("Kết quả", [cite])], { contentBlocksArePages: true });
    expect(asPages.citations).toEqual([
      { startPage: 3, endPage: 4, citedText: "SGW reaches 97.3%" },
    ]);
    // Mặc định (không bật tùy chọn) thì không có số trang.
    const plain = renderAnswer([textBlock("Kết quả", [cite])]);
    expect(plain.citations[0]?.startPage).toBeUndefined();
  });

  it("nhận block rút gọn (chỉ type/text/citations)", () => {
    const result = renderAnswer([{ type: "text", text: "Một ý", citations: [pageCite(2, 3)] }]);
    expect(result.markdown).toBe("Một ý⟦c:0⟧");
  });
});

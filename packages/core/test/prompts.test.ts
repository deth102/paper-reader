import { describe, expect, it } from "vitest";
import { buildAnnotationsPrompt, buildSummaryPrompt, SUMMARY_PROMPT } from "../src/prompts.ts";

describe("buildAnnotationsPrompt", () => {
  it("liệt kê chú thích kèm trang, đoạn chọn và ghi chú", () => {
    const prompt = buildAnnotationsPrompt(
      [
        { page: 2, label: "bôi màu Đỏ", text: "  The SGW loss  ", note: "chưa hiểu lambda" },
        { page: 3, label: "ghi chú", note: "So sánh với baseline" },
      ],
      "Giải thích các đoạn tôi bôi đỏ",
    );
    expect(prompt).toContain("1. [Trang 2, bôi màu Đỏ]");
    expect(prompt).toContain("«The SGW loss»");
    expect(prompt).toContain("Ghi chú của người đọc: chưa hiểu lambda");
    expect(prompt).toContain("2. [Trang 3, ghi chú]");
    expect(prompt.endsWith("Yêu cầu: Giải thích các đoạn tôi bôi đỏ")).toBe(true);
  });

  it("có yêu cầu mặc định khi không có câu hỏi", () => {
    expect(buildAnnotationsPrompt([{ page: 1, label: "bôi màu Vàng", text: "x" }])).toContain(
      "Giải thích lần lượt từng đoạn",
    );
  });
});

describe("buildSummaryPrompt", () => {
  it("mặc định ngắn gọn, có bản chi tiết; đủ 8 mục", () => {
    const short = buildSummaryPrompt();
    const detailed = buildSummaryPrompt("detailed");
    expect(short).toBe(SUMMARY_PROMPT);
    expect(short).toContain("350–550 từ");
    expect(short).toContain("Không chia mục con");
    expect(detailed).toContain("900–1400 từ");
    expect(detailed).not.toContain("350–550 từ");
    for (const prompt of [short, detailed]) expect(prompt.match(/^### /gm)?.length).toBe(8);
  });
});

describe("đồ thị kiến thức và hỏi thư viện", () => {
  it("prompt dựng đồ thị liệt kê tên đã có để bài mới nối vào thư viện", async () => {
    const { buildGraphPrompt, buildPaperNotesContext } = await import("../src/prompts.ts");
    const pdf = buildGraphPrompt({ topics: ["Digital Twin"], concepts: ["LSTM", 'Say "hi"'] }, "pdf");
    expect(pdf).toContain('Chủ đề đã có trong thư viện: "Digital Twin"');
    expect(pdf).toContain(`"LSTM", "Say 'hi'"`);
    expect(pdf).toContain("toàn văn bài báo");
    expect(pdf).toContain("improves_on");
    const notes = buildGraphPrompt({ topics: [], concepts: [] }, "notes");
    expect(notes).toContain("(chưa có)");
    expect(notes).toContain("chỉ có ghi chú");
    const context = buildPaperNotesContext({ title: "T", year: "2026", summary: "S (tr. 2)", qa: [{ question: "Q?", answer: "A" }], highlights: "" });
    expect(context).toContain("Tiêu đề: T");
    expect(context).toContain("### Hỏi 1: Q?");
    expect(context).not.toContain("đã đánh dấu");
  });

  it("prompt hỏi thư viện yêu cầu ghi mã bài", async () => {
    const { buildLibrarySystemPrompt, buildLibraryAskPrompt } = await import("../src/prompts.ts");
    expect(buildLibrarySystemPrompt("vi")).toContain("[bài f-a1b2c3d4e5]");
    expect(buildLibraryAskPrompt("ctx", " Hỏi? ")).toBe("Ghi chú thư viện liên quan tới câu hỏi:\n\nctx\n\nCâu hỏi: Hỏi?");
    expect(buildLibraryAskPrompt("", "Hỏi?")).toBe("Câu hỏi: Hỏi?");
  });
});

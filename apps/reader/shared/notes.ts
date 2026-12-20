/*
 * Đổi lịch sử hỏi đáp và chú thích thành Markdown (dùng chung cho xuất file ở giao diện
 * và ghi chú gửi cho Claude khi dựng đồ thị ở máy chủ). Hàm thuần, không phụ thuộc DOM hay Node.
 */
import { renderAnswer, replaceMarkersWithText } from "@paper-reader/core/citations";
import { type Annotation, type AnswerBlock, type ChatTurn, COLORS, type DocMode } from "./types.ts";

export function renderOptions(docMode?: DocMode) {
  // Chế độ văn bản và chữ + ảnh trang: mỗi content block của tài liệu là một trang.
  return { contentBlocksArePages: docMode === "text" || docMode === "pages" };
}

/** Markdown thuần của câu trả lời, trích dẫn đổi thành "(tr. N)" (dùng cho ghi chú, xuất file). */
export function answerToMarkdown(blocks: readonly AnswerBlock[], docMode?: DocMode): string {
  return replaceMarkersWithText(renderAnswer(blocks, renderOptions(docMode))).trim();
}

/** Vị trí theo chiều dọc của chú thích trên trang (để sắp xếp từ trên xuống). */
export function topOf(a: Annotation): number {
  switch (a.type) {
    case "highlight":
      return Math.min(...a.rects.map((r) => r.y), 1);
    case "ink":
      return Math.min(...a.paths.flatMap((p) => p.filter((_v, i) => i % 2 === 1)), 1);
    default:
      return a.y;
  }
}

export function turnTitle(turn: Pick<ChatTurn, "kind" | "mode" | "selection" | "annotationCount" | "question">): string {
  switch (turn.kind) {
    case "summary":
      return "Tóm tắt bài báo";
    case "explain":
      return turn.mode === "math"
        ? `Giải thích công thức (tr. ${turn.selection?.page})`
        : turn.mode === "translate-explain"
          ? `Dịch và giải thích (tr. ${turn.selection?.page})`
          : `Giải thích đoạn (tr. ${turn.selection?.page})`;
    case "annotations":
      return `Hỏi về ${turn.annotationCount ?? 0} chú thích${turn.question ? `: ${turn.question}` : ""}`;
    default:
      return turn.question ?? "Câu hỏi";
  }
}

const COLOR_EMOJI: Record<string, string> = {
  yellow: "🟨",
  red: "🟥",
  green: "🟩",
  blue: "🟦",
  purple: "🟪",
  orange: "🟧",
};

function indent(text: string, prefix = "  "): string {
  return text
    .split("\n")
    .map((line) => (line ? prefix + line : line))
    .join("\n");
}

/** Chú thích → Markdown, nhóm theo trang. `headingLevel` là cấp tiêu đề của từng trang. */
export function annotationsToMarkdown(annotations: readonly Annotation[], headingLevel = 3): string {
  const byPage = new Map<number, Annotation[]>();
  for (const a of [...annotations].sort((x, y) => x.page - y.page || topOf(x) - topOf(y))) {
    const list = byPage.get(a.page) ?? [];
    list.push(a);
    byPage.set(a.page, list);
  }
  const hashes = "#".repeat(headingLevel);
  const out: string[] = [];
  for (const [page, list] of byPage) {
    out.push(`${hashes} Trang ${page}`, "");
    for (const a of list) {
      const emoji = COLOR_EMOJI[a.color] ?? "▪️";
      const color = COLORS[a.color]?.label ?? "";
      if (a.type === "highlight") {
        out.push(`- ${emoji} **Bôi màu ${color.toLowerCase()}:** «${a.text}»`);
        if (a.note.trim()) out.push(indent(`- Ghi chú:\n${indent(a.note.trim())}`));
      } else if (a.type === "note") {
        out.push(`- 🗒️ **Ghi chú:**`, indent(a.note.trim() || "(trống)"));
      } else if (a.type === "textbox") {
        out.push(`- 🔤 **Ô chữ:** ${a.text.replace(/\n/g, " ")}`);
        if (a.note.trim()) out.push(indent(`- Ghi chú: ${a.note.trim()}`));
      } else {
        out.push(`- ✏️ **Vẽ tay** (${a.paths.length} nét, màu ${color.toLowerCase()})`);
        if (a.note.trim()) out.push(indent(`- Ghi chú: ${a.note.trim()}`));
      }
    }
    out.push("");
  }
  return out.join("\n").trim();
}

/** Lượt tóm tắt mới nhất đã xong (nếu có). */
export function latestSummary(turns: readonly ChatTurn[]): ChatTurn | undefined {
  return [...turns].reverse().find((t) => t.kind === "summary" && t.status === "done" && t.answer.length > 0);
}

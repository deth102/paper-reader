/*
 * Đổi lịch sử hỏi đáp và chú thích thành Markdown (dùng chung cho xuất file ở giao diện
 * và ghi chú gửi cho Claude khi dựng đồ thị ở máy chủ). Hàm thuần, không phụ thuộc DOM hay Node.
 */
import { type CitationWords, renderAnswer, replaceMarkersWithText } from "@paper-reader/core/citations";
import { t, withLanguage } from "./i18n.ts";
import { type Annotation, type AnswerBlock, type ChatTurn, COLORS, type DocMode, HIGHLIGHT_LABELS, INK_LABELS } from "./types.ts";

export function renderOptions(docMode?: DocMode) {
  // Chế độ văn bản và chữ + ảnh trang: mỗi content block của tài liệu là một trang.
  return { contentBlocksArePages: docMode === "text" || docMode === "pages" };
}

/**
 * Markdown thuần của câu trả lời, trích dẫn đổi thành "(tr. N)" (dùng cho ghi chú, xuất file).
 * `words` mặc định tiếng Việt (lịch sử, ghi chú gửi cho AI); giao diện truyền uiCitationWords().
 */
export function answerToMarkdown(blocks: readonly AnswerBlock[], docMode?: DocMode, words?: CitationWords): string {
  return replaceMarkersWithText(renderAnswer(blocks, renderOptions(docMode)), words).trim();
}

/** Chữ của nhãn trích dẫn theo ngôn ngữ giao diện ("tr. 5" / "p. 5"). */
export function uiCitationWords(): CitationWords {
  return { page: t("tr."), quote: t("trích") };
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
      return t("Tóm tắt bài báo");
    case "explain":
      return turn.mode === "math"
        ? t("Giải thích công thức (tr. {page})", { page: turn.selection?.page ?? "?" })
        : turn.mode === "translate-explain"
          ? t("Dịch và giải thích (tr. {page})", { page: turn.selection?.page ?? "?" })
          : t("Giải thích đoạn (tr. {page})", { page: turn.selection?.page ?? "?" });
    case "annotations":
      return t("Hỏi về {n} chú thích", { n: turn.annotationCount ?? 0 }) + (turn.question ? `: ${turn.question}` : "");
    default:
      return turn.question ?? t("Câu hỏi");
  }
}

/** Yêu cầu của một lượt hỏi đáp, kèm đoạn đã chọn (rút gọn): dùng cho lịch sử và ghi chú gửi cho AI (luôn tiếng Việt). */
export function turnRequestText(turn: Pick<ChatTurn, "kind" | "mode" | "selection" | "annotationCount" | "question">): string {
  return [withLanguage("vi", () => turnTitle(turn)), turn.selection ? `«${turn.selection.text.replace(/\s+/g, " ").slice(0, 400)}»` : ""].filter(Boolean).join(" ");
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

/**
 * Chú thích → Markdown, nhóm theo trang. `headingLevel` là cấp tiêu đề của từng trang.
 * Chữ theo ngôn ngữ giao diện (xuất file); ghi chú gửi cho AI thì gọi trong withLanguage("vi", …).
 */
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
    out.push(`${hashes} ${t("Trang {page}", { page })}`, "");
    const noteLabel = t("Ghi chú");
    for (const a of list) {
      const emoji = COLOR_EMOJI[a.color] ?? "▪️";
      const known = a.color in COLORS;
      if (a.type === "highlight") {
        const label = known ? t(HIGHLIGHT_LABELS[a.color as keyof typeof HIGHLIGHT_LABELS]) : t("Bôi màu");
        out.push(`- ${emoji} **${label}:** «${a.text}»`);
        if (a.note.trim()) out.push(indent(`- ${noteLabel}:\n${indent(a.note.trim())}`));
      } else if (a.type === "note") {
        out.push(`- 🗒️ **${noteLabel}:**`, indent(a.note.trim() || t("(trống)")));
      } else if (a.type === "textbox") {
        out.push(`- 🔤 **${t("Ô chữ")}:** ${a.text.replace(/\n/g, " ")}`);
        if (a.note.trim()) out.push(indent(`- ${noteLabel}: ${a.note.trim()}`));
      } else {
        const ink = known ? t(INK_LABELS[a.color as keyof typeof INK_LABELS], { n: a.paths.length }) : t("Vẽ tay");
        out.push(`- ✏️ **${t("Vẽ tay")}** (${ink})`);
        if (a.note.trim()) out.push(indent(`- ${noteLabel}: ${a.note.trim()}`));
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

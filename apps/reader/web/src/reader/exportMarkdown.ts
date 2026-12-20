import { annotationsToMarkdown, answerToMarkdown, turnTitle } from "../../../shared/notes.ts";
import type { Annotation, ChatTurn, PaperRecord } from "../../../shared/types.ts";

export { annotationsToMarkdown, turnTitle };

export function buildMarkdownExport(paper: PaperRecord, annotations: Annotation[], turns: ChatTurn[], includeChat: boolean): string {
  const lines: string[] = [`# ${paper.title}`, ""];
  const meta = [paper.authors, paper.year].filter(Boolean).join(" · ");
  if (meta) lines.push(meta, "");
  lines.push(`_Xuất từ Paper Reader ngày ${new Date().toLocaleDateString("vi-VN")}._`, "");

  const done = turns.filter((t) => t.status === "done" && t.answer.length);
  const summary = [...done].reverse().find((t) => t.kind === "summary");
  if (summary) {
    lines.push("## Tóm tắt (trợ lý AI)", "", answerToMarkdown(summary.answer, summary.docMode), "");
  }
  if (annotations.length) {
    lines.push(`## Chú thích (${annotations.length})`, "", annotationsToMarkdown(annotations), "");
  }
  if (includeChat) {
    const others = done.filter((t) => t !== summary);
    if (others.length) {
      lines.push("## Hỏi đáp với trợ lý AI", "");
      for (const turn of others) {
        lines.push(`### ${turnTitle(turn)}`, "");
        if (turn.selection) lines.push(`> ${turn.selection.text.replace(/\n/g, " ")}`, "");
        lines.push(answerToMarkdown(turn.answer, turn.docMode), "");
      }
    }
  }
  return `${lines.join("\n").trim()}\n`;
}

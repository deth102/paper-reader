import { dateLocale, t } from "../../../shared/i18n.ts";
import { annotationsToMarkdown, answerToMarkdown, turnTitle, uiCitationWords } from "../../../shared/notes.ts";
import type { Annotation, ChatTurn, PaperRecord } from "../../../shared/types.ts";

export { annotationsToMarkdown, turnTitle };

export function buildMarkdownExport(paper: PaperRecord, annotations: Annotation[], turns: ChatTurn[], includeChat: boolean): string {
  const lines: string[] = [`# ${paper.title}`, ""];
  const meta = [paper.authors, paper.year].filter(Boolean).join(" · ");
  if (meta) lines.push(meta, "");
  lines.push(`_${t("Xuất từ Paper Reader ngày {date}.", { date: new Date().toLocaleDateString(dateLocale()) })}_`, "");

  const done = turns.filter((turn) => turn.status === "done" && turn.answer.length);
  const summary = [...done].reverse().find((turn) => turn.kind === "summary");
  if (summary) {
    lines.push(`## ${t("Tóm tắt (trợ lý AI)")}`, "", answerToMarkdown(summary.answer, summary.docMode, uiCitationWords()), "");
  }
  if (annotations.length) {
    lines.push(`## ${t("Chú thích ({n})", { n: annotations.length })}`, "", annotationsToMarkdown(annotations), "");
  }
  if (includeChat) {
    const others = done.filter((turn) => turn !== summary);
    if (others.length) {
      lines.push(`## ${t("Hỏi đáp với trợ lý AI")}`, "");
      for (const turn of others) {
        lines.push(`### ${turnTitle(turn)}`, "");
        if (turn.selection) lines.push(`> ${turn.selection.text.replace(/\n/g, " ")}`, "");
        lines.push(answerToMarkdown(turn.answer, turn.docMode, uiCitationWords()), "");
      }
    }
  }
  return `${lines.join("\n").trim()}\n`;
}

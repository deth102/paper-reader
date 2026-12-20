/** Ngôn ngữ trả lời. */
export type ReplyLanguage = "vi" | "match" | "en";

export type ExplainMode = "explain" | "translate-explain" | "math";

export interface Selection {
  text: string;
  /** Chỉ số trang, đánh số từ 0. */
  pageIndex?: number;
}

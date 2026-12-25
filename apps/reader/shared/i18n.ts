/*
 * Ngôn ngữ giao diện: tiếng Việt (mặc định) hoặc tiếng Anh. Dùng chung cho giao diện, máy chủ và bản desktop.
 *
 * - Khóa là chính câu tiếng Việt: t("Thêm PDF"). Thiếu bản dịch thì hiện câu tiếng Việt.
 * - Biến: t("Đã xóa {name}.", { name }).
 * - Số nhiều (tiếng Anh): bản dịch là [số ít, số nhiều], chọn theo biến n.
 * - Cùng một câu tiếng Việt nhưng tiếng Anh khác nhau theo chỗ dùng: thêm ngữ cảnh viết thường trước dấu |,
 *   ví dụ t("tiêu đề|Khái niệm") (tiếng Việt chỉ hiện "Khái niệm"; tiếng Anh "Concepts", khác nhãn loại "Concept").
 * - Hằng số tính lúc nạp mô-đun trong shared/ và server/ (máy chủ đổi ngôn ngữ lúc đang chạy): đánh dấu bằng
 *   msg("…") rồi hiển thị bằng t(nhãn). Giao diện web tải lại trang khi đổi ngôn ngữ, nên gọi t() ở đâu cũng được.
 * - Chữ gửi cho AI (prompt, lịch sử hỏi đáp) giữ tiếng Việt, không đi qua t(): dòng đó ghi chú `i18n-skip`
 *   (hoặc cả đoạn giữa `i18n-skip-start` và `i18n-skip-end`). Hàm hiển thị dùng chung mà kết quả cũng gửi cho AI
 *   thì gọi trong withLanguage("vi", …). Ngôn ngữ trả lời của AI là một cài đặt riêng.
 * - test/i18n.test.ts kiểm tra mọi khóa đều có bản dịch và không còn chữ tiếng Việt nằm ngoài t()/msg().
 */
import { EN } from "./i18n-en.ts";

export type UiLanguage = "vi" | "en";
export const UI_LANGUAGES: readonly UiLanguage[] = ["vi", "en"];

export type Vars = Record<string, string | number>;

function initialLanguage(): UiLanguage {
  // Giao diện web: đoạn script trong <head> đặt <html lang> theo lựa chọn đã lưu, trước khi mã của app chạy.
  const doc = (globalThis as { document?: { documentElement?: { lang?: string } } }).document;
  return doc?.documentElement?.lang === "en" ? "en" : "vi";
}

let current: UiLanguage = initialLanguage();

export function uiLanguage(): UiLanguage {
  return current;
}

export function setUiLanguage(language: UiLanguage): void {
  current = language === "en" ? "en" : "vi";
}

/**
 * Chạy `fn` (đồng bộ) với một ngôn ngữ cố định rồi trả lại ngôn ngữ cũ. Dùng khi một hàm hiển thị dùng chung
 * (tiêu đề lượt hỏi, chú thích dạng Markdown) cũng là chữ gửi cho AI: withLanguage("vi", () => …).
 */
export function withLanguage<T>(language: UiLanguage, fn: () => T): T {
  const before = current;
  current = language;
  try {
    return fn();
  } finally {
    current = before;
  }
}

/** Định dạng ngày giờ, số theo ngôn ngữ giao diện. */
export function dateLocale(): string {
  return current === "en" ? "en-US" : "vi-VN";
}

/** Đánh dấu câu cần dịch nhưng chưa dịch ngay (hằng số): hiển thị bằng t(nhãn). */
export function msg<T extends string>(key: T): T {
  return key;
}

const PLACEHOLDER = /\{(\w+)\}/g;
/** "ngữ cảnh|câu": phần ngữ cảnh chỉ để chọn bản dịch, không hiện ra. */
const CONTEXT = /^[a-zà-ỹđ ]+\|/;

/** Dịch một câu (khóa là câu tiếng Việt) rồi điền biến. */
export function t(key: string, vars?: Vars): string {
  const context = CONTEXT.exec(key);
  let text = context ? key.slice(context[0].length) : key;
  if (current === "en") {
    const entry = EN[key];
    if (typeof entry === "string") text = entry;
    else if (entry) text = Number(vars?.n) === 1 ? entry[0] : entry[1];
  }
  if (!vars) return text;
  return text.replace(PLACEHOLDER, (all, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : all));
}

/** Các biến {tên} trong một câu (để kiểm tra bản dịch). */
export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort();
}

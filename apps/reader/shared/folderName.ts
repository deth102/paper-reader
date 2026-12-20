/*
 * Quy tắc đặt tên thư mục trên Windows, dùng chung cho giao diện (báo lỗi ngay khi bạn gõ xong)
 * và máy chủ (kiểm tra lại trước khi tạo thư mục trên đĩa).
 */

export const MAX_FOLDER_NAME = 100;

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

/** Tên dành riêng của Windows (CON, AUX, COM1...), kể cả khi có phần mở rộng (CON.txt). */
export function isReservedName(name: string): boolean {
  return RESERVED.test(name.split(".")[0]!.trim());
}

/** Tên đã chuẩn hóa: dạng NFC, gộp khoảng trắng, bỏ khoảng trắng hai đầu. */
export function normalizeFolderName(raw: string): string {
  return raw.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Lỗi của tên thư mục (tiếng Việt), hoặc null nếu tên dùng được. */
export function folderNameProblem(raw: unknown): string | null {
  if (typeof raw !== "string") return "Chưa có tên thư mục.";
  const name = normalizeFolderName(raw);
  if (!name) return "Chưa có tên thư mục.";
  if (name === "." || name === "..") return "Tên thư mục không hợp lệ.";
  if (FORBIDDEN_CHARS.test(name)) return 'Tên thư mục không được chứa các ký tự < > : " / \\ | ? *';
  if (name.startsWith(".")) return "Tên thư mục không được bắt đầu bằng dấu chấm.";
  if (name.endsWith(".")) return "Tên thư mục không được kết thúc bằng dấu chấm.";
  if (isReservedName(name)) return `"${name}" là tên dành riêng của Windows, hãy đặt tên khác.`;
  if (name.length > MAX_FOLDER_NAME) return `Tên thư mục dài quá (tối đa ${MAX_FOLDER_NAME} ký tự).`;
  return null;
}

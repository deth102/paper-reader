/*
 * Ngôn ngữ giao diện ở phía web (lõi dịch ở shared/i18n.ts).
 * - Ngôn ngữ cố định trong một lần mở trang: đổi ngôn ngữ thì lưu rồi tải lại trang (đoạn script ở <head> đặt
 *   <html lang> trước khi mã của app chạy, nên mọi chữ, kể cả hằng số, ra đúng ngôn ngữ ngay lần vẽ đầu).
 * - rich(): câu đã dịch có thẻ (<b>…</b>, <code>…</code>, hay thẻ riêng như <link>…</link>, <icon/>), để dịch nguyên câu
 *   thay vì cắt mảnh. Dữ liệu của người dùng (tên bài, tên thư mục) chèn bằng thẻ riêng + renderer, không ghép vào câu,
 *   để chữ trong dữ liệu không bị hiểu nhầm thành thẻ.
 */
import { type ComponentChildren, Fragment, type VNode } from "preact";
import { setUiLanguage, type UiLanguage, uiLanguage } from "../../shared/i18n.ts";

export const LANGUAGE_KEY = "pr-ui-language";

let reloading = false;

/** Cài đặt (máy chủ) nói ngôn ngữ khác ngôn ngữ đang hiện: lưu lại rồi tải lại trang. */
export function syncUiLanguage(language: UiLanguage | undefined): void {
  if (!language || language === uiLanguage() || reloading) return;
  let saved = false;
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
    saved = localStorage.getItem(LANGUAGE_KEY) === language;
  } catch {
    // Không có localStorage (chế độ riêng tư).
  }
  if (!saved) {
    // Không lưu được thì tải lại cũng không đổi được (và sẽ tải lại mãi): đổi ngay trong trang này.
    setUiLanguage(language);
    document.documentElement.lang = language;
    return;
  }
  reloading = true;
  location.reload();
}

/** <tên/> hoặc <tên>chữ</tên> (không lồng nhau). */
const TAG = /<([a-z][\w-]*)\s*\/>|<([a-z][\w-]*)>([\s\S]*?)<\/\2>/g;

export type Renderers = Record<string, (children: string) => ComponentChildren>;

const BUILTIN: Record<string, (children: string) => VNode> = {
  b: (c) => <b>{c}</b>,
  code: (c) => <code>{c}</code>,
  kbd: (c) => <kbd>{c}</kbd>,
  i: (c) => <i>{c}</i>,
};

/** Dựng câu có thẻ: <b>, <code>, <kbd>, <i> có sẵn; thẻ khác cần renderer (không có thì hiện phần chữ bên trong). */
export function rich(text: string, renderers: Renderers = {}): ComponentChildren {
  const out: ComponentChildren[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(TAG)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tag = (m[1] ?? m[2])!;
    const inner = m[3] ?? "";
    const render = renderers[tag] ?? BUILTIN[tag];
    out.push(<Fragment key={key++}>{render ? render(inner) : inner}</Fragment>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length === 1 ? out[0] : out;
}

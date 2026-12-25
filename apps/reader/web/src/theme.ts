/*
 * Theme (Sáng, Tối, Giấy ngà, Tương phản cao), màu nhấn và trang PDF theo theme.
 * Giao diện đọc ba thuộc tính trên <html>: data-theme, data-accent, data-page-tone (styles.css ánh xạ lại các
 * biến màu theo vai trò). Bản lưu trong localStorage để đoạn script ở <head> (web/index.html) đặt lại ngay khi mở
 * trang, trước khi mã của app chạy: mở app ở theme Tối không bị nháy trắng.
 */
import { type Accent, pageToneOf, type Settings, THEME_COLOR, type Theme } from "../../shared/types.ts";

export const APPEARANCE_KEY = "pr-appearance";

export interface Appearance {
  theme: Theme;
  accent: Accent;
  tone: "dark" | "sepia" | null;
}

export function appearanceOf(settings: Pick<Settings, "theme" | "accent" | "pdfPageTone">): Appearance {
  const theme = settings.theme ?? "light";
  return { theme, accent: settings.accent ?? "yellow", tone: pageToneOf(theme, settings.pdfPageTone === true) };
}

/** Theme đang hiện. */
export function currentTheme(): Theme {
  return (document.documentElement.dataset.theme as Theme | undefined) ?? "light";
}

/** Áp dụng theme, màu nhấn, trang PDF; báo cho phần vẽ bằng canvas (đồ thị) bằng sự kiện "pr-themechange". */
export function applyAppearance(next: Appearance): void {
  const root = document.documentElement;
  const { dataset } = root;
  const changed = dataset.theme !== next.theme || dataset.accent !== next.accent || (dataset.pageTone ?? null) !== next.tone;
  if (!changed) return;
  dataset.theme = next.theme;
  dataset.accent = next.accent;
  if (next.tone) dataset.pageTone = next.tone;
  else delete dataset.pageTone;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[next.theme]);
  document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute("content", next.theme === "dark" ? "black" : "default");
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
  } catch {
    // Không lưu được (chế độ riêng tư): lần mở sau dùng theme Sáng cho tới khi tải xong cài đặt.
  }
  window.dispatchEvent(new Event("pr-themechange"));
}

/** Đọc một biến màu CSS (đã tính) trên <html>, ví dụ "--graph-ink". */
export function cssColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

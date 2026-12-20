/*
 * Icon SVG cùng một nét vẽ (bộ Lucide). Dùng thay cho emoji để giao diện đồng nhất.
 */
import { h } from "preact";
import { ICONS, type IconName } from "./icons.ts";

export type { IconName };

interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  class?: string;
  /** Có tiêu đề thì đọc được bằng trình đọc màn hình; không có thì icon chỉ để trang trí. */
  title?: string;
}

export function Icon({ name, size = 16, strokeWidth = 1.75, class: cls, title }: IconProps) {
  return (
    <svg
      class={cls ? `i ${cls}` : "i"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={title ? undefined : "true"}
      role={title ? "img" : undefined}
    >
      {title && <title>{title}</title>}
      {ICONS[name].map(([tag, attrs]) => h(tag, attrs as Record<string, string>))}
    </svg>
  );
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** Icon dạng chuỗi SVG (cho các chỗ dựng DOM trực tiếp, ví dụ chip trong câu trả lời). */
export function iconSvg(name: IconName, size = 14, strokeWidth = 1.9): string {
  const inner = ICONS[name]
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(" ")}/>`)
    .join("");
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

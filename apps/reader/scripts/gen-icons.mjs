// Tạo web/src/icons.ts từ bộ icon Lucide (giấy phép ISC).
// Cách chạy: node scripts/gen-icons.mjs <đường dẫn icon-nodes.json của gói lucide-static>
// Chỉ lấy các icon phần mềm dùng (danh sách bên dưới), để bản build gọn.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const NAMES = `
book-open waypoints settings library library-big x files inbox chevron-right chevron-down chevron-left chevron-up
folder folder-open folder-plus folder-input folder-pen folder-x pencil trash ellipsis
search file-plus loader-circle arrow-up-down arrow-down arrow-up external-link sparkles rotate-ccw file-text clock check
zoom-in zoom-out minus plus mouse-pointer-2 highlighter sticky-note type pen-line eraser download
panel-right-close panel-right-open copy info lightbulb languages sigma message-circle-question-mark send-horizontal square
file-down scan-search undo-2 circle-check circle-exclamation-point triangle-exclamation-point eye eye-off layers refresh-cw
notebook-pen messages-square message-square crosshair maximize locate-fixed list-tree hard-drive square-pen orbit bot scroll-text
a-arrow-down a-arrow-up chevrons-right-left chevrons-left-right
tablet-smartphone tablet smartphone wifi-off hand panel-left-open panel-left-close palette
`.trim().split(/\s+/);

const source = process.argv[2];
if (!source) {
  console.error("Thiếu đường dẫn icon-nodes.json");
  process.exit(1);
}
const nodes = JSON.parse(readFileSync(source, "utf8"));
const missing = NAMES.filter((n) => !nodes[n]);
if (missing.length) {
  console.error(`Không có icon: ${missing.join(", ")}`);
  process.exit(1);
}
const body = NAMES.map((name) => {
  const parts = nodes[name].map(([tag, attrs]) => {
    const clean = Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== "key"));
    return `[${JSON.stringify(tag)}, ${JSON.stringify(clean)}]`;
  });
  return `  ${JSON.stringify(name)}: [${parts.join(", ")}],`;
}).join("\n");

const out = `/*
 * Hình vẽ icon lấy từ Lucide (https://lucide.dev), giấy phép ISC:
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
 * All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee
 * is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
 *
 * File tạo tự động bằng scripts/gen-icons.mjs: đừng sửa tay.
 */
export type IconNode = readonly (readonly [string, Readonly<Record<string, string>>])[];

export const ICONS = {
${body}
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;
`;
const target = fileURLToPath(new URL("../web/src/icons.ts", import.meta.url));
writeFileSync(target, out);
console.log(`Đã ghi ${NAMES.length} icon vào ${target}`);

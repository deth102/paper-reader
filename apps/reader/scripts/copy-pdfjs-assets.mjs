// Chép cmaps, font chuẩn và wasm của pdf.js vào web/public/pdfjs để Vite đóng gói cùng giao diện.
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const target = join(dirname(fileURLToPath(import.meta.url)), "..", "web", "public", "pdfjs");
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  await cp(join(pdfjsRoot, dir), join(target, dir), { recursive: true });
}
console.log(`pdf.js assets -> ${target}`);

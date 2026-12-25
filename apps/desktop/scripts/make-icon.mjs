// Vẽ biểu tượng Paper Reader (trang giấy + đồ thị kiến thức trên nền xanh) bằng code,
// rồi ghi build/icon.png (512 px) và build/icon.ico (16–256 px) cho electron-builder,
// cùng biểu tượng cho màn hình chính iPad (nền tràn viền, iOS tự bo góc) vào apps/reader/web/public.
// Không cần thư viện ảnh: tự khử răng cưa bằng lấy mẫu nhiều điểm trong mỗi điểm ảnh.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");
const webPublicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "reader", "web", "public");

const hex = (h) => [Number.parseInt(h.slice(1, 3), 16), Number.parseInt(h.slice(3, 5), 16), Number.parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Khoảng cách có dấu (âm là bên trong) tới hình chữ nhật bo góc tâm (cx, cy), nửa cạnh (hw, hh), bán kính r.
function roundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
const circle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;
function segment(px, py, ax, ay, bx, by, halfWidth) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) - halfWidth;
}

const BG_TOP = hex("#4f8df7");
const BG_BOTTOM = hex("#1f4fb6");
const PAGE = hex("#ffffff");
const SHADOW = hex("#0b2a6b");
const LINE = hex("#c9d8f6");
const EDGE = hex("#2f6fde");
const NODES = [
  { x: 0.4, y: 0.665, color: hex("#2f6fde") },
  { x: 0.555, y: 0.565, color: hex("#f59e0b") },
  { x: 0.615, y: 0.715, color: hex("#10b981") },
];

/** Màu (RGBA 0..1) tại một điểm (tọa độ 0..1). `full`: nền phủ kín hình vuông (biểu tượng iPad, iOS tự bo góc). */
function sample(x, y, full = false) {
  if (!full && roundRect(x, y, 0.5, 0.5, 0.47, 0.47, 0.2) > 0) return null;
  let color = mix(BG_TOP, BG_BOTTOM, Math.min(1, Math.max(0, (x + y) / 2)));
  const over = (c, alpha) => {
    color = mix(color, c, alpha);
  };
  if (roundRect(x, y, 0.515, 0.52, 0.22, 0.31, 0.045) <= 0) over(SHADOW, 0.22);
  if (roundRect(x, y, 0.5, 0.5, 0.22, 0.31, 0.045) <= 0) {
    over(PAGE, 1);
    const lines = [
      [0.33, 0.3, 0.67],
      [0.33, 0.375, 0.64],
      [0.33, 0.45, 0.55],
    ];
    for (const [x0, ly, x1] of lines) if (segment(x, y, x0, ly, x1, ly, 0.018) <= 0) over(LINE, 1);
    for (let i = 0; i < NODES.length; i++) {
      for (let j = i + 1; j < NODES.length; j++) {
        if (segment(x, y, NODES[i].x, NODES[i].y, NODES[j].x, NODES[j].y, 0.012) <= 0) over(EDGE, 0.85);
      }
    }
    for (const n of NODES) {
      if (circle(x, y, n.x, n.y, 0.052) <= 0) over(PAGE, 1);
      if (circle(x, y, n.x, n.y, 0.04) <= 0) over(n.color, 1);
    }
  }
  return color;
}

/** Vẽ ảnh RGBA cạnh `size` px, lấy mẫu n×n điểm trong mỗi điểm ảnh. */
function render(size, full = false) {
  const n = size <= 64 ? 6 : 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const c = sample((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size, full);
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          a += 1;
        }
      }
      const o = (py * size + px) * 4;
      if (a > 0) {
        rgba[o] = Math.round(r / a);
        rgba[o + 1] = Math.round(g / a);
        rgba[o + 2] = Math.round(b / a);
      }
      rgba[o + 3] = Math.round((a / (n * n)) * 255);
    }
  }
  return rgba;
}

function png(size, rgba) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8 bit mỗi kênh
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Ảnh BMP (không nén) cho một mục trong file .ico: BGRA từ dưới lên, kèm mặt nạ AND. */
function bmp(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = (row * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
      if (rgba[s + 3] < 128) mask[row * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function ico(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;
  entries.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "icon.png"), png(512, render(512)));
const entries = [16, 24, 32, 48, 64, 128, 256].map((size) => {
  const rgba = render(size);
  // Ảnh 256 px nén PNG (nhỏ gọn); các cỡ nhỏ dùng BMP để mọi chương trình đều đọc được.
  return { size, data: size >= 256 ? png(size, rgba) : bmp(size, rgba) };
});
writeFileSync(join(outDir, "icon.ico"), ico(entries));
console.log(`Đã tạo biểu tượng: ${join(outDir, "icon.png")}, ${join(outDir, "icon.ico")}`);

// Biểu tượng khi "Thêm vào MH chính" trên iPad (apple-touch-icon) và trong manifest.
mkdirSync(webPublicDir, { recursive: true });
for (const [name, size] of [["apple-touch-icon.png", 180], ["icon-192.png", 192], ["icon-512.png", 512]]) {
  writeFileSync(join(webPublicDir, name), png(size, render(size, true)));
}
console.log(`Đã tạo biểu tượng cho iPad trong ${webPublicDir}`);

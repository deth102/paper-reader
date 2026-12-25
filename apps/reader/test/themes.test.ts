/*
 * Độ tương phản của mọi theme × mọi màu nhấn (WCAG AA): đọc các khối biến màu ở đầu web/src/styles.css,
 * tính màu thật của từng vai trò rồi so từng cặp chữ / nền, icon / nền, viền / nền.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCENTS, type Accent, THEME_COLOR, THEMES, type Theme } from "../shared/types.ts";

const css = readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Vars = Record<string, string>;

/** Phần khai báo của các khối có `selector` trong danh sách selector (ví dụ ':root[data-theme="dark"]'). */
function blockText(selector: string): string {
  let text = "";
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(",").map((s) => s.trim());
    if (selectors.includes(selector)) text += m[2];
  }
  return text;
}

function block(selector: string): Vars {
  const vars: Vars = {};
  for (const d of blockText(selector).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[d[1]!] = d[2]!.trim();
  return vars;
}

function env(theme: Theme, accent: Accent): Vars {
  return {
    ...block(":root"),
    ...(theme === "light" ? {} : block(`:root[data-theme="${theme}"]`)),
    ...(accent === "yellow" ? {} : block(`:root[data-accent="${accent}"]`)),
  };
}

function resolve(vars: Vars, value: string, depth = 0): string {
  if (depth > 10) throw new Error(`Biến lặp vòng: ${value}`);
  return value.replace(/var\((--[\w-]+)(?:\s*,\s*([^)]+))?\)/g, (_all, name: string, fallback?: string) => {
    const next = vars[name] ?? fallback;
    if (next === undefined) throw new Error(`Thiếu biến ${name}`);
    return resolve(vars, next, depth + 1);
  });
}

type Rgba = [number, number, number, number];

function parse(color: string): Rgba {
  const c = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(c);
  if (hex) {
    let h = hex[1]!;
    if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(c);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  if (c === "transparent") return [0, 0, 0, 0];
  throw new Error(`Không đọc được màu: ${color}`);
}

/** Màu có độ trong suốt: trộn lên nền. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
}

function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(fg: Rgba, bg: Rgba): number {
  const a = luminance(over(fg, bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** [chữ hay icon, nền, tỉ lệ tối thiểu]. Nền có thể là màu trong suốt trộn lên nền thứ hai: "--hover@--canvas". */
const PAIRS: [string, string, number][] = [
  // Chữ trên các mặt nền.
  ...["--canvas", "--panel", "--pop", "--raised", "--btn-bg", "--th-bg", "--hover-solid", "--pop-hover", "--tabs-bg"].flatMap(
    (bg): [string, string, number][] => [
      ["--text", bg, 4.5],
      ["--text-2", bg, 4.5],
      ["--text-3", bg, 4.5],
    ],
  ),
  ["--text", "--pop-btn", 4.5],
  ["--text", "--pop-btn-hover", 4.5],
  ["--text", "--code-bg", 4.5],
  ["--text", "--pre-bg", 4.5],
  // Dòng đang chọn, chip trích dẫn.
  ["--text", "--sel", 4.5],
  ["--text-2", "--sel", 4.5],
  ["--text-3", "--sel", 4.5],
  ["--text", "--sel-hover", 4.5],
  // Nút chính ("mực"), công cụ đang chọn.
  ["--accent-text", "--accent", 4.5],
  ["--accent-text", "--accent-hover", 4.5],
  ["--accent-text", "--accent-press", 4.5],
  ["--active-fg", "--active-bg", 3],
  // Cột icon.
  ["--rail-fg", "--rail-bg", 4.5],
  ["--rail-active-fg", "--rail-active-bg", 3],
  ["--rail-active-bg", "--rail-bg", 3],
  // Trạng thái.
  ["--danger", "--canvas", 4.5],
  ["--danger", "--danger-bg", 4.5],
  ["--danger", "--danger-bg-2", 4.5],
  ["--danger-strong", "--danger-bg", 4.5],
  ["--danger-solid-text", "--danger-solid", 4.5],
  ["--danger-solid-text", "--danger-solid-hover", 4.5],
  ["--warn-text", "--canvas", 4.5],
  ["--warn-text", "--warn-bg", 4.5],
  ["--warn-text", "--warn-bg-2", 4.5],
  ["--warn-strong", "--warn-bg", 4.5],
  ["--ok-text", "--canvas", 4.5],
  ["--ok-text", "--ok-bg", 4.5],
  ["--ok-strong", "--ok-bg-2", 4.5],
  // Thông báo nhỏ.
  ["--toast-text", "--toast-bg", 4.5],
  ["--toast-text", "--toast-error-bg", 4.5],
  ["--toast-accent", "--toast-bg", 4.5],
  ["--toast-muted", "--toast-bg", 4.5],
  // Vòng focus, công tắc.
  ["--focus", "--canvas", 3],
  ["--focus", "--panel", 3],
  ["--focus", "--pop", 3],
  ["--toggle-off", "--canvas", 3],
  ["--toggle-thumb", "--toggle-off", 3],
  ["--toggle-thumb-on", "--accent", 3],
  // Đồ thị: chữ và điểm bài trên nền đồ thị.
  ["--text", "--graph-bg", 4.5],
  ["--text-2", "--graph-bg", 4.5],
  ["--graph-ink", "--graph-bg", 4.5],
  // Nút trong suốt khi rê chuột: chữ vẫn đọc được.
  ["--text", "--hover@--canvas", 4.5],
  ["--text", "--row-hover@--panel", 4.5],
];

function color(vars: Vars, spec: string): Rgba {
  const [top, under] = spec.split("@");
  const c = parse(resolve(vars, `var(${top})`));
  return under ? over(c, color(vars, under)) : c;
}

describe("độ tương phản của theme và màu nhấn", () => {
  for (const theme of THEMES) {
    for (const accent of ACCENTS) {
      it(`${theme} × ${accent}`, () => {
        const vars = env(theme, accent);
        const failures: string[] = [];
        for (const [fg, bg, min] of PAIRS) {
          const value = ratio(color(vars, fg), color(vars, bg));
          if (value < min) failures.push(`${fg} trên ${bg}: ${value.toFixed(2)} < ${min}`);
        }
        expect(failures).toEqual([]);
      });
    }
  }

  it("theme Tương phản cao: chữ ≥ 7:1, đường kẻ và viền nút ≥ 3:1", () => {
    const vars = env("contrast", "yellow");
    const failures: string[] = [];
    for (const bg of ["--canvas", "--panel", "--pop"]) {
      for (const fg of ["--text", "--text-2", "--text-3"]) {
        const value = ratio(color(vars, fg), color(vars, bg));
        if (value < 7) failures.push(`${fg} trên ${bg}: ${value.toFixed(2)}`);
      }
      for (const line of ["--line", "--line-2", "--btn-line", "--pop-line"]) {
        const value = ratio(color(vars, line), color(vars, bg));
        if (value < 3) failures.push(`${line} trên ${bg}: ${value.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("theme Sáng màu vàng giữ đúng màu cũ của app", () => {
    const vars = env("light", "yellow");
    const get = (name: string) => resolve(vars, `var(${name})`).toLowerCase();
    expect([get("--canvas"), get("--panel"), get("--text"), get("--rail-bg"), get("--sel"), get("--accent")]).toEqual([
      "#ffffff",
      "#f6f5f1",
      "#1d1d1b",
      "#ffd23f",
      "#fff3b0",
      "#1d1d1b",
    ]);
  });

  it("thanh trạng thái iPad, script ở <head> và nền cửa sổ bản desktop khớp màu thật của từng theme", () => {
    const get = (theme: Theme, name: string) => resolve(env(theme, "yellow"), `var(${name})`).toLowerCase();
    const literal = (text: string, pattern: RegExp) => {
      const body = pattern.exec(text)?.[1];
      if (!body) throw new Error(`Không thấy ${pattern}`);
      return Object.fromEntries([...body.matchAll(/(\w+):\s*"(#[0-9a-f]+)"/gi)].map((m) => [m[1], m[2]!.toLowerCase()]));
    };
    const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
    const desktop = readFileSync(new URL("../../desktop/src/main.ts", import.meta.url), "utf8");
    const headScript = literal(html, /var bar = (\{[^}]*\})\[a\.theme\]/);
    const windowBg = literal(desktop, /const WINDOW_BG[^=]*=\s*(\{[^}]*\})/);
    for (const theme of THEMES) {
      // Thanh trạng thái nối liền với thanh tab ở đầu màn hình; nền cửa sổ trước khi trang kịp vẽ là nền chính.
      expect(THEME_COLOR[theme], theme).toBe(get(theme, "--tabs-bg"));
      expect(headScript[theme], theme).toBe(THEME_COLOR[theme]);
      expect(windowBg[theme], theme).toBe(get(theme, "--canvas"));
    }
  });

  it("color-scheme đúng theo theme (ô chọn, thanh cuộn của trình duyệt), mọi màu nhấn đủ 9 giá trị gốc", () => {
    const scheme = (selector: string) => /color-scheme:\s*(\w+)/.exec(blockText(selector))?.[1];
    expect(scheme(":root")).toBe("light");
    expect(scheme(':root[data-theme="dark"]')).toBe("dark");
    // Giấy ngà, Tương phản cao: theme sáng, dùng color-scheme của theme Sáng.
    expect(scheme(':root[data-theme="sepia"]')).toBeUndefined();
    expect(scheme(':root[data-theme="contrast"]')).toBeUndefined();
    const base = Object.keys(block(":root")).filter((k) => k.startsWith("--hl"));
    expect(base).toHaveLength(9);
    for (const accent of ACCENTS.filter((a) => a !== "yellow")) {
      expect(Object.keys(block(`:root[data-accent="${accent}"]`)).sort()).toEqual([...base].sort());
    }
  });
});

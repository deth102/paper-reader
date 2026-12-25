/*
 * Ngôn ngữ giao diện (shared/i18n.ts):
 *  - độ phủ: mọi chữ tiếng Việt trong mã giao diện, máy chủ, shared/ và bản desktop đi qua t()/msg(),
 *    mọi khóa có bản tiếng Anh (cùng biến, cùng thẻ), từ điển không có khóa thừa;
 *  - cách t() chọn bản dịch, số nhiều, withLanguage;
 *  - máy chủ trả thông báo tiếng Anh khi chọn English; trang ghép nối theo ngôn ngữ và theme;
 *  - cài đặt giao diện mới: giá trị mặc định, giá trị sai bị bỏ qua.
 * Chữ gửi cho AI (prompt, ngữ cảnh) giữ tiếng Việt: dòng đó ghi chú i18n-skip (xem shared/i18n.ts).
 */
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { dateLocale, msg, placeholders, setUiLanguage, t, uiLanguage, withLanguage } from "../shared/i18n.ts";
import { EN } from "../shared/i18n-en.ts";
import { annotationsToMarkdown, turnRequestText, turnTitle } from "../shared/notes.ts";
import type { Annotation, ChatTurn } from "../shared/types.ts";
import { createApp } from "../server/app.ts";
import { pairPage } from "../server/pairPage.ts";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../server/settings.ts";
import { analyze, VIETNAMESE } from "./i18nScan.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = ["web/src", "server", "shared", "../desktop/src"].map((dir) => join(APP, dir));
/** Từ điển (chính là bản dịch) và biểu tượng (dữ liệu SVG) không quét. */
const SKIP_FILES = new Set(["i18n-en.ts", "icons.ts"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts") || SKIP_FILES.has(entry.name)) return [];
    return [path];
  });
}

const scanned = ROOTS.flatMap(sourceFiles).map((path) => ({
  file: relative(join(APP, ".."), path).replaceAll("\\", "/"),
  analysis: analyze(readFileSync(path, "utf8"), path.endsWith(".tsx")),
}));

/** Khóa → nơi dùng (tệp:dòng). */
const KEYS = new Map<string, string[]>();
for (const { file, analysis } of scanned) {
  for (const { key, line } of analysis.keys) KEYS.set(key, [...(KEYS.get(key) ?? []), `${file}:${line}`]);
}

/** Thẻ của rich(): <b>, </b>, <name/>. */
function tags(text: string): string[] {
  return [...text.matchAll(/<\/?[a-z][\w-]*\s*\/?>/g)].map((m) => m[0].replace(/\s+/g, "")).sort();
}

function forms(entry: string | readonly [string, string]): string[] {
  return typeof entry === "string" ? [entry] : [...entry];
}

describe("độ phủ bản dịch", () => {
  it("quét được mã của cả bốn nơi", () => {
    for (const root of ["reader/web/src/", "reader/server/", "reader/shared/", "desktop/src/"]) {
      expect(scanned.some((s) => s.file.startsWith(root))).toBe(true);
    }
    expect(KEYS.size).toBeGreaterThan(500);
  });

  it("không còn chữ tiếng Việt nằm ngoài t()/msg() (trừ chữ gửi cho AI, có đánh dấu i18n-skip)", () => {
    const left = scanned.flatMap(({ file, analysis }) => analysis.findings.map((f) => `${file}:${f.line} ${JSON.stringify(f.text.trim().slice(0, 80))}`));
    expect(left).toEqual([]);
  });

  it("khóa là chuỗi cố định (không dùng template hay nối chuỗi trong t())", () => {
    const dynamic = scanned.flatMap(({ file, analysis }) => analysis.dynamicKeys.map((line) => `${file}:${line}`));
    expect(dynamic).toEqual([]);
  });

  it("mọi khóa đều có bản tiếng Anh", () => {
    const missing = [...KEYS].filter(([key]) => !Object.hasOwn(EN, key)).map(([key, where]) => `${where[0]} ${JSON.stringify(key)}`);
    expect(missing).toEqual([]);
  });

  it("từ điển không có khóa thừa", () => {
    expect(Object.keys(EN).filter((key) => !KEYS.has(key))).toEqual([]);
  });

  it("bản dịch giữ đúng các biến {x} và các thẻ của câu gốc", () => {
    const bad: string[] = [];
    for (const [key, entry] of Object.entries(EN)) {
      for (const text of forms(entry)) {
        if (placeholders(text).join() !== placeholders(key).join()) bad.push(`biến: ${JSON.stringify(key)} → ${JSON.stringify(text)}`);
        if (tags(text).join() !== tags(key).join()) bad.push(`thẻ: ${JSON.stringify(key)} → ${JSON.stringify(text)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("số nhiều chỉ dùng cho câu có biến {n}; bản dịch không còn chữ tiếng Việt và không rỗng", () => {
    const bad: string[] = [];
    for (const [key, entry] of Object.entries(EN)) {
      if (typeof entry !== "string" && !placeholders(key).includes("n")) bad.push(`số nhiều không có {n}: ${JSON.stringify(key)}`);
      for (const text of forms(entry)) {
        if (!text.trim()) bad.push(`rỗng: ${JSON.stringify(key)}`);
        if (VIETNAMESE.test(text)) bad.push(`còn tiếng Việt: ${JSON.stringify(text)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("t()", () => {
  afterEach(() => setUiLanguage("vi"));

  it("tiếng Việt: trả lại câu gốc, điền biến; tiếng Anh: bản dịch, số ít/số nhiều theo n", () => {
    expect(uiLanguage()).toBe("vi");
    expect(t("{n} bài", { n: 3 })).toBe("3 bài");
    expect(dateLocale()).toBe("vi-VN");
    setUiLanguage("en");
    expect(t("Thêm PDF")).toBe("Add PDF");
    expect(t("{n} bài", { n: 1 })).toBe("1 paper");
    expect(t("{n} bài", { n: 2 })).toBe("2 papers");
    expect(t("{n} bài", { n: "1,200" })).toBe("1,200 papers");
    expect(t("Đã thu hồi {name}.", { name: "iPad" })).toBe("Revoked iPad.");
    expect(dateLocale()).toBe("en-US");
  });

  it("khóa có ngữ cảnh \"ngữ cảnh|câu\": tiếng Việt chỉ hiện phần câu, tiếng Anh dịch theo ngữ cảnh", () => {
    expect(t("tiêu đề|Khái niệm")).toBe("Khái niệm");
    expect(t("cây thư mục|Thư mục")).toBe("Thư mục");
    setUiLanguage("en");
    expect(t("tiêu đề|Khái niệm")).toBe("Concepts");
    expect(t("Khái niệm")).toBe("Concept");
    expect(t("cây thư mục|Thư mục")).toBe("Folders");
    expect(t("Thư mục")).toBe("Folder");
    expect(t("ngữ cảnh lạ|Câu chưa dịch")).toBe("Câu chưa dịch");
  });

  it("câu chưa có bản dịch thì hiện câu gốc; biến không truyền thì giữ nguyên", () => {
    setUiLanguage("en");
    expect(t("Câu không có trong từ điển {x}")).toBe("Câu không có trong từ điển {x}");
    expect(msg("Bôi màu")).toBe("Bôi màu");
  });

  it("withLanguage: chữ gửi cho AI giữ tiếng Việt dù giao diện là tiếng Anh, rồi trả lại ngôn ngữ cũ", () => {
    setUiLanguage("en");
    const turn = { id: "x", kind: "summary", status: "done", createdAt: "", answer: [] } as unknown as ChatTurn;
    expect(turnTitle(turn)).toBe("Summarize paper");
    expect(turnRequestText(turn)).toBe("Tóm tắt bài báo");
    expect(withLanguage("vi", () => t("Thêm PDF"))).toBe("Thêm PDF");
    expect(uiLanguage()).toBe("en");
    const note: Annotation = {
      id: "a",
      type: "highlight",
      page: 2,
      color: "yellow",
      text: "x",
      note: "",
      rects: [],
      createdAt: "",
      updatedAt: "",
    };
    expect(annotationsToMarkdown([note])).toContain("### Page 2");
    expect(withLanguage("vi", () => annotationsToMarkdown([note]))).toContain("### Trang 2");
  });
});

describe("cài đặt giao diện", () => {
  it("mặc định: tiếng Việt, theme Sáng, màu vàng, không đổi màu trang PDF", () => {
    expect(sanitizeSettings(undefined)).toMatchObject({ uiLanguage: "vi", theme: "light", accent: "yellow", pdfPageTone: false });
    expect(DEFAULT_SETTINGS).toMatchObject({ uiLanguage: "vi", theme: "light", accent: "yellow", pdfPageTone: false });
  });

  it("giữ giá trị hợp lệ, bỏ qua giá trị sai", () => {
    expect(sanitizeSettings({ uiLanguage: "en", theme: "dark", accent: "purple", pdfPageTone: true })).toMatchObject({
      uiLanguage: "en",
      theme: "dark",
      accent: "purple",
      pdfPageTone: true,
    });
    const bad = { uiLanguage: "fr", theme: "neon", accent: "red", pdfPageTone: "yes" } as unknown as Parameters<typeof sanitizeSettings>[0];
    expect(sanitizeSettings(bad)).toMatchObject({ uiLanguage: "vi", theme: "light", accent: "yellow", pdfPageTone: false });
    for (const theme of ["light", "dark", "sepia", "contrast"] as const) expect(sanitizeSettings({ theme }).theme).toBe(theme);
    for (const accent of ["yellow", "pink", "green", "blue", "orange", "purple"] as const) expect(sanitizeSettings({ accent }).accent).toBe(accent);
  });
});

describe("trang ghép nối", () => {
  afterEach(() => setUiLanguage("vi"));

  it("tiếng Việt, theme Sáng: như trước", () => {
    const html = pairPage({ theme: "light", accent: "yellow" });
    expect(html).toContain('<html lang="vi"');
    expect(html).toContain("Ghép nối máy này với máy tính");
    expect(html).toContain("color-scheme: light");
    expect(html).toContain("--rail: #ffd23f");
  });

  it("tiếng Anh, theme Tối, màu hồng: không còn chữ tiếng Việt", () => {
    setUiLanguage("en");
    const html = pairPage({ theme: "dark", accent: "pink" });
    expect(html).toContain('<html lang="en"');
    expect(html).toContain("Pair this device with your computer");
    expect(html).toContain("color-scheme: dark");
    expect(html).toContain("--rail: #e07a9f");
    expect(html).toContain('content="black"');
    expect(VIETNAMESE.test(html)).toBe(false);
  });
});

describe("máy chủ theo ngôn ngữ giao diện", () => {
  let tmp: string;
  let server: Server;
  let app: ReturnType<typeof createApp>;
  let base: string;
  const port = 5900 + Math.floor(Math.random() * 300);
  const headers = { "X-Paper-Reader": "1", "Content-Type": "application/json" };

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "paper-reader-i18n-"));
    const webDir = join(tmp, "web");
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, "index.html"), "<!doctype html><title>PR</title>");
    app = createApp({ dataDir: join(tmp, "data"), webDir, port, defaultLibraryDir: async () => join(tmp, "library"), watchLibrary: false, autoStartRemote: false });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(async () => {
    setUiLanguage("vi");
    app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(tmp, { recursive: true, force: true });
  });

  const errorOf = async () => ((await (await fetch(`${base}/api/papers/bad!id/pdf`)).json()) as { error: string }).error;
  const saveSettings = (patch: object) => fetch(`${base}/api/settings`, { method: "PUT", headers, body: JSON.stringify(patch) });

  it("thông báo lỗi tiếng Anh khi chọn English, đổi lại thì về tiếng Việt", async () => {
    expect(await errorOf()).toBe("Mã bài báo không hợp lệ.");
    expect((await saveSettings({ uiLanguage: "en" })).status).toBe(200);
    expect((await app.settings()).uiLanguage).toBe("en");
    expect(await errorOf()).toBe("Invalid paper ID.");
    expect((await saveSettings({ uiLanguage: "vi" })).status).toBe(200);
    expect(await errorOf()).toBe("Mã bài báo không hợp lệ.");
  });
});

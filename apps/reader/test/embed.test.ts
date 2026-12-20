/*
 * Kiểm thử việc ghi chú thích vào chính file PDF. Chỉ dùng file PDF tạo ra trong thư mục tạm
 * (thư viện giả), không bao giờ đụng tới thư mục thật của máy.
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFStream, PDFString, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildAnnotationUpdate,
  countOurAnnotations,
  findLastXref,
  NM_PREFIX,
  readOurAnnotations,
  textBoxAppearanceKey,
} from "../shared/pdfAnnotations.ts";
import type { Annotation, EmbedStatus, TextBoxAnnotation } from "../shared/types.ts";
import { createApp } from "../server/app.ts";

const require = createRequire(import.meta.url);
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-embed-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

// ---------- Dữ liệu thử ----------

const NOW = "2026-12-19T08:00:00.000Z";

function sample(): Annotation[] {
  return [
    {
      id: "h1",
      type: "highlight",
      page: 1,
      color: "yellow",
      note: "Ghi chú tiếng Việt: đạo hàm riêng ∂L/∂θ",
      text: "hello",
      rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.02 }],
      createdAt: NOW,
      updatedAt: NOW,
    },
    { id: "n1", type: "note", page: 2, color: "red", note: "Ghi chú dán", x: 0.8, y: 0.2, createdAt: NOW, updatedAt: NOW },
    {
      id: "t1",
      type: "textbox",
      page: 1,
      color: "blue",
      note: "",
      text: "Ô chữ: kết quả chính",
      x: 0.5,
      y: 0.5,
      w: 0.3,
      fontSize: 12,
      createdAt: NOW,
      updatedAt: NOW,
      source: "ai",
    },
    {
      id: "i1",
      type: "ink",
      page: 3,
      color: "green",
      note: "",
      paths: [[0.2, 0.5, 0.3, 0.55, 0.4, 0.5]],
      width: 0.004,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
}

interface PdfOptions {
  objectStreams?: boolean;
  rotate?: number;
  crop?: boolean;
  foreign?: boolean;
  encrypted?: boolean;
}

/** PDF 3 trang; tùy chọn có sẵn một chú thích của "ứng dụng khác" (NM foxit-1) ở trang 1. */
async function makePdf(options: PdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage([600, 800]);
    page.drawText(`Page ${i + 1} hello world`, { x: 50, y: 700, size: 20, font });
    if (options.rotate) page.setRotation(degrees(options.rotate));
    if (options.crop) page.setCropBox(30, 40, 500, 700);
  }
  if (options.foreign) {
    const page = doc.getPage(0);
    const ref = doc.context.register(
      doc.context.obj({ Type: "Annot", Subtype: "Square", Rect: [10, 10, 60, 60], NM: PDFHexString.fromText("foxit-1"), C: [1, 0, 0] }),
    );
    page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  }
  if (options.encrypted) {
    // Chỉ cần trailer có /Encrypt để phần mềm nhận ra file mã hóa.
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard", V: 1, R: 2 }));
  }
  return doc.save({ useObjectStreams: options.objectStreams ?? false });
}

function concat(a: Uint8Array, b: Uint8Array | null): Uint8Array {
  if (!b) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function eofCount(bytes: Uint8Array): number {
  return Buffer.from(bytes).toString("latin1").split("%%EOF").length - 1;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Ảnh PNG RGBA nhỏ hợp lệ. */
function tinyPng(width = 8, height = 4): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}

/** Mã NM của mọi chú thích trên một trang (theo thứ tự trong /Annots). */
function pageNames(doc: PDFDocument, index: number): string[] {
  const annots = doc.getPage(index).node.lookup(PDFName.of("Annots"));
  if (!(annots instanceof PDFArray)) return [];
  return annots.asArray().map((entry) => {
    const dict = doc.context.lookup(entry) as PDFDict;
    const nm = dict.lookup(PDFName.of("NM"));
    return nm instanceof PDFHexString || nm instanceof PDFString ? nm.decodeText() : String(nm?.toString() ?? "");
  });
}

function foreignNames(doc: PDFDocument): string[] {
  return [0, 1, 2].flatMap((i) => pageNames(doc, i)).filter((n) => !n.startsWith(NM_PREFIX));
}

/** Đọc chú thích bằng pdf.js (cùng thư viện với Zotero và Firefox), kèm cảnh báo nếu có. */
async function readWithPdfjs(bytes: Uint8Array) {
  const warnings: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    const text = args.join(" ");
    if (!/standardFontData|fetchStandardFontData|OffscreenCanvas|DOMMatrix|Path2D|ImageData/.test(text)) warnings.push(text);
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 1 });
    const doc = await task.promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      pages.push({ viewport: page.getViewport({ scale: 1 }), annotations: await page.getAnnotations() });
    }
    await task.destroy();
    return { pages, warnings };
  } finally {
    log.mockRestore();
    warn.mockRestore();
  }
}

// ---------- Thư viện ghi chú thích ----------

describe("pdfAnnotations: ghi chú thích theo chuẩn PDF", () => {
  for (const objectStreams of [false, true]) {
    it(`incremental update (${objectStreams ? "xref stream" : "bảng xref"}): giữ nguyên phần đầu, đủ 4 loại, giữ chú thích của ứng dụng khác`, async () => {
      const base = await makePdf({ objectStreams, foreign: true });
      const xref = findLastXref(base);
      expect(xref?.kind).toBe(objectStreams ? "stream" : "table");
      const update = await buildAnnotationUpdate(base, sample());
      expect(update).toMatchObject({ added: 4, removed: 0, keptOurs: 0 });
      const out = concat(base, update.bytes);
      const tail = Buffer.from(update.bytes!).toString("latin1");
      expect(tail).toContain(`/Prev ${xref!.offset}`);
      expect(findLastXref(out)?.kind).toBe(xref!.kind);

      const doc = await load(out);
      expect(countOurAnnotations(doc)).toBe(4);
      expect(foreignNames(doc)).toEqual(["foxit-1"]);
      expect(pageNames(doc, 0)).toEqual(["foxit-1", `${NM_PREFIX}h1`, `${NM_PREFIX}t1`]);

      const { pages, warnings } = await readWithPdfjs(out);
      expect(warnings).toEqual([]);
      // pdf.js không đưa /NM ra ngoài: nhận chú thích theo loại.
      const all: Record<string, unknown>[] = pages.flatMap((p, i) => p.annotations.map((a: Record<string, unknown>) => ({ ...a, page: i + 1 })));
      const bySubtype = (subtype: string) => all.filter((a) => a.subtype === subtype);
      expect(bySubtype("Square")).toHaveLength(1);
      expect(bySubtype("Highlight")).toMatchObject([{ page: 1, contentsObj: { str: "Ghi chú tiếng Việt: đạo hàm riêng ∂L/∂θ" } }]);
      expect(bySubtype("Text")).toMatchObject([{ page: 2, contentsObj: { str: "Ghi chú dán" } }]);
      expect(bySubtype("FreeText")).toMatchObject([{ page: 1, contentsObj: { str: "Ô chữ: kết quả chính" }, titleObj: { str: "Paper Reader (AI)" } }]);
      expect(bySubtype("Ink")).toMatchObject([{ page: 3, titleObj: { str: "Paper Reader" } }]);
    });
  }

  for (const [rotate, crop] of [
    [0, true],
    [90, true],
    [180, false],
    [270, true],
  ] as const) {
    it(`vị trí khớp với pdf.js (xoay ${rotate}°${crop ? ", có CropBox" : ""})`, async () => {
      const base = await makePdf({ rotate, crop });
      const rect = { x: 0.15, y: 0.25, w: 0.4, h: 0.05 };
      const highlight: Annotation = { ...(sample()[0] as Extract<Annotation, { type: "highlight" }>), rects: [rect] };
      const update = await buildAnnotationUpdate(base, [highlight]);
      const { pages } = await readWithPdfjs(concat(base, update.bytes));
      const { viewport, annotations } = pages[0]!;
      const pdfRect = annotations.find((a: { subtype: string }) => a.subtype === "Highlight").rect as number[];
      const [x1, y1] = viewport.convertToViewportPoint(pdfRect[0], pdfRect[1]) as number[];
      const [x2, y2] = viewport.convertToViewportPoint(pdfRect[2], pdfRect[3]) as number[];
      const got = {
        x: Math.min(x1!, x2!) / viewport.width,
        y: Math.min(y1!, y2!) / viewport.height,
        w: Math.abs(x2! - x1!) / viewport.width,
        h: Math.abs(y2! - y1!) / viewport.height,
      };
      for (const key of ["x", "y", "w", "h"] as const) expect(got[key]).toBeCloseTo(rect[key], 3);

      // Đọc ngược lại cho ra đúng vị trí ban đầu.
      const [back] = readOurAnnotations(await load(concat(base, update.bytes)));
      expect(back?.type).toBe("highlight");
      const r = (back as Extract<Annotation, { type: "highlight" }>).rects[0]!;
      for (const key of ["x", "y", "w", "h"] as const) expect(r[key]).toBeCloseTo(rect[key], 3);
    });
  }

  it("gỡ chú thích: chỉ gỡ chú thích được phép, không đổi gì thì không tạo phần cập nhật", async () => {
    const base = await makePdf({ foreign: true });
    const withOurs = concat(base, (await buildAnnotationUpdate(base, sample())).bytes);

    const partial = await buildAnnotationUpdate(withOurs, [], { removeOurs: (id) => id === "h1" });
    expect(partial).toMatchObject({ added: 0, removed: 1, keptOurs: 3 });
    expect(countOurAnnotations(await load(concat(withOurs, partial.bytes)))).toBe(3);

    const all = await buildAnnotationUpdate(withOurs, []);
    expect(all).toMatchObject({ removed: 4, keptOurs: 0 });
    const cleaned = await load(concat(withOurs, all.bytes));
    expect(countOurAnnotations(cleaned)).toBe(0);
    expect(foreignNames(cleaned)).toEqual(["foxit-1"]);

    expect((await buildAnnotationUpdate(base, [])).bytes).toBeNull();
  });

  it("đọc lại chú thích từ file (để nhập lại ở máy khác)", async () => {
    const base = await makePdf();
    const items = sample();
    const doc = await load(concat(base, (await buildAnnotationUpdate(base, items)).bytes));
    const back = readOurAnnotations(doc);
    expect(back.map((a) => a.id).sort()).toEqual(["h1", "i1", "n1", "t1"]);
    const textBox = back.find((a) => a.id === "t1") as TextBoxAnnotation;
    expect(textBox).toMatchObject({ type: "textbox", text: "Ô chữ: kết quả chính", fontSize: 12, color: "blue", source: "ai" });
    expect(textBox.x).toBeCloseTo(0.5, 3);
    expect(textBox.w).toBeCloseTo(0.3, 3);
    const note = back.find((a) => a.id === "n1")!;
    expect(note).toMatchObject({ type: "note", note: "Ghi chú dán", color: "red", page: 2, createdAt: NOW });
    const ink = back.find((a) => a.id === "i1") as Extract<Annotation, { type: "ink" }>;
    expect(ink.paths[0]![0]).toBeCloseTo(0.2, 3);
    expect(ink.width).toBeCloseTo(0.004, 4);
  });

  it("file mã hóa: báo lỗi, không ghi", async () => {
    const base = await makePdf({ encrypted: true });
    await expect(buildAnnotationUpdate(base, sample())).rejects.toMatchObject({ code: "encrypted" });
  });
});

// ---------- Qua máy chủ, với thư viện giả trong thư mục tạm ----------

describe("Ghi chú thích vào file PDF qua máy chủ", () => {
  let server: Server;
  let app: ReturnType<typeof createApp>;
  let base: string;
  let dataDir: string;
  let libDir: string;
  let trashDir: string;
  let paperFile: string;
  let original: Uint8Array;
  let paperId: string;
  let encryptedId: string;
  const port = 5900 + Math.floor(Math.random() * 300);
  const headers = { "X-Paper-Reader": "1", "Content-Type": "application/json" };

  const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${base}${path}`, init);
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw Object.assign(new Error(body.error ?? res.statusText), { status: res.status });
    return body;
  };
  const putAnnotations = (id: string, items: Annotation[], rev?: number) =>
    api<{ ok: boolean; count: number; rev: number; reload: boolean }>(`/api/papers/${id}/annotations`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ items, ...(rev === undefined ? {} : { rev }) }),
    });
  const waitSettled = async (id: string): Promise<EmbedStatus> => {
    const started = Date.now();
    for (;;) {
      const status = await api<EmbedStatus>(`/api/papers/${id}/embed`);
      if (status.state !== "pending") return status;
      if (Date.now() - started > 15_000) throw new Error("Quá lâu chưa ghi xong.");
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  beforeAll(async () => {
    dataDir = join(tmp, "data");
    // Thư viện giả có sẵn hai file (như khi bạn lưu PDF tải về thẳng vào thư mục).
    libDir = join(tmp, "Thư viện");
    trashDir = join(tmp, "trash");
    await mkdir(join(libDir, "Mã hóa"), { recursive: true });
    paperFile = join(libDir, "Le - 2025 - Embed test.pdf");
    original = await makePdf({ foreign: true });
    await writeFile(paperFile, original);
    await writeFile(join(libDir, "Mã hóa", "Encrypted.pdf"), await makePdf({ encrypted: true }));

    const webDir = join(tmp, "web");
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, "index.html"), "<!doctype html><title>PR</title>");
    app = createApp({
      dataDir,
      webDir,
      port,
      embed: { debounceMs: 30, retryMs: 200, maxRetries: 1 },
      defaultLibraryDir: async () => libDir,
      watchLibrary: false,
      trashItem: async (path) => {
        await mkdir(trashDir, { recursive: true });
        await rename(path, join(trashDir, basename(path)));
      },
    });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    base = `http://127.0.0.1:${port}`;
    const info = await api<{ papers: { id: string; fileName: string }[] }>("/api/library/setup", { method: "POST", headers, body: "{}" });
    paperId = info.papers.find((p) => p.fileName === "Le - 2025 - Embed test.pdf")!.id;
    encryptedId = info.papers.find((p) => p.fileName === "Encrypted.pdf")!.id;
  });
  afterAll(async () => {
    await app.flush(2000);
    app.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("ghi vào chính file trong thư viện, sao lưu bản gốc; giao diện vẫn nhận bản không có chú thích Paper Reader", async () => {
    expect(paperId).toMatch(/^f-[a-z0-9]{10}$/);
    const loaded = await api<{ items: Annotation[]; appearanceKeys: Record<string, string> }>(`/api/papers/${paperId}/annotations`);
    expect(loaded).toMatchObject({ items: [], appearanceKeys: {} });
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 0 });
    // Chưa có chú thích thì không ghi gì, không sao lưu.
    expect(Buffer.from(await readFile(paperFile)).equals(Buffer.from(original))).toBe(true);
    await expect(stat(join(dataDir, "papers", paperId, "original.pdf"))).rejects.toThrow();

    expect(await putAnnotations(paperId, sample())).toMatchObject({ ok: true, count: 4, reload: false });
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 4 });
    const file = await readFile(paperFile);
    expect(file.length).toBeGreaterThan(original.length);
    expect(file.subarray(0, original.length).equals(Buffer.from(original))).toBe(true);
    const doc = await load(file);
    expect(countOurAnnotations(doc)).toBe(4);
    expect(foreignNames(doc)).toEqual(["foxit-1"]);
    expect((await readFile(join(dataDir, "papers", paperId, "original.pdf"))).equals(Buffer.from(original))).toBe(true);

    const view = Buffer.from(await (await fetch(`${base}/api/papers/${paperId}/pdf`)).arrayBuffer());
    expect(view.equals(Buffer.from(original))).toBe(true);
  });

  it("sửa chú thích: thay phần cập nhật cũ, file không phình thêm", async () => {
    const [h1, n1] = sample();
    const changed = { ...h1!, color: "green" as const, note: "Đã sửa", updatedAt: "2026-12-19T09:00:00.000Z" } as Annotation;
    await putAnnotations(paperId, [changed, n1!]);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 2 });
    const file = await readFile(paperFile);
    expect(file.subarray(0, original.length).equals(Buffer.from(original))).toBe(true);
    expect(eofCount(file)).toBe(eofCount(original) + 1);
    const back = readOurAnnotations(await load(file));
    expect(back.map((a) => a.id).sort()).toEqual(["h1", "n1"]);
    expect(back.find((a) => a.id === "h1")).toMatchObject({ color: "green", note: "Đã sửa" });
  });

  it("file bị ứng dụng khác lưu lại: giữ chú thích của ứng dụng đó, không nhân đôi chú thích của mình", async () => {
    // Giả lập Foxit thêm một chú thích rồi lưu lại toàn bộ file.
    const doc = await PDFDocument.load(await readFile(paperFile));
    const page = doc.getPage(1);
    const ref = doc.context.register(
      doc.context.obj({ Type: "Annot", Subtype: "Square", Rect: [100, 100, 150, 150], NM: PDFHexString.fromText("foxit-2"), C: [0, 0, 1] }),
    );
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray) annots.push(ref);
    else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
    const rewritten = await doc.save({ useObjectStreams: false });
    await writeFile(paperFile, rewritten);

    const view = await load(Buffer.from(await (await fetch(`${base}/api/papers/${paperId}/pdf`)).arrayBuffer()));
    expect(countOurAnnotations(view)).toBe(0);
    expect(foreignNames(view).sort()).toEqual(["foxit-1", "foxit-2"]);

    const [h1, n1] = sample();
    const h2: Annotation = { ...(h1 as Extract<Annotation, { type: "highlight" }>), id: "h2", page: 3, rects: [{ x: 0.2, y: 0.6, w: 0.2, h: 0.02 }] };
    await putAnnotations(paperId, [h1!, n1!, h2]);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 3 });
    const file = await readFile(paperFile);
    expect(file.subarray(0, rewritten.length).equals(Buffer.from(rewritten))).toBe(true);
    const after = await load(file);
    expect(countOurAnnotations(after)).toBe(3);
    expect(foreignNames(after).sort()).toEqual(["foxit-1", "foxit-2"]);
    // Sao lưu vẫn là file gốc ban đầu.
    expect((await readFile(join(dataDir, "papers", paperId, "original.pdf"))).equals(Buffer.from(original))).toBe(true);
  });

  it("cài lại phần mềm hoặc máy khác: nhập lại chú thích từ file; giao diện cũ không ghi đè mất", async () => {
    await rm(join(dataDir, "papers", paperId, "annotations.json"));
    await rm(join(dataDir, "papers", paperId, "embed.json"));
    const loaded = await api<{ items: Annotation[]; rev: number; imported: number }>(`/api/papers/${paperId}/annotations`);
    expect(loaded.imported).toBe(3);
    expect(loaded.rev).toBe(1);
    expect(loaded.items.map((a) => a.id).sort()).toEqual(["h1", "h2", "n1"]);

    // Giao diện đang mở từ trước (rev 0) lưu danh sách cũ: chú thích vừa nhập được giữ lại.
    expect(await putAnnotations(paperId, [], 0)).toMatchObject({ count: 3, reload: true });
    // Giao diện đã tải bản mới (rev 1) xóa hết: xóa thật.
    expect(await putAnnotations(paperId, [], 1)).toMatchObject({ count: 0, reload: false });
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 0 });
    const doc = await load(await readFile(paperFile));
    expect(countOurAnnotations(doc)).toBe(0);
    expect(foreignNames(doc).sort()).toEqual(["foxit-1", "foxit-2"]);

    const [h1, n1] = sample();
    await putAnnotations(paperId, [h1!, n1!], 1);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 2 });
  });

  it("tắt cho riêng bài: gỡ chú thích khỏi file; bật lại: ghi lại", async () => {
    const before = await readFile(paperFile);
    const off = await api<EmbedStatus>(`/api/papers/${paperId}/embed`, { method: "POST", headers, body: JSON.stringify({ enabled: false }) });
    expect(off).toMatchObject({ state: "off", off: "paper", count: 0 });
    const cleaned = await readFile(paperFile);
    expect(cleaned.length).toBeLessThan(before.length);
    expect(countOurAnnotations(await load(cleaned))).toBe(0);
    // Đang tắt thì sửa chú thích cũng không ghi.
    await putAnnotations(paperId, sample(), 1);
    await new Promise((r) => setTimeout(r, 150));
    expect((await readFile(paperFile)).equals(cleaned)).toBe(true);

    const on = await api<EmbedStatus>(`/api/papers/${paperId}/embed`, { method: "POST", headers, body: JSON.stringify({ enabled: true }) });
    expect(on).toMatchObject({ state: "synced", count: 4 });
    expect(countOurAnnotations(await load(await readFile(paperFile)))).toBe(4);
  });

  it("ảnh ô chữ: dùng ảnh do giao diện vẽ khi khóa còn khớp", async () => {
    const textBox = sample()[2] as TextBoxAnnotation;
    const key = textBoxAppearanceKey(textBox);
    const bad = await fetch(`${base}/api/papers/${paperId}/appearances/t1`, {
      method: "PUT",
      headers: { "X-Paper-Reader": "1", "X-Appearance-Key": key },
      body: "not a png",
    });
    expect(bad.status).toBe(400);
    const ok = await fetch(`${base}/api/papers/${paperId}/appearances/t1`, {
      method: "PUT",
      headers: { "X-Paper-Reader": "1", "X-Appearance-Key": key },
      body: tinyPng(),
    });
    expect(ok.status).toBe(200);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 4 });

    const doc = await load(await readFile(paperFile));
    const annots = doc.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
    const freeText = annots
      .asArray()
      .map((entry) => doc.context.lookup(entry) as PDFDict)
      .find((dict) => (dict.lookup(PDFName.of("NM")) as PDFHexString | undefined)?.decodeText() === `${NM_PREFIX}t1`)!;
    const normal = (freeText.lookup(PDFName.of("AP"), PDFDict).get(PDFName.of("N")) as PDFRef);
    const stream = doc.context.lookup(normal) as PDFStream;
    const xobjects = stream.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("XObject"), PDFDict);
    expect(xobjects.get(PDFName.of("Im0"))).toBeInstanceOf(PDFRef);

    const loaded = await api<{ appearanceKeys: Record<string, string> }>(`/api/papers/${paperId}/annotations`);
    expect(loaded.appearanceKeys).toEqual({ t1: key });
    await waitSettled(paperId);
  });

  it("file chỉ đọc: báo lỗi, không ghi; file mã hóa: báo không hỗ trợ", async () => {
    const before = await readFile(paperFile);
    await chmod(paperFile, 0o444);
    try {
      await putAnnotations(paperId, sample().slice(0, 3), 1);
      const status = await waitSettled(paperId);
      expect(status.state).toBe("error");
      expect(status.message).toMatch(/chỉ đọc/);
      expect((await readFile(paperFile)).equals(before)).toBe(true);
    } finally {
      await chmod(paperFile, 0o644);
    }
    await putAnnotations(paperId, sample(), 1);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 4 });

    await putAnnotations(encryptedId, sample());
    const status = await waitSettled(encryptedId);
    expect(status.state).toBe("unsupported");
    expect(status.message).toMatch(/mã hóa/);
    expect((await fetch(`${base}/api/papers/${encryptedId}/pdf`)).status).toBe(200);
  });

  it("file đã ghi chú thích bị đổi tên, chuyển thư mục bằng File Explorer: vẫn nhận ra đúng bài", async () => {
    const before = await readFile(paperFile);
    expect(countOurAnnotations(await load(before))).toBe(4);
    // Lần quét sau khi "Foxit" lưu lại cả file ở test trước (bình thường fs.watch tự quét): cập nhật dấu vân tay.
    await api("/api/library/refresh", { method: "POST", headers });
    await mkdir(join(libDir, "Đã đọc"), { recursive: true });
    const movedFile = join(libDir, "Đã đọc", "Embed test (đổi tên).pdf");
    await rename(paperFile, movedFile);
    const info = await api<{ papers: { id: string; folder: string; fileName: string }[]; folders: string[] }>("/api/library/refresh", { method: "POST", headers });
    expect(info.folders).toContain("Đã đọc");
    expect(info.papers.filter((p) => p.id === paperId)).toEqual([expect.objectContaining({ folder: "Đã đọc", fileName: "Embed test (đổi tên).pdf" })]);
    expect(info.papers).toHaveLength(2);
    // Chú thích vẫn đọc được và vẫn ghi vào đúng file.
    expect((await api<{ items: Annotation[] }>(`/api/papers/${paperId}/annotations`)).items).toHaveLength(4);
    await putAnnotations(paperId, sample().slice(0, 3), 1);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 3 });
    expect(countOurAnnotations(await load(await readFile(movedFile)))).toBe(3);
    // Chuyển về chỗ cũ bằng phần mềm.
    await api(`/api/papers/${paperId}/move`, { method: "POST", headers, body: JSON.stringify({ folder: "" }) });
    expect(existsSync(movedFile)).toBe(false);
    paperFile = join(libDir, "Embed test (đổi tên).pdf");
    expect(countOurAnnotations(await load(await readFile(paperFile)))).toBe(3);
    await putAnnotations(paperId, sample(), 1);
    expect(await waitSettled(paperId)).toMatchObject({ state: "synced", count: 4 });
  });

  it("tắt trong cài đặt: không ghi thêm", async () => {
    await api("/api/settings", { method: "PUT", headers, body: JSON.stringify({ embedAnnotations: false }) });
    try {
      const before = await readFile(paperFile);
      await putAnnotations(paperId, sample().slice(0, 1), 1);
      expect(await api<EmbedStatus>(`/api/papers/${paperId}/embed`)).toMatchObject({ state: "off", off: "settings" });
      await new Promise((r) => setTimeout(r, 150));
      expect((await readFile(paperFile)).equals(before)).toBe(true);
    } finally {
      await api("/api/settings", { method: "PUT", headers, body: JSON.stringify({ embedAnnotations: true }) });
    }
  });

  it("thêm file từ máy (hộp thoại giả lập): chép vào thư viện, file gốc giữ nguyên; xóa bài: file vào Thùng rác", async () => {
    const folder = join(tmp, "Tài liệu của tôi");
    await mkdir(folder, { recursive: true });
    const localFile = join(folder, "Bài báo trên máy.pdf");
    const localOriginal = await makePdf({ objectStreams: true });
    await writeFile(localFile, localOriginal);
    const saved = process.env.PAPER_READER_PICK_FILE;
    try {
      process.env.PAPER_READER_PICK_FILE = "";
      expect(await api("/api/library/add", { method: "POST", headers, body: JSON.stringify({ folder: "Đã đọc" }) })).toEqual({ cancelled: true });
      process.env.PAPER_READER_PICK_FILE = localFile;
      const result = await api<{ added: { id: string; title: string; folder: string }[]; existing: unknown[] }>("/api/library/add", {
        method: "POST",
        headers,
        body: JSON.stringify({ folder: "Đã đọc" }),
      });
      expect(result.existing).toEqual([]);
      const paper = result.added[0]!;
      expect(paper).toMatchObject({ title: "Bài báo trên máy", folder: "Đã đọc" });
      expect(paper.id).toMatch(/^f-/);
      // Đường dẫn trên máy không lộ ra giao diện.
      expect(JSON.stringify(await api(`/api/papers/${paper.id}`))).not.toContain("Tài liệu");
      expect(JSON.stringify(await api(`/api/papers/${paper.id}`))).not.toContain(tmp.replace(/\\/g, "\\\\"));
      // Thêm lại cùng file: là bài mới (bản chép thứ hai), không ghi đè.
      const again = await api<{ added: { id: string; fileName: string }[] }>("/api/library/add", { method: "POST", headers, body: JSON.stringify({ folder: "Đã đọc" }) });
      expect(again.added[0]).toMatchObject({ fileName: "Bài báo trên máy (2).pdf" });
      expect(again.added[0]!.id).not.toBe(paper.id);

      const copy = join(libDir, "Đã đọc", "Bài báo trên máy.pdf");
      await putAnnotations(paper.id, sample().slice(0, 2));
      expect(await waitSettled(paper.id)).toMatchObject({ state: "synced", count: 2 });
      const file = await readFile(copy);
      expect(file.subarray(0, localOriginal.length).equals(Buffer.from(localOriginal))).toBe(true);
      expect(countOurAnnotations(await load(file))).toBe(2);
      expect((await readFile(join(dataDir, "papers", paper.id, "original.pdf"))).equals(Buffer.from(localOriginal))).toBe(true);
      // File gốc ngoài thư viện không bị đụng tới.
      expect((await readFile(localFile)).equals(Buffer.from(localOriginal))).toBe(true);

      await api(`/api/papers/${paper.id}`, { method: "DELETE", headers });
      expect(existsSync(copy)).toBe(false);
      expect(await readdir(trashDir)).toContain("Bài báo trên máy.pdf");
      expect((await fetch(`${base}/api/papers/${paper.id}`)).status).toBe(404);
      // Dữ liệu của bài còn giữ cho tới khi bạn dọn.
      expect(existsSync(join(dataDir, "papers", paper.id))).toBe(true);
      const library = await api<{ papers: { id: string }[]; missing: number }>("/api/library");
      expect(library.papers.map((p) => p.id)).not.toContain(paper.id);
      expect(library.missing).toBe(1);
      expect(await api("/api/library/cleanup", { method: "POST", headers })).toEqual({ removed: 1 });
      expect(existsSync(join(dataDir, "papers", paper.id))).toBe(false);
      expect((await readFile(localFile)).equals(Buffer.from(localOriginal))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.PAPER_READER_PICK_FILE;
      else process.env.PAPER_READER_PICK_FILE = saved;
    }
  });
});

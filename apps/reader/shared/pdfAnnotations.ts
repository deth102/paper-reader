/*
 * Ghi chú thích của Paper Reader vào PDF theo chuẩn PDF (Highlight, Text, FreeText, Ink)
 * để Zotero, Foxit, Acrobat, Edge... đều đọc được.
 *
 * - addAnnotationsToDocument: thêm vào một PDFDocument rồi lưu lại toàn bộ (dùng khi xuất bản sao).
 * - buildAnnotationUpdate: tạo một "incremental update" nối vào cuối file gốc (cách Acrobat lưu
 *   chú thích): phần đầu file giữ nguyên từng byte, chỉ thêm các đối tượng mới, các trang có
 *   chú thích thay đổi, bảng xref mới và trailer trỏ về bảng xref cũ.
 *
 * Chú thích do Paper Reader tạo được đánh dấu bằng /NM bắt đầu bằng NM_PREFIX, nhờ đó lần ghi sau
 * gỡ đúng chú thích cũ của mình và giữ nguyên chú thích của ứng dụng khác.
 * Chỉ dùng pdf-lib, không phụ thuộc Node hay DOM.
 */
import {
  ParseSpeeds,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  type PDFObject,
  type PDFPage,
  PDFRef,
  PDFString,
} from "pdf-lib";
import { t } from "./i18n.ts";
import {
  type Annotation,
  COLORS,
  type HighlightAnnotation,
  type InkAnnotation,
  type NoteAnnotation,
  type TextBoxAnnotation,
} from "./types.ts";

export const NM_PREFIX = "paper-reader:";

export type PdfEmbedErrorCode = "encrypted" | "unsupported";

export function pdfEmbedError(code: PdfEmbedErrorCode, message: string): Error & { code: PdfEmbedErrorCode } {
  return Object.assign(new Error(message), { code });
}

export interface AnnotationBuildOptions {
  /** Ảnh PNG của ô chữ (vẽ sẵn ở giao diện để hiện đúng tiếng Việt). Không có thì để trình đọc tự vẽ. */
  textBoxPng?: (annotation: TextBoxAnnotation) => Uint8Array | undefined;
  /**
   * Chú thích Paper Reader nào có sẵn trong file được gỡ đi (theo mã chú thích). Mặc định: tất cả.
   * Chú thích không gỡ được giữ nguyên như chú thích của ứng dụng khác.
   */
  removeOurs?: (id: string) => boolean;
}

// ---------- Tọa độ ----------

type Box = [number, number, number, number];

export interface PageGeometry {
  /** Bề rộng, chiều cao trang theo hướng hiển thị (point). */
  width: number;
  height: number;
  /** Tọa độ chuẩn hóa trên trang hiển thị (gốc trên-trái, 0..1) → tọa độ PDF. */
  toPdf(nx: number, ny: number): [number, number];
}

function numberValue(doc: PDFDocument, value: PDFObject | undefined): number | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return resolved instanceof PDFNumber ? resolved.asNumber() : undefined;
}

function boxValue(doc: PDFDocument, value: PDFObject | undefined): Box | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (!(resolved instanceof PDFArray) || resolved.size() !== 4) return undefined;
  const n = [0, 1, 2, 3].map((i) => numberValue(doc, resolved.get(i)));
  if (n.some((v) => v === undefined || !Number.isFinite(v))) return undefined;
  const [x1, y1, x2, y2] = n as number[];
  const box: Box = [Math.min(x1!, x2!), Math.min(y1!, y2!), Math.max(x1!, x2!), Math.max(y1!, y2!)];
  return box[2] - box[0] > 0 && box[3] - box[1] > 0 ? box : undefined;
}

function inherited(page: PDFPage, key: string): PDFObject | undefined {
  // Tự đi lên cây trang thay vì dùng hàm của pdf-lib (có hàm làm thay đổi từ điển trang).
  let node: PDFDict | undefined = page.node;
  for (let depth = 0; node && depth < 64; depth++) {
    const value = node.get(PDFName.of(key));
    if (value !== undefined) return value;
    const parent: PDFObject | undefined = node.get(PDFName.of("Parent"));
    const resolved: PDFObject | undefined = parent instanceof PDFRef ? page.doc.context.lookup(parent) : parent;
    node = resolved instanceof PDFDict ? resolved : undefined;
  }
  return undefined;
}

/** Giống PageViewport của PDF.js (scale 1): khung nhìn = CropBox ∩ MediaBox, xoay theo /Rotate. */
export function pageGeometry(page: PDFPage): PageGeometry {
  const doc = page.doc;
  const media = boxValue(doc, inherited(page, "MediaBox")) ?? [0, 0, 612, 792];
  let view = media;
  const crop = boxValue(doc, inherited(page, "CropBox"));
  if (crop && crop.some((v, i) => v !== media[i])) {
    const box: Box = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
    if (box[2] - box[0] > 0 && box[3] - box[1] > 0) view = box;
  }
  let rotate = numberValue(doc, inherited(page, "Rotate")) ?? 0;
  if (rotate % 90 !== 0) rotate = 0;
  else if (rotate >= 360) rotate %= 360;
  else if (rotate < 0) rotate = ((rotate % 360) + 360) % 360;

  const cx = (view[2] + view[0]) / 2;
  const cy = (view[3] + view[1]) / 2;
  let a = 1;
  let b = 0;
  let c = 0;
  let d = -1;
  if (rotate === 180) [a, b, c, d] = [-1, 0, 0, 1];
  else if (rotate === 90) [a, b, c, d] = [0, 1, 1, 0];
  else if (rotate === 270) [a, b, c, d] = [0, -1, -1, 0];
  let ox: number;
  let oy: number;
  let width: number;
  let height: number;
  if (a === 0) {
    ox = Math.abs(cy - view[1]);
    oy = Math.abs(cx - view[0]);
    width = view[3] - view[1];
    height = view[2] - view[0];
  } else {
    ox = Math.abs(cx - view[0]);
    oy = Math.abs(cy - view[1]);
    width = view[2] - view[0];
    height = view[3] - view[1];
  }
  const e = ox - a * cx - c * cy;
  const f = oy - b * cx - d * cy;
  const det = a * d - b * c;
  return {
    width,
    height,
    toPdf(nx, ny) {
      const x = nx * width;
      const y = ny * height;
      return [(x * d - y * c + c * f - e * d) / det, (-x * b + y * a + e * b - f * a) / det];
    },
  };
}

// ---------- Dựng chú thích ----------

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function colorOf(a: Annotation): [number, number, number] {
  return rgb(COLORS[a.color]?.hex ?? COLORS.yellow.hex);
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3).replace(/\.?0+$/, "") || "0" : "0";
}

function pdfDate(iso: string): string {
  const d = new Date(iso);
  const date = Number.isFinite(d.getTime()) ? d : new Date();
  const p = (v: number) => String(v).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
}

function bbox(points: [number, number][], pad = 0): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
}

function round(box: Box): number[] {
  return box.map((v) => Number(fmt(v)));
}

function commonEntries(page: PDFPage, a: Annotation, subtype: string, rect: Box): Record<string, unknown> {
  return {
    Type: "Annot",
    Subtype: subtype,
    Rect: round(rect),
    P: page.ref,
    C: colorOf(a).map((v) => Number(fmt(v))),
    T: PDFHexString.fromText(a.source === "ai" ? "Paper Reader (AI)" : "Paper Reader"),
    M: PDFString.of(pdfDate(a.updatedAt)),
    CreationDate: PDFString.of(pdfDate(a.createdAt)),
    NM: PDFHexString.fromText(NM_PREFIX + a.id),
    F: 4,
    ...(a.note.trim() ? { Contents: PDFHexString.fromText(a.note) } : {}),
  };
}

function register(doc: PDFDocument, entries: Record<string, unknown>): PDFRef {
  return doc.context.register(doc.context.obj(entries as never));
}

function appearance(doc: PDFDocument, rect: Box, content: string, resources?: Record<string, unknown>): PDFRef {
  const stream = doc.context.stream(content, {
    Type: "XObject",
    Subtype: "Form",
    FormType: 1,
    BBox: round(rect),
    Matrix: [1, 0, 0, 1, 0, 0],
    ...(resources ? { Resources: resources } : {}),
  } as never);
  return doc.context.register(stream);
}

function highlight(doc: PDFDocument, page: PDFPage, a: HighlightAnnotation, geo: PageGeometry): PDFRef | null {
  const quads: number[] = [];
  const corners: [number, number][] = [];
  let path = "";
  for (const r of a.rects ?? []) {
    const ul = geo.toPdf(r.x, r.y);
    const ur = geo.toPdf(r.x + r.w, r.y);
    const ll = geo.toPdf(r.x, r.y + r.h);
    const lr = geo.toPdf(r.x + r.w, r.y + r.h);
    // Thứ tự QuadPoints mà Acrobat dùng: trên-trái, trên-phải, dưới-trái, dưới-phải.
    quads.push(...[...ul, ...ur, ...ll, ...lr].map((v) => Number(fmt(v))));
    corners.push(ul, ur, ll, lr);
    path += `${fmt(ul[0])} ${fmt(ul[1])} m ${fmt(ur[0])} ${fmt(ur[1])} l ${fmt(lr[0])} ${fmt(lr[1])} l ${fmt(ll[0])} ${fmt(ll[1])} l h f\n`;
  }
  if (!quads.length) return null;
  const rect = bbox(corners);
  const [r, g, b] = colorOf(a);
  const ap = appearance(doc, rect, `/GS0 gs ${fmt(r)} ${fmt(g)} ${fmt(b)} rg\n${path}`, {
    ExtGState: { GS0: { Type: "ExtGState", BM: "Multiply", ca: 1, CA: 1 } },
  });
  return register(doc, {
    ...commonEntries(page, a, "Highlight", rect),
    QuadPoints: quads,
    CA: 1,
    Subj: PDFHexString.fromText("Highlight"),
    AP: { N: ap },
  });
}

function note(doc: PDFDocument, page: PDFPage, a: NoteAnnotation, geo: PageGeometry): PDFRef {
  const [x, y] = geo.toPdf(a.x, a.y);
  const size = 18;
  return register(doc, {
    ...commonEntries(page, a, "Text", [x, y - size, x + size, y]),
    Name: "Comment",
    Open: false,
    // NoZoom + NoRotate + Print, như ghi chú của Acrobat.
    F: 28,
  });
}

async function textBox(
  doc: PDFDocument,
  page: PDFPage,
  a: TextBoxAnnotation,
  geo: PageGeometry,
  png: Uint8Array | undefined,
): Promise<PDFRef> {
  const widthPt = Math.max(1, a.w * geo.width);
  const [x, top] = geo.toPdf(a.x, a.y);
  const entries = (rect: Box) => ({
    ...commonEntries(page, a, "FreeText", rect),
    Contents: PDFHexString.fromText(a.text),
    DA: PDFString.of(`/Helv ${fmt(a.fontSize)} Tf 0 g`),
  });
  if (png) {
    const image = await doc.embedPng(png);
    const heightPt = (image.height / image.width) * widthPt;
    const rect: Box = [x, top - heightPt, x + widthPt, top];
    const ap = appearance(doc, rect, `q ${fmt(widthPt)} 0 0 ${fmt(heightPt)} ${fmt(x)} ${fmt(top - heightPt)} cm /Im0 Do Q`, {
      XObject: { Im0: image.ref },
    });
    return register(doc, { ...entries(rect), AP: { N: ap } });
  }
  // Không có ảnh: ước lượng chiều cao, trình đọc PDF tự vẽ chữ từ /Contents và /DA.
  const charsPerLine = Math.max(1, Math.floor(widthPt / (a.fontSize * 0.5)));
  const lines = a.text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  const heightPt = lines * a.fontSize * 1.3 + 6;
  return register(doc, entries([x, top - heightPt, x + widthPt, top]));
}

function ink(doc: PDFDocument, page: PDFPage, a: InkAnnotation, geo: PageGeometry): PDFRef | null {
  const widthPt = Math.max(0.5, a.width * geo.width);
  const inkList: number[][] = [];
  const all: [number, number][] = [];
  let path = "";
  for (const points of a.paths ?? []) {
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < points.length; i += 2) pts.push(geo.toPdf(points[i]!, points[i + 1]!));
    if (!pts.length) continue;
    all.push(...pts);
    inkList.push(pts.flat().map((v) => Number(fmt(v))));
    path += `${fmt(pts[0]![0])} ${fmt(pts[0]![1])} m`;
    for (const [px, py] of pts.slice(1)) path += ` ${fmt(px)} ${fmt(py)} l`;
    if (pts.length === 1) path += ` ${fmt(pts[0]![0] + 0.01)} ${fmt(pts[0]![1])} l`;
    path += " S\n";
  }
  if (!all.length) return null;
  const rect = bbox(all, widthPt);
  const [r, g, b] = colorOf(a);
  const ap = appearance(doc, rect, `${fmt(widthPt)} w 1 J 1 j ${fmt(r)} ${fmt(g)} ${fmt(b)} RG\n${path}`);
  return register(doc, {
    ...commonEntries(page, a, "Ink", rect),
    InkList: inkList,
    BS: { W: Number(fmt(widthPt)), S: PDFName.of("S") },
    AP: { N: ap },
  });
}

async function createAnnotation(doc: PDFDocument, page: PDFPage, a: Annotation, options: AnnotationBuildOptions): Promise<PDFRef | null> {
  const geo = pageGeometry(page);
  switch (a.type) {
    case "highlight":
      return highlight(doc, page, a, geo);
    case "note":
      return note(doc, page, a, geo);
    case "textbox":
      return textBox(doc, page, a, geo, options.textBoxPng?.(a));
    case "ink":
      return ink(doc, page, a, geo);
  }
  return null;
}

function textOf(dict: PDFDict, key: string): string | undefined {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;
}

/** Mã chú thích Paper Reader (phần sau NM_PREFIX), hoặc undefined nếu không phải của Paper Reader. */
function ourId(doc: PDFDocument, entry: PDFObject): string | undefined {
  const dict = entry instanceof PDFRef ? doc.context.lookup(entry) : entry;
  if (!(dict instanceof PDFDict)) return undefined;
  const nm = textOf(dict, "NM");
  return nm?.startsWith(NM_PREFIX) ? nm.slice(NM_PREFIX.length) : undefined;
}

function isOurs(doc: PDFDocument, entry: PDFObject): boolean {
  return ourId(doc, entry) !== undefined;
}

function annotsOf(doc: PDFDocument, page: PDFPage): PDFObject[] {
  const value = page.node.get(PDFName.of("Annots"));
  const array = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return array instanceof PDFArray ? array.asArray() : [];
}

/** Đếm chú thích do Paper Reader tạo đang có trong file. */
export function countOurAnnotations(doc: PDFDocument): number {
  let count = 0;
  for (const page of doc.getPages()) count += annotsOf(doc, page).filter((entry) => isOurs(doc, entry)).length;
  return count;
}

/** Thêm chú thích vào tài liệu (bỏ chú thích cũ của Paper Reader nếu có); lưu bằng doc.save(). */
export async function addAnnotationsToDocument(
  doc: PDFDocument,
  annotations: readonly Annotation[],
  options: AnnotationBuildOptions = {},
): Promise<number> {
  const pages = doc.getPages();
  const lists = pages.map((page) => annotsOf(doc, page).filter((entry) => !isOurs(doc, entry)));
  let count = 0;
  for (const a of annotations) {
    const page = pages[a.page - 1];
    if (!page) continue;
    const ref = await createAnnotation(doc, page, a, options);
    if (!ref) continue;
    lists[a.page - 1]!.push(ref);
    count++;
  }
  pages.forEach((page, i) => {
    const list = lists[i]!;
    if (list.length) page.node.set(PDFName.of("Annots"), doc.context.obj(list));
    else page.node.delete(PDFName.of("Annots"));
  });
  return count;
}

// ---------- Incremental update ----------

const encoder = new TextEncoder();

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

function indexOfBytes(bytes: Uint8Array, pattern: string, from: number): number {
  const codes = [...pattern].map((ch) => ch.charCodeAt(0));
  const first = codes[0]!;
  outer: for (let i = bytes.indexOf(first, from); i >= 0 && i <= bytes.length - codes.length; i = bytes.indexOf(first, i + 1)) {
    for (let k = 1; k < codes.length; k++) if (bytes[i + k] !== codes[k]) continue outer;
    return i;
  }
  return -1;
}

export interface XrefInfo {
  /** Vị trí bảng xref cuối cùng (giá trị startxref ở cuối file). */
  offset: number;
  kind: "table" | "stream";
  /** /Size trong trailer của bảng đó (nếu đọc được). */
  size?: number;
}

export function findLastXref(bytes: Uint8Array): XrefInfo | null {
  const tail = latin1(bytes.subarray(Math.max(0, bytes.length - 4096)));
  const matches = [...tail.matchAll(/startxref\s+(\d+)/g)];
  const last = matches[matches.length - 1];
  if (!last) return null;
  const offset = Number(last[1]);
  if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= bytes.length) return null;
  let p = offset;
  while (p < bytes.length && (bytes[p] === 0x20 || bytes[p] === 0x0a || bytes[p] === 0x0d || bytes[p] === 0x09 || bytes[p] === 0x0c)) p++;
  const head = latin1(bytes.subarray(p, p + 64));
  let kind: XrefInfo["kind"];
  let dictText = "";
  if (head.startsWith("xref")) {
    kind = "table";
    const trailer = indexOfBytes(bytes, "trailer", p);
    if (trailer >= 0) dictText = latin1(bytes.subarray(trailer, trailer + 4096));
  } else if (/^\d+\s+\d+\s+obj/.test(head)) {
    kind = "stream";
    dictText = latin1(bytes.subarray(p, p + 4096));
  } else {
    return null;
  }
  const size = /\/Size\s+(\d+)/.exec(dictText);
  return { offset, kind, ...(size ? { size: Number(size[1]) } : {}) };
}

function objectBytes(object: PDFObject): Uint8Array {
  const buffer = new Uint8Array(object.sizeInBytes());
  object.copyBytesInto(buffer, 0);
  return buffer;
}

export interface AnnotationUpdate {
  /** Phần nối vào cuối file; null nếu file không cần thay đổi. */
  bytes: Uint8Array | null;
  added: number;
  removed: number;
  /** Số chú thích Paper Reader có trong file nhưng được giữ lại (removeOurs trả về false). */
  keptOurs: number;
}

/** Mở file PDF bằng pdf-lib với các tùy chọn dùng cho việc ghi chú thích (không đổi metadata). */
export function loadPdfForAnnotations(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    parseSpeed: ParseSpeeds.Fastest,
    throwOnInvalidObject: false,
  });
}

/**
 * Tạo phần nối vào cuối `base` để file chứa đúng `annotations` của Paper Reader
 * (chú thích cũ của Paper Reader bị gỡ, chú thích của ứng dụng khác giữ nguyên).
 * Kết quả: file mới = base + bytes.
 */
export async function buildAnnotationUpdate(
  base: Uint8Array,
  annotations: readonly Annotation[],
  options: AnnotationBuildOptions = {},
): Promise<AnnotationUpdate> {
  const xref = findLastXref(base);
  if (!xref) throw pdfEmbedError("unsupported", t("Cấu trúc file PDF này không chuẩn (không đọc được bảng xref)."));
  const doc = await loadPdfForAnnotations(base);
  if (doc.isEncrypted) throw pdfEmbedError("encrypted", t("File PDF này được mã hóa."));
  const context = doc.context;
  const { Root, Info, ID } = context.trailerInfo;
  if (!(Root instanceof PDFRef)) throw pdfEmbedError("unsupported", t("File PDF này thiếu mục gốc (Root) trong trailer."));

  // Số đối tượng mới bắt đầu sau mọi số đã dùng (kể cả số đã giải phóng trong bảng xref).
  context.largestObjectNumber = Math.max(context.largestObjectNumber, (xref.size ?? 0) - 1);
  const firstNew = context.largestObjectNumber + 1;

  const pages = doc.getPages();
  const removable = options.removeOurs ?? (() => true);
  let keptOurs = 0;
  const lists = pages.map((page) => {
    const existing = annotsOf(doc, page);
    const kept = existing.filter((entry) => {
      const id = ourId(doc, entry);
      if (id !== undefined && !removable(id)) keptOurs++;
      return id === undefined || !removable(id);
    });
    return { kept, added: [] as PDFRef[], removed: existing.length - kept.length };
  });
  let added = 0;
  for (const a of annotations) {
    const page = pages[a.page - 1];
    if (!page) continue;
    const ref = await createAnnotation(doc, page, a, options);
    if (!ref) continue;
    lists[a.page - 1]!.added.push(ref);
    added++;
  }
  const removed = lists.reduce((sum, l) => sum + l.removed, 0);
  if (!lists.some((l) => l.removed > 0 || l.added.length > 0)) return { bytes: null, added: 0, removed: 0, keptOurs };
  await doc.flush();

  const objects = new Map<number, { ref: PDFRef; object: PDFObject }>();
  pages.forEach((page, i) => {
    const list = lists[i]!;
    if (!list.removed && !list.added.length) return;
    // Viết lại từ điển trang (cùng số đối tượng) với /Annots mới; trang gốc trong file không bị đụng tới.
    const copy = page.node.clone(context);
    const annots = [...list.kept, ...list.added];
    if (annots.length) copy.set(PDFName.of("Annots"), context.obj(annots));
    else copy.delete(PDFName.of("Annots"));
    objects.set(page.ref.objectNumber, { ref: page.ref, object: copy });
  });
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (ref.objectNumber >= firstNew) objects.set(ref.objectNumber, { ref, object });
  }

  const chunks: Uint8Array[] = [];
  let offset = base.length;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    offset += bytes.length;
  };
  const lastByte = base[base.length - 1];
  if (lastByte !== 0x0a && lastByte !== 0x0d) push("\n");

  const entries: { num: number; gen: number; offset: number }[] = [];
  for (const { ref, object } of [...objects.values()].sort((x, y) => x.ref.objectNumber - y.ref.objectNumber)) {
    entries.push({ num: ref.objectNumber, gen: ref.generationNumber, offset });
    push(`${ref.objectNumber} ${ref.generationNumber} obj\n`);
    push(objectBytes(object));
    push("\nendobj\n");
  }

  const groups = (list: typeof entries) => {
    const out: (typeof entries)[] = [];
    for (const e of list) {
      const group = out[out.length - 1];
      if (group && group[group.length - 1]!.num + 1 === e.num) group.push(e);
      else out.push([e]);
    }
    return out;
  };
  const trailerEntries = (size: number): Record<string, unknown> => ({
    Size: size,
    Root,
    ...(Info ? { Info } : {}),
    ...(ID ? { ID } : {}),
    Prev: xref.offset,
  });
  const maxNumber = Math.max(context.largestObjectNumber, ...entries.map((e) => e.num));

  if (xref.kind === "table") {
    const xrefOffset = offset;
    // Như Acrobat: luôn có dòng cho đối tượng 0 để trình đọc khỏi đoán cách đánh số.
    let table = "xref\n0 1\n0000000000 65535 f\r\n";
    for (const group of groups(entries)) {
      table += `${group[0]!.num} ${group.length}\n`;
      for (const e of group) table += `${String(e.offset).padStart(10, "0")} ${String(e.gen).padStart(5, "0")} n\r\n`;
    }
    push(table);
    push("trailer\n");
    push(objectBytes(context.obj(trailerEntries(maxNumber + 1) as never)));
    push(`\nstartxref\n${xrefOffset}\n%%EOF\n`);
  } else {
    // File dùng xref stream thì phần cập nhật cũng dùng xref stream (không nén).
    const streamNumber = maxNumber + 1;
    const xrefOffset = offset;
    const all = [...entries, { num: streamNumber, gen: 0, offset: xrefOffset }];
    const data = new Uint8Array(all.length * 7);
    all.forEach((e, i) => {
      const at = i * 7;
      data[at] = 1;
      data[at + 1] = (e.offset >>> 24) & 255;
      data[at + 2] = (e.offset >>> 16) & 255;
      data[at + 3] = (e.offset >>> 8) & 255;
      data[at + 4] = e.offset & 255;
      data[at + 5] = (e.gen >>> 8) & 255;
      data[at + 6] = e.gen & 255;
    });
    const index = groups(all).flatMap((group) => [group[0]!.num, group.length]);
    const dict = context.obj({
      Type: "XRef",
      ...trailerEntries(streamNumber + 1),
      W: [1, 4, 2],
      Index: index,
      Length: data.length,
    } as never);
    push(`${streamNumber} 0 obj\n`);
    push(objectBytes(dict));
    push("\nstream\n");
    push(data);
    push("\nendstream\nendobj\n");
    push(`startxref\n${xrefOffset}\n%%EOF\n`);
  }

  const bytes = new Uint8Array(offset - base.length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes, added, removed, keptOurs };
}

// ---------- Đọc lại chú thích Paper Reader từ file ----------

function fromPdfPoint(geo: PageGeometry, x: number, y: number): [number, number] {
  // Phép biến đổi ngược của toPdf (toPdf là phép affine nên lấy 3 điểm để dựng lại).
  const [ox, oy] = geo.toPdf(0, 0);
  const [ax, ay] = geo.toPdf(1, 0);
  const [bx, by] = geo.toPdf(0, 1);
  const ux = ax - ox;
  const uy = ay - oy;
  const vx = bx - ox;
  const vy = by - oy;
  const det = ux * vy - uy * vx;
  const dx = x - ox;
  const dy = y - oy;
  return [(dx * vy - dy * vx) / det, (ux * dy - uy * dx) / det];
}

function numbersOf(doc: PDFDocument, value: PDFObject | undefined): number[] {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (!(resolved instanceof PDFArray)) return [];
  return resolved.asArray().map((v) => numberValue(doc, v) ?? Number.NaN).filter(Number.isFinite);
}

function nearestColor(rgbValue: number[]): Annotation["color"] {
  if (rgbValue.length < 3) return "yellow";
  let best: Annotation["color"] = "yellow";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [name, { hex }] of Object.entries(COLORS) as [Annotation["color"], { hex: string }][]) {
    const [r, g, b] = rgb(hex);
    const distance = (r - rgbValue[0]!) ** 2 + (g - rgbValue[1]!) ** 2 + (b - rgbValue[2]!) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = name;
    }
  }
  return best;
}

function isoFromPdfDate(value: string | undefined, fallback: string): string {
  const m = value && /D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(value);
  if (!m) return fallback;
  const date = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
  return Number.isFinite(date.getTime()) ? date.toISOString() : fallback;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Đọc các chú thích Paper Reader có trong file (để nhập lại khi file được mang sang máy khác). */
export function readOurAnnotations(doc: PDFDocument): Annotation[] {
  const out: Annotation[] = [];
  const now = new Date().toISOString();
  doc.getPages().forEach((page, index) => {
    const geo = pageGeometry(page);
    for (const entry of annotsOf(doc, page)) {
      const id = ourId(doc, entry);
      if (!id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) continue;
      const dict = (entry instanceof PDFRef ? doc.context.lookup(entry) : entry) as PDFDict;
      const subtype = dict.lookup(PDFName.of("Subtype"));
      const kind = subtype instanceof PDFName ? subtype.decodeText() : "";
      const contents = textOf(dict, "Contents") ?? "";
      const base = {
        id,
        page: index + 1,
        color: nearestColor(numbersOf(doc, dict.get(PDFName.of("C")))),
        createdAt: isoFromPdfDate(textOf(dict, "CreationDate"), now),
        updatedAt: isoFromPdfDate(textOf(dict, "M"), now),
        source: textOf(dict, "T") === "Paper Reader (AI)" ? ("ai" as const) : ("user" as const),
      };
      const rect = numbersOf(doc, dict.get(PDFName.of("Rect")));
      if (kind === "Highlight") {
        const quads = numbersOf(doc, dict.get(PDFName.of("QuadPoints")));
        const rects = [];
        for (let i = 0; i + 7 < quads.length; i += 8) {
          const pts = [0, 2, 4, 6].map((k) => fromPdfPoint(geo, quads[i + k]!, quads[i + k + 1]!));
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const x = clamp01(Math.min(...xs));
          const y = clamp01(Math.min(...ys));
          rects.push({ x, y, w: clamp01(Math.max(...xs)) - x, h: clamp01(Math.max(...ys)) - y });
        }
        if (rects.length) out.push({ ...base, type: "highlight", note: contents, text: "", rects });
      } else if (kind === "Text" && rect.length === 4) {
        const [x, y] = fromPdfPoint(geo, rect[0]!, rect[3]!);
        out.push({ ...base, type: "note", note: contents, x: clamp01(x), y: clamp01(y) });
      } else if (kind === "FreeText" && rect.length === 4) {
        const [x, y] = fromPdfPoint(geo, rect[0]!, rect[3]!);
        const size = /([\d.]+)\s+Tf/.exec(textOf(dict, "DA") ?? "");
        out.push({
          ...base,
          type: "textbox",
          note: "",
          text: contents,
          x: clamp01(x),
          y: clamp01(y),
          w: clamp01((rect[2]! - rect[0]!) / geo.width),
          fontSize: size ? Math.min(72, Math.max(4, Number(size[1]))) : 12,
        });
      } else if (kind === "Ink") {
        const list = dict.lookup(PDFName.of("InkList"));
        const paths: number[][] = [];
        if (list instanceof PDFArray) {
          for (const item of list.asArray()) {
            const coords = numbersOf(doc, item);
            const path: number[] = [];
            for (let i = 0; i + 1 < coords.length; i += 2) path.push(...fromPdfPoint(geo, coords[i]!, coords[i + 1]!).map(clamp01));
            if (path.length) paths.push(path);
          }
        }
        const bs = dict.lookup(PDFName.of("BS"));
        const widthPt = bs instanceof PDFDict ? (numberValue(doc, bs.get(PDFName.of("W"))) ?? 1) : 1;
        if (paths.length) out.push({ ...base, type: "ink", note: contents, paths, width: widthPt / geo.width });
      }
    }
  });
  return out;
}

/** Khóa nhận biết ảnh của ô chữ còn đúng với nội dung hiện tại hay không. */
export function textBoxAppearanceKey(a: TextBoxAnnotation): string {
  const source = `${a.text}\u0000${a.fontSize}\u0000${a.color}\u0000${a.w.toFixed(5)}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, "0")}-${source.length}`;
}

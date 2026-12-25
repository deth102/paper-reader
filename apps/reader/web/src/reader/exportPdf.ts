/*
 * Xuất một bản PDF mới có chú thích theo chuẩn PDF (Highlight, Text, FreeText, Ink),
 * mở được bằng Foxit, Acrobat, Edge, Zotero... File gốc không bị sửa.
 * Phần dựng chú thích dùng chung với máy chủ (shared/pdfAnnotations.ts).
 */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PDFDocument } from "pdf-lib";
import { t } from "../../../shared/i18n.ts";
import { addAnnotationsToDocument } from "../../../shared/pdfAnnotations.ts";
import type { Annotation, TextBoxAnnotation } from "../../../shared/types.ts";
import { COLORS } from "../../../shared/types.ts";

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Vẽ ô chữ thành ảnh PNG để chữ tiếng Việt hiện đúng trong mọi trình đọc PDF
 * (trình đọc tự vẽ bằng font Helvetica thì thường mất dấu).
 */
export async function renderTextBoxPng(a: TextBoxAnnotation, pageWidthPt: number): Promise<Uint8Array> {
  const widthPt = Math.max(1, a.w * pageWidthPt);
  const scale = 4;
  const fontPx = a.fontSize * scale;
  const pad = 3 * scale;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = `${fontPx}px "Segoe UI", system-ui, sans-serif`;
  ctx.font = font;
  const maxWidth = widthPt * scale - pad * 2;
  const lines: string[] = [];
  for (const paragraph of a.text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(\s+)/)) {
      const candidate = line + word;
      if (ctx.measureText(candidate).width > maxWidth && line.trim()) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  const lineHeight = fontPx * 1.3;
  canvas.width = Math.max(1, Math.ceil(widthPt * scale));
  canvas.height = Math.max(1, Math.ceil(lines.length * lineHeight + pad * 2));
  const hex = COLORS[a.color]?.hex ?? COLORS.yellow.hex;
  const [r, g, b] = rgb(hex);
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.16)`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = hex;
  ctx.lineWidth = scale;
  ctx.strokeRect(scale / 2, scale / 2, canvas.width - scale, canvas.height - scale);
  ctx.font = font;
  ctx.fillStyle = "#1f2328";
  ctx.textBaseline = "top";
  lines.forEach((line, i) => ctx.fillText(line, pad, pad + i * lineHeight + fontPx * 0.12));
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t("Không vẽ được ô chữ.")))), "image/png"),
  );
  return new Uint8Array(await png.arrayBuffer());
}

export interface ExportResult {
  bytes: Uint8Array;
  count: number;
}

export async function exportAnnotatedPdf(
  original: ArrayBuffer,
  pdfjsDoc: PDFDocumentProxy,
  annotations: Annotation[],
): Promise<ExportResult> {
  const doc = await PDFDocument.load(original, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) {
    throw new Error(t("File PDF này được mã hóa nên không thể ghi thêm chú thích. Bạn vẫn có thể xuất ghi chú ra Markdown."));
  }
  const pngs = new Map<string, Uint8Array>();
  for (const a of annotations) {
    if (a.type !== "textbox" || a.page > pdfjsDoc.numPages) continue;
    const viewport = (await pdfjsDoc.getPage(a.page)).getViewport({ scale: 1 });
    pngs.set(a.id, await renderTextBoxPng(a, viewport.width));
  }
  const count = await addAnnotationsToDocument(doc, annotations, { textBoxPng: (a) => pngs.get(a.id) });
  return { bytes: await doc.save(), count };
}

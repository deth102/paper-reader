/*
 * Bọc trình xem PDF.js (PDFViewer): mở file, chuyển trang, phóng to,
 * và cho biết khi nào từng trang được vẽ lại để gắn lớp chú thích lên.
 */
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { t } from "../../../shared/i18n.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
// pdf_viewer.mjs đọc thư viện lõi từ biến toàn cục này.
(globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjsLib;

type ViewerModule = typeof import("pdfjs-dist/web/pdf_viewer.mjs");
let viewerModule: Promise<ViewerModule> | null = null;
function loadViewerModule(): Promise<ViewerModule> {
  viewerModule ??= import("pdfjs-dist/web/pdf_viewer.mjs");
  return viewerModule;
}

const ASSETS = new URL("pdfjs/", document.baseURI).href;

export interface PdfViewEvents {
  onPageChange?(page: number): void;
  onScaleChange?(scale: number): void;
  /** Trang được vẽ (lần đầu hoặc sau khi phóng to): gắn lại lớp chú thích. */
  onPageRendered?(page: number, pageDiv: HTMLDivElement): void;
  onTextLayerRendered?(page: number): void;
  onPagesInit?(): void;
}

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 5;

export class PdfView {
  readonly container: HTMLDivElement;
  #events: PdfViewEvents;
  #viewer: InstanceType<ViewerModule["PDFViewer"]> | null = null;
  #eventBus: InstanceType<ViewerModule["EventBus"]> | null = null;
  #loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  doc: PDFDocumentProxy | null = null;
  #textCache = new Map<number, string>();
  #textLayerWaiters = new Map<number, (() => void)[]>();
  /** Đã có trang được vẽ: từ lúc này PDF.js bắt đầu lấy các trang còn lại. */
  #pageRendered = false;

  #pagesReadyResolve: () => void = () => {};
  /** Xong khi các trang đã được dựng lần đầu (lúc đó mới cuộn tới trang được). */
  readonly #pagesReady = new Promise<void>((resolve) => {
    this.#pagesReadyResolve = resolve;
  });

  constructor(container: HTMLDivElement, events: PdfViewEvents) {
    this.container = container;
    this.#events = events;
  }

  async open(url: string): Promise<PDFDocumentProxy> {
    const { EventBus, PDFLinkService, PDFViewer } = await loadViewerModule();
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    const viewer = new PDFViewer({
      container: this.container,
      eventBus,
      linkService,
      removePageBorders: true,
      // Không dùng bộ chú thích có sẵn của PDF.js: phần mềm tự quản lý chú thích.
      annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
    });
    linkService.setViewer(viewer);
    this.#viewer = viewer;
    this.#eventBus = eventBus;

    eventBus.on("pagesinit", () => {
      viewer.currentScaleValue = "page-width";
      this.#events.onPagesInit?.();
      this.#pagesReadyResolve();
    });
    eventBus.on("pagechanging", (e: { pageNumber: number }) => this.#events.onPageChange?.(e.pageNumber));
    eventBus.on("scalechanging", (e: { scale: number }) => this.#events.onScaleChange?.(e.scale));
    const rendered = (e: { pageNumber: number }) => {
      const div = this.pageDiv(e.pageNumber);
      if (div) this.#events.onPageRendered?.(e.pageNumber, div);
    };
    eventBus.on("pagerender", rendered);
    eventBus.on("pagerendered", (e: { pageNumber: number }) => {
      this.#pageRendered = true;
      rendered(e);
    });
    eventBus.on("textlayerrendered", (e: { pageNumber: number }) => {
      rendered(e);
      this.#events.onTextLayerRendered?.(e.pageNumber);
      const waiters = this.#textLayerWaiters.get(e.pageNumber);
      if (waiters) {
        this.#textLayerWaiters.delete(e.pageNumber);
        for (const w of waiters) w();
      }
    });

    this.#loadingTask = pdfjsLib.getDocument({
      url,
      cMapUrl: `${ASSETS}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${ASSETS}standard_fonts/`,
      wasmUrl: `${ASSETS}wasm/`,
      iccUrl: `${ASSETS}iccs/`,
    });
    const doc = await this.#loadingTask.promise;
    this.doc = doc;
    viewer.setDocument(doc);
    linkService.setDocument(doc, null);
    return doc;
  }

  pagesReady(): Promise<void> {
    return this.#pagesReady;
  }

  get numPages(): number {
    return this.doc?.numPages ?? 0;
  }

  get currentPage(): number {
    return this.#viewer?.currentPageNumber ?? 1;
  }

  get scale(): number {
    return this.#viewer?.currentScale ?? 1;
  }

  pageDiv(page: number): HTMLDivElement | null {
    const view = this.#viewer?.getPageView(page - 1) as { div?: HTMLDivElement } | undefined;
    return view?.div ?? null;
  }

  /** Cuộn tới trang `page`, tùy chọn tới vị trí dọc `y` (0..1) trong trang. */
  goToPage(page: number, y?: number): void {
    const viewer = this.#viewer;
    if (!viewer || page < 1 || page > this.numPages) return;
    if (y === undefined) {
      viewer.currentPageNumber = page;
      return;
    }
    const div = this.pageDiv(page);
    if (!div) return;
    const containerRect = this.container.getBoundingClientRect();
    const pageRect = div.getBoundingClientRect();
    const target = this.container.scrollTop + (pageRect.top - containerRect.top) + y * pageRect.height - containerRect.height * 0.3;
    this.container.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }

  setScale(value: number | "page-width" | "page-fit" | "auto"): void {
    const viewer = this.#viewer;
    if (!viewer) return;
    if (typeof value === "number") viewer.currentScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
    else viewer.currentScaleValue = value;
  }

  zoomBy(factor: number): void {
    this.setScale(Math.round(this.scale * factor * 100) / 100);
  }

  /**
   * Phóng to tới `scale`, giữ nguyên điểm `origin` (tọa độ trong khung xem) dưới ngón tay.
   * `drawingDelay`: trong lúc chụm ngón, PDF.js chỉ giãn tạm hình đang có rồi vẽ lại sau ngần ấy ms.
   * Trả về false nếu cỡ không đổi.
   */
  zoomTo(scale: number, origin: [number, number], drawingDelay = -1): boolean {
    const viewer = this.#viewer;
    if (!viewer || !this.doc) return false;
    const current = viewer.currentScale;
    const target = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    if (!(current > 0) || Math.abs(target - current) < 0.01) return false;
    viewer.updateScale({ scaleFactor: target / current, origin, drawingDelay });
    return true;
  }

  /** Chờ lớp chữ của trang được vẽ (tối đa `timeoutMs`). */
  waitForTextLayer(page: number, timeoutMs = 4000): Promise<boolean> {
    const div = this.pageDiv(page);
    if (div?.querySelector(".textLayer span")) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      const list = this.#textLayerWaiters.get(page) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
      this.#textLayerWaiters.set(page, list);
    });
  }

  /** Chữ của một trang (dùng cho chế độ văn bản và tìm đoạn được trích). */
  async pageText(page: number): Promise<string> {
    const cached = this.#textCache.get(page);
    if (cached !== undefined) return cached;
    if (!this.doc) return "";
    const pdfPage = await this.doc.getPage(page);
    const content = await pdfPage.getTextContent();
    let text = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str;
      if (item.hasEOL) text += "\n";
      else if (item.str && !item.str.endsWith(" ")) text += " ";
    }
    text = text.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
    this.#textCache.set(page, text);
    return text;
  }

  /** Ảnh chụp một trang (JPEG) với cạnh dài khoảng `longEdge` px, để AI xem hình vẽ, bảng. */
  async pageImage(page: number, longEdge: number, quality = 0.72): Promise<Blob> {
    if (!this.doc) throw new Error(t("Chưa mở bài báo."));
    const pdfPage = await this.doc.getPage(page);
    const base = pdfPage.getViewport({ scale: 1 });
    const viewport = pdfPage.getViewport({ scale: longEdge / Math.max(base.width, base.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    try {
      await pdfPage.render({ canvas, viewport, background: "#ffffff" }).promise;
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t("Không chụp được ảnh trang.")))), "image/jpeg", quality),
      );
    } finally {
      // Giải phóng bộ nhớ của canvas ngay (trình duyệt giữ khá lâu nếu để tự dọn).
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async allPagesText(onProgress?: (done: number, total: number) => void): Promise<string[]> {
    const pages: string[] = [];
    for (let p = 1; p <= this.numPages; p++) {
      pages.push(await this.pageText(p));
      onProgress?.(p, this.numPages);
    }
    return pages;
  }

  /**
   * Đóng bài. Sau khi trang đầu được vẽ, PDF.js lấy dần các trang còn lại; đóng ngay lúc đó
   * sẽ sinh lỗi "Transport destroyed" trong console. Nên đợi lấy xong (tối đa 2 giây) rồi mới đóng.
   */
  destroy(): void {
    const viewer = this.#viewer;
    const task = this.#loadingTask;
    this.#viewer = null;
    this.#loadingTask = null;
    this.doc = null;
    this.#textLayerWaiters.clear();
    // Trong lúc đợi, các trang vẽ nốt không còn báo về giao diện đã đóng.
    this.#events = {};
    const close = () => {
      viewer?.setDocument(null as unknown as PDFDocumentProxy);
      void task?.destroy();
    };
    const pending = this.#pageRendered ? viewer?.pagesPromise : null;
    if (!pending) return close();
    void Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 2000))]).then(close, close);
  }
}

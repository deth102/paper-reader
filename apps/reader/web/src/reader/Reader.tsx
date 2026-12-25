/*
 * Tab đọc một bài: PDF ở giữa, thanh bên có Trợ lý AI, Chú thích và Đồ thị nhỏ của bài.
 * Mỗi tab là một phiên AI riêng (chỉ biết bài của tab đó). Tab ẩn vẫn giữ chỗ đang đọc và câu đang gõ;
 * phím tắt và việc đổi cỡ trang chỉ chạy ở tab đang mở.
 * iPad: chụm hai ngón để phóng to; Apple Pencil vẽ, ngón tay cuộn trang (trừ khi bật "Ngón tay");
 * màn hình dọc thì thanh bên thành ngăn kéo phủ lên PDF.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import type { AnnotationColor, ChatTurn, ExplainMode, NoteAnnotation, PaperRecord, TurnSelection } from "../../../shared/types.ts";
import { COLOR_ORDER, COLORS } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { usePaperGraph } from "../graph/paperGraph.ts";
import { Icon } from "../Icon.tsx";
import type { IconName } from "../icons.ts";
import { patchPaper, scheduleLibraryRefresh } from "../library/libraryStore.ts";
import { isRemote, showToast, useSubscribe } from "../store.ts";
import { copyText, EmptyState, InlineConfirm, MenuButton, type MenuEntry, Spinner } from "../ui.tsx";
import { matchesMedia, NARROW_QUERY, useNarrow, useTouchFirst } from "../touch.ts";
import { clamp, downloadBlob, safeFileName, uid } from "../util.ts";
import { closeTab, openSettings, paperIntents, setAnswering, setTabTitle, showLibrary, takeIntent } from "../workspace.ts";
import { AnnotationList } from "./AnnotationList.tsx";
import { AnnotationStore, digestAnnotations, topOf } from "./annotations.ts";
import { ChatController } from "./chat.ts";
import { ChatPanel } from "./ChatPanel.tsx";
import { EmbedSync } from "./embedSync.ts";
import { buildMarkdownExport, turnTitle } from "./exportMarkdown.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { GraphPanel } from "./GraphPanel.tsx";
import { getLastPage, setLastPage } from "./lastPage.ts";
import { answerToMarkdown } from "./markdown.ts";
import { type Anchor, annotationAnchorRect, OverlayManager, type Tool } from "./overlay.ts";
import { preparePageImages } from "./pageImages.ts";
import { AnnotationPopover, SelectionPopup } from "./Popups.tsx";
import { PdfView } from "./pdfView.ts";
import { mergeLineRects, type PageSelection } from "./selection.ts";
import { guessTitleFromPdf } from "./titleGuess.ts";

const TOOLS: { id: Tool; icon: IconName; label: string; key: string }[] = [
  { id: "select", icon: "mouse-pointer-2", label: t("Chọn chữ"), key: "V" },
  { id: "highlight", icon: "highlighter", label: t("Bôi màu: bôi đen chữ là tô màu ngay"), key: "H" },
  { id: "note", icon: "sticky-note", label: t("Ghi chú: bấm vào trang để dán ghi chú"), key: "N" },
  { id: "textbox", icon: "type", label: t("Ô chữ: bấm vào trang để viết chữ lên trang"), key: "T" },
  { id: "ink", icon: "pen-line", label: t("Vẽ tay"), key: "D" },
  { id: "eraser", icon: "eraser", label: t("Tẩy: bấm vào chú thích để xóa, kéo qua nét vẽ để xóa nhiều nét (Ctrl+Z để hoàn tác)"), key: "E" },
];

const INK_WIDTHS = [
  { value: 0.0018, label: t("Mảnh") },
  { value: 0.0032, label: t("Vừa") },
  { value: 0.006, label: t("Đậm") },
];

type ScaleMode = "page-width" | "page-fit" | "custom";
type SidebarTab = "ai" | "notes" | "graph";

function combineSelection(selections: PageSelection[]): TurnSelection {
  return {
    text: selections.map((s) => s.text).join(" "),
    page: selections[0]!.page,
    rects: selections[0]!.rects,
  };
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export function Reader({ paperId, active }: { paperId: string; active: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PdfView | null>(null);
  const overlayRef = useRef<OverlayManager | null>(null);
  const [paper, setPaper] = useState<PaperRecord | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scale, setScale] = useState(1);
  const [scaleMode, setScaleMode] = useState<ScaleMode>("page-width");
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState<AnnotationColor>(() => {
    const saved = localStorage.getItem("pr-color") as AnnotationColor | null;
    return saved && saved in COLORS ? saved : "yellow";
  });
  const [inkWidth, setInkWidth] = useState(INK_WIDTHS[1]!.value);
  const [tab, setTab] = useState<SidebarTab>("ai");
  const touch = useTouchFirst();
  const narrow = useNarrow();
  // Màn hình dọc: thanh bên là ngăn kéo phủ lên PDF, nên mới mở bài thì để PDF rộng hết màn.
  const [sidebarOpen, setSidebarOpen] = useState(() => !matchesMedia(NARROW_QUERY));
  /** Cảm ứng: ngón tay cũng vẽ, tẩy, bôi màu (cho ai không có Apple Pencil). */
  const [fingerDraw, setFingerDraw] = useState(() => localStorage.getItem("pr-finger-draw") === "1");
  const [sidebarWidth, setSidebarWidth] = useState(() => clamp(Number(localStorage.getItem("pr-sidebar")) || 440, 320, 900));
  const [selPopup, setSelPopup] = useState<{ anchor: Anchor; selections: PageSelection[] } | null>(null);
  const [popover, setPopover] = useState<{ id: string; anchor: Anchor; autoFocus: boolean } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyExport, setBusyExport] = useState(false);
  const [confirmEmbedOff, setConfirmEmbedOff] = useState(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  /** Kích thước khung lúc chỉnh cỡ trang lần cuối (tab ẩn bỏ qua việc đổi cỡ cửa sổ, mở lại thì chỉnh bù). */
  const sizedFor = useRef("");

  const store = useMemo(() => new AnnotationStore(paperId), [paperId]);
  const paperGraph = usePaperGraph(paperId);
  const graphJob = paperGraph.info?.job.state;
  const graphCount = paperGraph.info?.graph?.concepts.length ?? 0;
  const chat = useMemo(() => {
    let textReady = false;
    return new ChatController(paperId, {
      getTextPages: async () => {
        const view = viewRef.current;
        if (!view) return [];
        // Chữ đã trích được giữ lại trong bộ nhớ, chỉ lần đầu mới phải chờ.
        if (!textReady) showToast(t("Đang trích chữ từ PDF…"));
        const pages = await view.allPagesText();
        textReady = true;
        return pages;
      },
      preparePageImages: async (onProgress) => {
        const view = viewRef.current;
        if (!view?.doc) return 0;
        return preparePageImages(paperId, view, onProgress);
      },
    });
  }, [paperId]);
  const embed = useMemo(
    () =>
      new EmbedSync(paperId, store, async (p) => {
        const doc = viewRef.current?.doc;
        if (!doc || p < 1 || p > doc.numPages) return null;
        return (await doc.getPage(p)).getViewport({ scale: 1 }).width;
      }),
    [paperId, store],
  );
  useSubscribe(store);
  useSubscribe(embed);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const colorRef = useRef(color);
  colorRef.current = color;
  const inkWidthRef = useRef(inkWidth);
  inkWidthRef.current = inkWidth;
  const fingerDrawRef = useRef(fingerDraw);
  fingerDrawRef.current = fingerDraw;

  const selectAnnotation = useCallback((id: string | null, anchor?: Anchor, autoFocus = false) => {
    setSelectedId(id);
    overlayRef.current?.setSelected(id);
    setPopover(id && anchor ? { id, anchor, autoFocus } : null);
    if (id) setSelPopup(null);
  }, []);

  const openAi = useCallback(() => {
    setSidebarOpen(true);
    setTab("ai");
  }, []);

  /** Tới trang (sau khi các trang đã sẵn sàng). */
  const goToPageWhenReady = useCallback((target: number) => {
    const view = viewRef.current;
    if (view && Number.isInteger(target) && target >= 1) void view.pagesReady().then(() => view.goToPage(Math.min(target, view.numPages || target)));
  }, []);

  // Tab đang được AI trả lời: báo cho thanh tab.
  useEffect(() => {
    const update = () => setAnswering(paperId, chat.busy);
    update();
    const off = chat.subscribe(update);
    return () => {
      off();
      setAnswering(paperId, false);
    };
  }, [paperId, chat]);

  // Khởi tạo trình xem PDF, lớp chú thích, tải dữ liệu.
  useEffect(() => {
    let disposed = false;
    // Đọc trang lần trước trước khi trình xem báo "đang ở trang 1" lúc mới mở.
    const lastPage = getLastPage(paperId);
    let restored = false;
    const view = new PdfView(containerRef.current!, {
      onPageChange: (p) => {
        setPage(p);
        setPageInput(String(p));
        if (restored) setLastPage(paperId, p);
      },
      onScaleChange: setScale,
      onPageRendered: (p, div) => overlayRef.current?.ensureLayer(p, div),
    });
    viewRef.current = view;
    const overlay = new OverlayManager(view, store, {
      getTool: () => toolRef.current,
      getColor: () => colorRef.current,
      getInkWidth: () => inkWidthRef.current,
      getFingerDraw: () => fingerDrawRef.current,
      onSelectAnnotation: (id, anchor) => selectAnnotation(id, anchor),
      onTextSelected: (selections, anchor, source) => {
        setPopover(null);
        // Bôi màu: chọn bằng chuột hay kéo bút qua chữ thì tô ngay. Chạm giữ trên iPad thì hiện menu
        // để chọn màu (lúc đó người dùng có thể còn đang chỉnh vùng chọn).
        if (toolRef.current === "highlight" && source === "pointer") {
          for (const s of selections) store.createHighlight(s.page, s.rects, s.text, colorRef.current);
          window.getSelection()?.removeAllRanges();
          return;
        }
        setSelPopup({ anchor, selections });
      },
      onNoteCreated: (note: NoteAnnotation, anchor) => {
        setTool("select");
        selectAnnotation(note.id, anchor, true);
      },
    });
    overlayRef.current = overlay;

    (async () => {
      try {
        const info = await api.paper(paperId);
        if (disposed) return;
        setPaper(info);
        setTabTitle(paperId, info.title);
        chat.setPaperSize(info.size);
        if (activeRef.current) document.title = `${info.title} · Paper Reader`;
        const [doc] = await Promise.all([view.open(api.pdfUrl(paperId)), store.load()]);
        if (disposed) return;
        setNumPages(doc.numPages);
        overlay.renderAll();
        embed.start();
        const rect = containerRef.current?.getBoundingClientRect();
        sizedFor.current = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "";
        // Về trang đọc lần trước (trừ khi mở từ link tới một trang cụ thể).
        if (lastPage && lastPage > 1 && !paperIntents.get()[paperId]?.page) {
          await view.pagesReady();
          if (disposed) return;
          view.goToPage(Math.min(lastPage, doc.numPages));
        }
        restored = true;
        if (store.importedCount) {
          showToast(t("Đã lấy lại {n} chú thích Paper Reader có sẵn trong file PDF.", { n: store.importedCount }), { timeout: 6000 });
        }
        // Tên bài còn lấy từ tên file: đoán từ dòng chữ lớn nhất ở trang đầu.
        if (info.titleSource === "file") {
          const guess = await guessTitleFromPdf(doc);
          if (guess && !disposed) {
            const updated = await api.guessTitle(paperId, { title: guess }).catch(() => null);
            if (updated && !disposed) {
              setPaper(updated);
              setTabTitle(paperId, updated.title);
              patchPaper(updated);
              scheduleLibraryRefresh();
            }
          }
        }
      } catch (error) {
        if (!disposed) setLoadError((error as Error).message || t("Không mở được bài báo."));
      }
    })();
    void chat.load();

    const onPageHide = () => void store.flush(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      disposed = true;
      window.removeEventListener("pagehide", onPageHide);
      void store.flush();
      embed.destroy();
      overlay.destroy();
      view.destroy();
    };
  }, [paperId, store, chat, embed, selectAnnotation, goToPageWhenReady]);

  // Mở từ link hay từ màn hình khác: tới đúng trang, điền sẵn câu hỏi ở khung Trợ lý AI.
  useEffect(() => {
    const apply = () => {
      if (!paperIntents.get()[paperId]) return;
      const intent = takeIntent(paperId);
      if (!intent) return;
      if (intent.ask) {
        setSidebarOpen(true);
        setTab("ai");
        chat.prefill(intent.ask);
      }
      if (intent.page) goToPageWhenReady(intent.page);
    };
    apply();
    return paperIntents.subscribe(apply);
  }, [paperId, chat, goToPageWhenReady]);

  // Tab vừa được mở lại: tiêu đề cửa sổ, chỉnh cỡ trang nếu cửa sổ đã đổi kích thước lúc tab ẩn.
  useEffect(() => {
    if (!active) return;
    if (paper) document.title = `${paper.title} · Paper Reader`;
    const view = viewRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    const size = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "";
    if (view?.doc && scaleMode !== "custom" && size && size !== sizedFor.current) {
      sizedFor.current = size;
      view.setScale(scaleMode);
    }
  }, [active, paper?.title]);

  // Vẽ lại lớp chú thích khi danh sách thay đổi.
  useEffect(() => {
    let last = store.items;
    return store.subscribe(() => {
      if (store.items === last) return;
      last = store.items;
      overlayRef.current?.renderAll();
      if (selectedId && !store.get(selectedId)) selectAnnotation(null);
    });
  }, [store, selectedId, selectAnnotation]);

  useEffect(() => {
    localStorage.setItem("pr-color", color);
  }, [color]);

  useEffect(() => {
    localStorage.setItem("pr-finger-draw", fingerDraw ? "1" : "0");
  }, [fingerDraw]);

  // Xoay iPad: dọc thì đóng ngăn kéo thanh bên để PDF rộng hết màn, ngang thì mở lại cột bên.
  const seenNarrow = useRef(narrow);
  useEffect(() => {
    if (seenNarrow.current === narrow) return;
    seenNarrow.current = narrow;
    setSidebarOpen(!narrow);
  }, [narrow]);

  // Giữ "vừa chiều rộng" khi đổi kích thước cửa sổ hoặc thanh bên (chỉ tab đang mở).
  useEffect(() => {
    const view = viewRef.current;
    if (!active || !view?.doc || scaleMode === "custom") return;
    const handle = setTimeout(() => {
      view.setScale(scaleMode);
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) sizedFor.current = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    }, 60);
    return () => clearTimeout(handle);
  }, [sidebarOpen, sidebarWidth, scaleMode]);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (scaleMode === "custom") return;
        viewRef.current?.setScale(scaleMode);
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) sizedFor.current = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
      }, 80);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (timer) clearTimeout(timer);
    };
  }, [scaleMode, active]);

  const deleteAnnotation = useCallback(
    (id: string) => {
      const removed = store.remove(id);
      selectAnnotation(null);
      if (removed.length) {
        showToast(t("Đã xóa chú thích."), { action: { label: t("Hoàn tác"), run: () => store.undoDelete() } });
      }
    },
    [store, selectAnnotation],
  );

  // Phím tắt (chỉ tab đang mở).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.key === "Escape") {
        setTool("select");
        setSelPopup(null);
        selectAnnotation(null);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        deleteAnnotation(selectedId);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (store.undoDelete()) {
          e.preventDefault();
          showToast(t("Đã khôi phục chú thích."));
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const match = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
      if (match) setTool(match.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, selectedId, store, deleteAnnotation, selectAnnotation]);

  // Ctrl + lăn chuột để phóng to/thu nhỏ trang PDF.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setScaleMode("custom");
      viewRef.current?.zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Chụm hai ngón để phóng to/thu nhỏ (iPad). Trong lúc chụm PDF.js chỉ giãn tạm hình đang có,
  // nhấc tay ra mới vẽ lại cho nét. Chặn Safari phóng to cả trang.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let pinch: { distance: number; scale: number; x: number; y: number } | null = null;
    const measure = (e: TouchEvent) => {
      const a = e.touches[0]!;
      const b = e.touches[1]!;
      return { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        pinch = null;
        return;
      }
      const view = viewRef.current;
      const m = measure(e);
      if (!view?.doc || m.distance < 8) return;
      e.preventDefault();
      pinch = { distance: m.distance, scale: view.scale, x: m.x, y: m.y };
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const view = viewRef.current;
      if (!view) return;
      const m = measure(e);
      // Hai ngón cùng dời đi: trang đi theo.
      el.scrollBy(pinch.x - m.x, pinch.y - m.y);
      pinch.x = m.x;
      pinch.y = m.y;
      const rect = el.getBoundingClientRect();
      if (view.zoomTo(pinch.scale * (m.distance / pinch.distance), [m.x - rect.left, m.y - rect.top], 400)) setScaleMode("custom");
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    const stopPageZoom = (e: Event) => e.preventDefault();
    el.addEventListener("touchstart", onStart, { passive: false });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    el.addEventListener("gesturestart", stopPageZoom);
    el.addEventListener("gesturechange", stopPageZoom);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
      el.removeEventListener("gesturestart", stopPageZoom);
      el.removeEventListener("gesturechange", stopPageZoom);
    };
  }, []);

  const onCite = useCallback(async (target: number, citedText?: string) => {
    const view = viewRef.current;
    const overlay = overlayRef.current;
    if (!view || !overlay) return;
    view.goToPage(target);
    if (!citedText) return;
    if (!(await view.waitForTextLayer(target))) return;
    const rects = overlay.findTextRects(target, citedText);
    if (rects.length) {
      const merged = mergeLineRects(rects);
      overlay.flash(target, merged);
      view.goToPage(target, merged[0]!.y);
    }
  }, []);

  const goToAnnotation = useCallback(
    (id: string) => {
      const a = store.get(id);
      const view = viewRef.current;
      if (!a || !view) return;
      view.goToPage(a.page);
      requestAnimationFrame(() => view.goToPage(a.page, topOf(a)));
      selectAnnotation(id);
      const r = annotationAnchorRect(a);
      if (a.type === "highlight") overlayRef.current?.flash(a.page, a.rects, 1600);
      else overlayRef.current?.flash(a.page, [{ x: r.x - 0.005, y: r.y - 0.005, w: r.w + 0.01, h: r.h + 0.01 }], 1600);
    },
    [store, selectAnnotation],
  );

  const saveTurnAsNote = useCallback(
    (turn: ChatTurn) => {
      const markdown = answerToMarkdown(turn.answer, turn.docMode);
      const sel = turn.selection;
      let savedId: string;
      let savedPage: number;
      if (sel?.rects?.length) {
        const existing = store.items.find((a) => a.type === "highlight" && a.page === sel.page && a.text === sel.text);
        if (existing) {
          store.update(existing.id, { note: existing.note.trim() ? `${existing.note}\n\n---\n\n${markdown}` : markdown });
          savedId = existing.id;
        } else {
          savedId = store.createHighlight(sel.page, sel.rects, sel.text, colorRef.current, markdown, "ai").id;
        }
        savedPage = sel.page;
      } else {
        savedPage = viewRef.current?.currentPage ?? 1;
        const stacked = store.items.filter((a) => a.type === "note" && a.page === savedPage && a.source === "ai").length;
        const now = new Date().toISOString();
        const note: NoteAnnotation = {
          id: uid("n"),
          type: "note",
          page: savedPage,
          x: 0.012,
          y: Math.min(0.92, 0.02 + stacked * 0.035),
          color: colorRef.current,
          note: t("**{turn}** (trợ lý AI)\n\n{markdown}", { turn: turnTitle(turn), markdown }),
          source: "ai",
          createdAt: now,
          updatedAt: now,
        };
        store.add(note);
        savedId = note.id;
      }
      showToast(t("Đã lưu vào chú thích ở trang {page}.", { page: savedPage }), {
        action: {
          label: t("Xem"),
          run: () => {
            setSidebarOpen(true);
            setTab("notes");
            goToAnnotation(savedId);
          },
        },
      });
    },
    [store, goToAnnotation],
  );

  const onSelectionHighlight = (c: AnnotationColor, withNote: boolean) => {
    if (!selPopup) return;
    const created = selPopup.selections.map((s) => store.createHighlight(s.page, s.rects, s.text, c));
    setColor(c);
    window.getSelection()?.removeAllRanges();
    const anchor = selPopup.anchor;
    setSelPopup(null);
    if (withNote && created[0]) selectAnnotation(created[0].id, anchor, true);
  };

  const onSelectionExplain = (mode: ExplainMode) => {
    if (!selPopup) return;
    const selection = combineSelection(selPopup.selections);
    setSelPopup(null);
    window.getSelection()?.removeAllRanges();
    openAi();
    void chat.send({ kind: "explain", mode, selection });
  };

  const onSelectionAsk = () => {
    if (!selPopup) return;
    chat.setDraftSelection(combineSelection(selPopup.selections));
    setSelPopup(null);
    openAi();
  };

  const onSelectionCopy = async () => {
    if (!selPopup) return;
    const ok = await copyText(selPopup.selections.map((s) => s.text).join("\n"));
    setSelPopup(null);
    showToast(ok ? t("Đã sao chép đoạn chữ.") : t("Không sao chép được."), ok ? {} : { kind: "error" });
  };

  const exportPdf = async () => {
    const view = viewRef.current;
    if (!view?.doc || !paper) return;
    if (!store.items.length) {
      showToast(t("Chưa có chú thích nào để xuất."));
      return;
    }
    setBusyExport(true);
    try {
      await store.flush();
      const res = await fetch(api.pdfUrl(paperId));
      if (!res.ok) throw new Error(t("Không đọc được file PDF gốc."));
      const { bytes, count } = await exportAnnotatedPdf(await res.arrayBuffer(), view.doc, store.sorted());
      downloadBlob(new Blob([bytes as BlobPart], { type: "application/pdf" }), t("{title} (chú thích).pdf", { title: safeFileName(paper.title) }));
      showToast(t("Đã xuất bản sao PDF kèm {n} chú thích.", { n: count }));
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    } finally {
      setBusyExport(false);
    }
  };

  const revealFile = async () => {
    try {
      await api.revealPaper(paperId);
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    }
  };

  const setEmbed = async (enabled: boolean) => {
    try {
      await store.flush();
      const status = await embed.setEnabled(enabled);
      if (status.state === "error" || status.state === "unsupported") showToast(status.message ?? t("Chưa ghi được vào file PDF."), { kind: "error" });
      else showToast(enabled ? t("Đã ghi {n} chú thích vào file PDF.", { n: status.count }) : t("Đã gỡ chú thích khỏi file PDF."));
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    }
  };

  const exportMarkdown = (includeChat: boolean) => {
    if (!paper) return;
    const md = buildMarkdownExport(paper, store.sorted(), chat.turns, includeChat);
    downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), t("{title} - ghi chú.md", { title: safeFileName(paper.title) }));
    showToast(t("Đã xuất file Markdown."));
  };

  const startResize = (e: PointerEvent) => {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setSidebarWidth(clamp(window.innerWidth - ev.clientX, 320, Math.min(900, window.innerWidth - 420)));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      setSidebarWidth((w) => {
        localStorage.setItem("pr-sidebar", String(w));
        return w;
      });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };

  const goToPageInput = () => {
    const n = Number.parseInt(pageInput, 10);
    if (Number.isFinite(n) && n >= 1 && n <= numPages) viewRef.current?.goToPage(n);
    else setPageInput(String(page));
  };

  const popoverAnnotation = popover ? store.get(popover.id) : undefined;
  const embedStatus = embed.status;
  let saveLabel = "";
  let saveTitle = "";
  let saveIcon: IconName | null = null;
  let saveProblem: string | null = null;
  if (store.saveState === "saving") saveLabel = t("Đang lưu…");
  else if (store.saveState === "error") {
    saveLabel = t("Chưa lưu được");
    saveIcon = "triangle-exclamation-point";
    saveProblem = t("Chưa lưu được chú thích lên máy chủ Paper Reader (phần mềm có đang chạy không?).");
  } else if (store.loaded) {
    // Chưa có chú thích nào (trong phần mềm lẫn trong file) thì không cần nói tới việc ghi vào file.
    const nothingToWrite = !store.items.length && !embedStatus?.count;
    if (embedStatus?.state === "pending" && !nothingToWrite) {
      saveLabel = t("Đang ghi vào PDF…");
      saveTitle = t("Đang ghi chú thích vào chính file PDF");
    } else if (embedStatus?.state === "error" || embedStatus?.state === "unsupported") {
      saveLabel = embedStatus.state === "error" ? t("Chưa ghi vào PDF") : t("Không ghi được vào PDF");
      saveIcon = "triangle-exclamation-point";
      saveProblem = embedStatus.message ?? t("Chưa ghi được chú thích vào file PDF.");
    } else if (embedStatus?.state === "synced" && embedStatus.count > 0) {
      saveLabel = t("Đã lưu vào PDF");
      saveIcon = "check";
      saveTitle = t("{n} chú thích đã nằm trong chính file PDF: mở bằng Foxit, Acrobat, Edge… đều thấy.", { n: embedStatus.count });
    } else {
      saveLabel = t("Đã lưu");
      saveIcon = "check";
    }
  }

  const exportEntries = (): MenuEntry[] => [
    { label: t("Bản sao PDF kèm chú thích (để gửi người khác)"), icon: "file-down", onSelect: () => void exportPdf() },
    { label: t("Markdown: tóm tắt + chú thích"), icon: "file-text", onSelect: () => exportMarkdown(false) },
    { label: t("Markdown: kèm toàn bộ hỏi đáp"), icon: "messages-square", onSelect: () => exportMarkdown(true) },
    { kind: "separator" },
    // Mở File Explorer chỉ làm được ngay trên máy tính.
    ...(isRemote() ? [] : [{ label: t("Mở thư mục chứa file PDF"), icon: "folder-open" as IconName, onSelect: () => void revealFile() }]),
    ...(embedStatus?.off === "paper" ? [{ label: t("Ghi chú thích vào file PDF này"), icon: "notebook-pen" as IconName, onSelect: () => void setEmbed(true) }] : []),
    ...(embedStatus && !embedStatus.off
      ? [{ label: t("Gỡ chú thích khỏi file PDF…"), icon: "eraser" as IconName, hint: t("Chỉ giữ trong Paper Reader"), onSelect: () => setConfirmEmbedOff(true) }]
      : []),
  ];

  return (
    <div class={`reader tool-${tool}${touch && fingerDraw ? " finger-draw" : ""}`}>
      <header class="toolbar" aria-label={t("Thanh công cụ đọc")}>
        <div class="toolbar-group">
          <button class="icon-btn" disabled={page <= 1} onClick={() => viewRef.current?.goToPage(page - 1)} title={t("Trang trước")} aria-label={t("Trang trước")}>
            <Icon name="chevron-up" size={17} />
          </button>
          <input
            class="page-input"
            value={pageInput}
            aria-label={t("Trang")}
            onInput={(e) => setPageInput((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") goToPageInput();
            }}
            onBlur={goToPageInput}
          />
          <span class="page-total">/ {numPages || "…"}</span>
          <button class="icon-btn" disabled={page >= numPages} onClick={() => viewRef.current?.goToPage(page + 1)} title={t("Trang sau")} aria-label={t("Trang sau")}>
            <Icon name="chevron-down" size={17} />
          </button>
        </div>
        <div class="toolbar-group">
          <button
            class="icon-btn zoom-step"
            title={t("Thu nhỏ (Ctrl + lăn chuột)")}
            aria-label={t("Thu nhỏ")}
            onClick={() => {
              setScaleMode("custom");
              viewRef.current?.zoomBy(1 / 1.15);
            }}
          >
            <Icon name="zoom-out" size={17} />
          </button>
          <select
            class="zoom-select"
            aria-label={t("Cỡ trang")}
            value={scaleMode === "custom" ? "custom" : scaleMode}
            onChange={(e) => {
              const v = (e.target as HTMLSelectElement).value;
              if (v === "page-width" || v === "page-fit") {
                setScaleMode(v);
                viewRef.current?.setScale(v);
              } else if (v !== "custom") {
                setScaleMode("custom");
                viewRef.current?.setScale(Number(v));
              }
            }}
          >
            <option value="page-width">{t("Vừa chiều rộng")}</option>
            <option value="page-fit">{t("Vừa trang")}</option>
            {[0.75, 1, 1.25, 1.5, 2].map((v) => (
              <option value={String(v)}>{v * 100}%</option>
            ))}
            <option value="custom" hidden>
              {Math.round(scale * 100)}%
            </option>
          </select>
          <button
            class="icon-btn zoom-step"
            title={t("Phóng to (Ctrl + lăn chuột)")}
            aria-label={t("Phóng to")}
            onClick={() => {
              setScaleMode("custom");
              viewRef.current?.zoomBy(1.15);
            }}
          >
            <Icon name="zoom-in" size={17} />
          </button>
        </div>
        <div class="toolbar-group tools" role="radiogroup" aria-label={t("thanh công cụ|Công cụ")}>
          {TOOLS.map((item) => (
            <button
              class={`tool${tool === item.id ? " is-active" : ""}`}
              role="radio"
              aria-checked={tool === item.id}
              title={t("{label} (phím {key})", { label: item.label, key: item.key })}
              aria-label={item.label}
              onClick={() => setTool(tool === item.id && item.id !== "select" ? "select" : item.id)}
            >
              <Icon name={item.icon} size={17} />
            </button>
          ))}
        </div>
        <div class="toolbar-group" role="radiogroup" aria-label={t("Màu")}>
          {COLOR_ORDER.map((c) => (
            <button
              class={`color-dot${color === c ? " is-active" : ""}`}
              role="radio"
              aria-checked={color === c}
              style={{ background: COLORS[c].hex }}
              title={t("Màu {color}", { color: t(COLORS[c].label).toLowerCase() })}
              aria-label={t("Màu {color}", { color: t(COLORS[c].label).toLowerCase() })}
              onClick={() => setColor(c)}
            />
          ))}
          {tool === "ink" && (
            <select class="zoom-select" aria-label={t("Độ dày nét")} value={String(inkWidth)} onChange={(e) => setInkWidth(Number((e.target as HTMLSelectElement).value))}>
              {INK_WIDTHS.map((w) => (
                <option value={String(w.value)}>{w.label}</option>
              ))}
            </select>
          )}
        </div>
        {touch && (tool === "ink" || tool === "eraser" || tool === "highlight") && (
          <div class="toolbar-group">
            <button
              class="btn is-small finger-toggle"
              aria-pressed={fingerDraw}
              title={
                fingerDraw
                  ? t("Ngón tay đang vẽ, tẩy và bôi màu. Tắt để chỉ Apple Pencil vẽ, ngón tay cuộn trang.")
                  : t("Bật để vẽ, tẩy, bôi màu bằng ngón tay (khi không có Apple Pencil). Đang tắt: ngón tay để cuộn trang.")
              }
              onClick={() => setFingerDraw(!fingerDraw)}
            >
              <Icon name="hand" size={16} /> {t("Ngón tay")}
            </button>
            {/* iPad không có Ctrl+Z: nút lấy lại chú thích vừa tẩy. */}
            <button
              class="icon-btn"
              title={t("Hoàn tác lần xóa gần nhất")}
              aria-label={t("Hoàn tác lần xóa")}
              disabled={!store.canUndoDelete}
              onClick={() => {
                if (store.undoDelete()) showToast(t("Đã khôi phục chú thích."));
              }}
            >
              <Icon name="undo-2" size={17} />
            </button>
          </div>
        )}
        <span
          class={`save-state${saveProblem ? " is-error" : ""}`}
          title={saveProblem ? t("{saveProblem} (bấm để xem)", { saveProblem }) : saveTitle}
          role={saveProblem ? "button" : undefined}
          tabIndex={saveProblem ? 0 : undefined}
          onClick={saveProblem ? () => showToast(saveProblem!, { kind: "error", timeout: 9000 }) : undefined}
        >
          {saveIcon && <Icon name={saveIcon} size={14} />}
          {saveLabel}
        </span>
        <div class="toolbar-spacer" />
        {/* Máy cảm ứng và màn hẹp: nút Xuất chỉ còn biểu tượng, bỏ nút Cài đặt (đã có ở cột bên trái), để thanh
            công cụ vừa một hàng trên iPad nằm ngang (1133–1194px) và gọn trong hai hàng khi dựng đứng. */}
        <MenuButton
          entries={exportEntries}
          label={t("Xuất và tùy chọn file")}
          icon="download"
          text={busyExport ? t("Đang xuất…") : narrow || touch ? undefined : t("Xuất")}
          disabled={busyExport}
        />
        {!narrow && !touch && (
          <button class="icon-btn" title={t("Cài đặt")} aria-label={t("Cài đặt")} onClick={openSettings}>
            <Icon name="settings" size={17} />
          </button>
        )}
        <button
          class={`icon-btn${sidebarOpen ? " is-active" : ""}`}
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title={sidebarOpen ? t("Ẩn thanh bên") : t("Hiện Trợ lý AI và chú thích")}
          aria-label={sidebarOpen ? t("Ẩn thanh bên") : t("Hiện thanh bên")}
          aria-pressed={sidebarOpen}
        >
          <Icon name={sidebarOpen ? "panel-right-close" : "panel-right-open"} size={17} />
        </button>
      </header>
      {confirmEmbedOff && (
        <div class="reader-confirm">
          <InlineConfirm
            message={t("Gỡ các chú thích của Paper Reader khỏi file PDF? Chú thích vẫn còn trong Paper Reader, nhưng mở bằng Foxit, Acrobat… sẽ không thấy nữa.")}
            confirmLabel={t("Gỡ khỏi file")}
            onConfirm={async () => {
              await setEmbed(false);
              setConfirmEmbedOff(false);
            }}
            onCancel={() => setConfirmEmbedOff(false)}
          />
        </div>
      )}
      <div class="reader-body">
        <div class="viewer-wrap">
          <div ref={containerRef} class="viewer-container">
            <div class="pdfViewer" />
          </div>
          {!numPages && !loadError && (
            <div class="viewer-loading">
              <Spinner label={t("Đang mở bài")} />
            </div>
          )}
          {loadError && (
            <div class="load-error">
              <EmptyState
                icon="triangle-exclamation-point"
                title={t("Không mở được bài báo")}
                actions={
                  <>
                    <button class="btn" onClick={() => closeTab(paperId)}>
                      <Icon name="x" size={15} /> {t("Đóng tab")}
                    </button>
                    <button class="btn" onClick={showLibrary}>
                      <Icon name="library" size={15} /> {t("Về thư viện")}
                    </button>
                  </>
                }
              >
                {loadError}
              </EmptyState>
            </div>
          )}
        </div>
        {sidebarOpen && (
          <aside class={`sidebar${narrow ? " is-drawer" : ""}`} style={narrow ? undefined : { width: `${sidebarWidth}px` }} aria-label={t("Thanh bên")}>
            {!narrow && <div class="sidebar-resize" onPointerDown={startResize} title={t("Kéo để đổi độ rộng")} />}
            <div class="sidebar-tabs" role="tablist" aria-label={t("Thanh bên")}>
              <button role="tab" aria-selected={tab === "ai"} class={tab === "ai" ? "is-active" : ""} onClick={() => setTab("ai")}>
                <Icon name="sparkles" size={15} /> {t("Trợ lý AI")}
              </button>
              <button role="tab" aria-selected={tab === "notes"} class={tab === "notes" ? "is-active" : ""} onClick={() => setTab("notes")}>
                <Icon name="highlighter" size={15} /> {t("Chú thích")} <span class="count">{store.items.length}</span>
              </button>
              <button role="tab" aria-selected={tab === "graph"} class={tab === "graph" ? "is-active" : ""} onClick={() => setTab("graph")}>
                <Icon name="waypoints" size={15} /> {t("Đồ thị")}
                {graphJob === "queued" || graphJob === "running" ? (
                  <Spinner label={t("Đang dựng đồ thị nhỏ")} />
                ) : graphJob === "error" ? (
                  <Icon name="circle-exclamation-point" size={14} class="tab-warn" title={t("Dựng đồ thị nhỏ bị lỗi")} />
                ) : graphCount > 0 ? (
                  <span class="count">{graphCount}</span>
                ) : null}
              </button>
            </div>
            <div class="sidebar-body">
              {tab === "ai" ? (
                <ChatPanel chat={chat} onCite={onCite} onSaveAsNote={saveTurnAsNote} onOpenSettings={openSettings} />
              ) : tab === "graph" ? (
                <GraphPanel paperId={paperId} title={paper?.title ?? ""} chat={chat} graph={paperGraph} onGoToPage={(p) => void onCite(p)} />
              ) : (
                <AnnotationList
                  store={store}
                  selectedId={selectedId}
                  onSelect={goToAnnotation}
                  onAskAi={(items, label) => {
                    chat.setAttachment({ label, annotations: digestAnnotations(items) });
                    openAi();
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>
      {active && selPopup && (
        <SelectionPopup
          anchor={selPopup.anchor}
          selections={selPopup.selections}
          color={color}
          onHighlight={onSelectionHighlight}
          onExplain={onSelectionExplain}
          onAsk={onSelectionAsk}
          onCopy={() => void onSelectionCopy()}
          onClose={() => setSelPopup(null)}
        />
      )}
      {active && popover && popoverAnnotation && (
        <AnnotationPopover
          key={popover.id}
          anchor={popover.anchor}
          annotation={popoverAnnotation}
          autoFocus={popover.autoFocus}
          onChange={(patch) => {
            store.update(popover.id, patch);
            if (typeof patch.color === "string") setColor(patch.color as AnnotationColor);
          }}
          onDelete={() => deleteAnnotation(popover.id)}
          onAskAi={() => {
            const a = popoverAnnotation;
            if (a.type !== "highlight") return;
            setPopover(null);
            openAi();
            void chat.send({ kind: "explain", mode: "explain", selection: { text: a.text, page: a.page, rects: a.rects } });
          }}
          onEditText={() => {
            const id = popover.id;
            setPopover(null);
            overlayRef.current?.startEditing(id);
          }}
          onClose={() => setPopover(null)}
        />
      )}
    </div>
  );
}

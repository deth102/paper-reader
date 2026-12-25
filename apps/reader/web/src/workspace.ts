/*
 * Khung làm việc: màn hình đang xem (Đọc báo, Đồ thị, Cài đặt), các tab bài báo, thư mục đang chọn.
 * Lưu vào localStorage để mở lại app vẫn như lúc đóng.
 *
 * Đường dẫn trong app (#/paper/<id>, #/graph...) dùng để mở từ link (paper-reader://, menu của bản desktop)
 * và để tải lại trang không mất chỗ; trạng thái thật nằm ở đây.
 */
import type { LibraryScope } from "../../shared/types.ts";
import { createStore } from "./store.ts";

export type View = "read" | "graph" | "settings";
/** Phạm vi của màn hình Đồ thị: như thư viện, hoặc một bài. */
export type GraphScope = LibraryScope | { kind: "paper"; id: string };

export interface PaperTab {
  id: string;
  /** Tên bài lúc mở tab (để hiện ngay khi thư viện chưa tải xong). */
  title: string;
}

export interface Workspace {
  view: View;
  tabs: PaperTab[];
  /** Tab đang mở; null = tab Thư viện. */
  active: string | null;
  /** Thư mục đang chọn ở tab Thư viện. */
  folder: LibraryScope;
  /** Bài đang chọn trong danh sách (hiện ở khung xem trước). */
  selected: string | null;
  graphScope: GraphScope;
  graphPanel: "details" | "ask";
  /** Thư mục đang mở rộng trong cây (đường dẫn viết thường). */
  expanded: string[];
}

const STORAGE_KEY = "pr-workspace";
/** Số tab đọc giữ sẵn trong bộ nhớ (tab khác mở lại sẽ tải lại PDF). */
const MAX_MOUNTED = 5;
const ID_RE = /^[A-Za-z0-9-]{3,64}$/;

const DEFAULT: Workspace = {
  view: "read",
  tabs: [],
  active: null,
  folder: { kind: "all" },
  selected: null,
  graphScope: { kind: "all" },
  graphPanel: "details",
  expanded: [],
};

function isScope(value: unknown): value is LibraryScope {
  const v = value as { kind?: unknown; path?: unknown } | null;
  if (!v || typeof v !== "object") return false;
  if (v.kind === "all" || v.kind === "unfiled") return true;
  return v.kind === "folder" && typeof v.path === "string" && v.path.length > 0;
}

function isGraphScope(value: unknown): value is GraphScope {
  const v = value as { kind?: unknown; id?: unknown } | null;
  if (v && v.kind === "paper") return typeof v.id === "string" && ID_RE.test(v.id);
  return isScope(value);
}

function load(): Workspace {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Workspace> | null;
    if (!raw || typeof raw !== "object") return { ...DEFAULT };
    const tabs = Array.isArray(raw.tabs)
      ? raw.tabs
          .filter((t): t is PaperTab => !!t && typeof t.id === "string" && ID_RE.test(t.id))
          .map((t) => ({ id: t.id, title: typeof t.title === "string" ? t.title.slice(0, 300) : "" }))
          .slice(0, 40)
      : [];
    const active = typeof raw.active === "string" && tabs.some((t) => t.id === raw.active) ? raw.active : null;
    return {
      view: raw.view === "graph" || raw.view === "settings" ? raw.view : "read",
      tabs,
      active,
      folder: isScope(raw.folder) ? raw.folder : { kind: "all" },
      selected: typeof raw.selected === "string" && ID_RE.test(raw.selected) ? raw.selected : null,
      graphScope: isGraphScope(raw.graphScope) ? raw.graphScope : { kind: "all" },
      graphPanel: raw.graphPanel === "ask" ? "ask" : "details",
      expanded: Array.isArray(raw.expanded) ? raw.expanded.filter((p): p is string => typeof p === "string").slice(0, 200) : [],
    };
  } catch {
    return { ...DEFAULT };
  }
}

export const workspace = createStore<Workspace>(load());

/** Các tab đọc đang giữ trong bộ nhớ, tab dùng gần nhất đứng đầu. */
export const mountedReaders = createStore<string[]>(workspace.get().active ? [workspace.get().active!] : []);

/** Việc cần làm khi tab bài mở ra: tới trang, điền sẵn câu hỏi. Trình đọc lấy rồi xóa. */
export interface PaperIntent {
  page?: number;
  ask?: string;
}
export const paperIntents = createStore<Record<string, PaperIntent>>({});

/** Bài đang được AI trả lời (để tab hiện dấu hiệu). */
export const answering = createStore<ReadonlySet<string>>(new Set());

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveWorkspace(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace.get()));
  } catch {
    // Hết chỗ lưu: bỏ qua, lần sau mở app về mặc định.
  }
}
workspace.subscribe(() => {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWorkspace, 150);
  syncHash();
});
// Đóng hay tải lại trang ngay sau khi đổi tab: lưu luôn phần còn chờ, kẻo mở lại thấy tab cũ.
addEventListener("pagehide", () => {
  if (saveTimer) saveWorkspace();
});

function update(patch: Partial<Workspace> | ((w: Workspace) => Partial<Workspace>)): void {
  const current = workspace.get();
  const next = typeof patch === "function" ? patch(current) : patch;
  workspace.set({ ...current, ...next });
}

function touchMounted(id: string): void {
  const list = mountedReaders.get();
  if (list[0] === id) return;
  mountedReaders.set([id, ...list.filter((x) => x !== id)].slice(0, MAX_MOUNTED));
}

// ---------- Điều hướng ----------

export function showView(view: View): void {
  update({ view });
}

export function showLibrary(): void {
  update({ view: "read", active: null });
}

export function activateTab(id: string | null): void {
  if (id) touchMounted(id);
  update({ view: "read", active: id });
}

export interface OpenPaperOptions extends PaperIntent {
  title?: string;
}

/** Mở bài trong tab riêng (đã mở thì chuyển tới tab đó). */
export function openPaper(id: string, options: OpenPaperOptions = {}): void {
  if (!ID_RE.test(id)) return;
  const { title, ...intent } = options;
  if (intent.page || intent.ask) paperIntents.set({ ...paperIntents.get(), [id]: intent });
  touchMounted(id);
  update((w) => {
    if (w.tabs.some((t) => t.id === id)) {
      return { view: "read", active: id, tabs: title ? w.tabs.map((t) => (t.id === id && !t.title ? { ...t, title } : t)) : w.tabs };
    }
    // Tab mới đứng ngay sau tab đang mở (như trình duyệt).
    const at = w.active ? w.tabs.findIndex((t) => t.id === w.active) + 1 : w.tabs.length;
    const tabs = [...w.tabs.slice(0, at), { id, title: title ?? "" }, ...w.tabs.slice(at)];
    return { view: "read", active: id, tabs };
  });
}

export function closeTab(id: string): void {
  const w = workspace.get();
  const index = w.tabs.findIndex((t) => t.id === id);
  if (index < 0) return;
  const tabs = w.tabs.filter((t) => t.id !== id);
  let active = w.active;
  if (active === id) {
    const neighbor = tabs[index] ?? tabs[index - 1];
    active = neighbor ? neighbor.id : null;
    if (active) touchMounted(active);
  }
  mountedReaders.set(mountedReaders.get().filter((x) => x !== id));
  update({ tabs, active });
}

/** Chuyển tab sang vị trí khác (kéo thả trên thanh tab). */
export function moveTab(id: string, toIndex: number): void {
  update((w) => {
    const from = w.tabs.findIndex((t) => t.id === id);
    if (from < 0) return {};
    const tabs = [...w.tabs];
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(tabs.length, toIndex)), 0, tab!);
    return { tabs };
  });
}

/** Tab kế tiếp / trước đó (Ctrl+Tab, Ctrl+Shift+Tab); tab Thư viện đứng đầu. */
export function cycleTab(step: 1 | -1): void {
  const w = workspace.get();
  const order: (string | null)[] = [null, ...w.tabs.map((t) => t.id)];
  const index = order.indexOf(w.view === "read" ? w.active : null);
  const next = order[(index + step + order.length) % order.length] ?? null;
  activateTab(next);
}

export function setTabTitle(id: string, title: string): void {
  const w = workspace.get();
  if (!title || !w.tabs.some((t) => t.id === id && t.title !== title)) return;
  update({ tabs: w.tabs.map((t) => (t.id === id ? { ...t, title } : t)) });
}

export function setFolder(folder: LibraryScope): void {
  update({ folder, selected: null });
}

export function selectPaper(id: string | null): void {
  if (workspace.get().selected !== id) update({ selected: id });
}

export function openGraph(scope?: GraphScope, panel?: Workspace["graphPanel"]): void {
  update((w) => ({ view: "graph", graphScope: scope ?? w.graphScope, graphPanel: panel ?? w.graphPanel }));
}

export function setGraphScope(scope: GraphScope): void {
  update({ graphScope: scope });
}

export function setGraphPanel(panel: Workspace["graphPanel"]): void {
  update({ graphPanel: panel });
}

export function openSettings(): void {
  update({ view: "settings" });
}

export function setExpanded(path: string, open: boolean): void {
  const key = path.toLowerCase();
  update((w) => {
    const has = w.expanded.includes(key);
    if (has === open) return {};
    return { expanded: open ? [...w.expanded, key] : w.expanded.filter((p) => p !== key) };
  });
}

function movePath(path: string, from: string, to: string): string | null {
  const a = path.toLowerCase();
  const b = from.toLowerCase();
  if (a === b) return to;
  if (a.startsWith(`${b}/`)) return `${to}${path.slice(from.length)}`;
  return null;
}

/** Thư mục vừa đổi tên: cập nhật thư mục đang chọn, cây, phạm vi đồ thị. */
export function folderRenamed(from: string, to: string): void {
  update((w) => {
    const folder = w.folder.kind === "folder" ? { kind: "folder" as const, path: movePath(w.folder.path, from, to) ?? w.folder.path } : w.folder;
    const graphScope =
      w.graphScope.kind === "folder" ? { kind: "folder" as const, path: movePath(w.graphScope.path, from, to) ?? w.graphScope.path } : w.graphScope;
    const expanded = w.expanded.map((p) => movePath(p, from, to)?.toLowerCase() ?? p);
    return { folder, graphScope, expanded };
  });
}

/** Thư mục không còn (bị xóa trong app hay trong File Explorer): quay về "Tất cả bài". */
export function folderGone(path: string): void {
  update((w) => {
    const gone = (p: string) => movePath(p, path, "") !== null;
    return {
      folder: w.folder.kind === "folder" && gone(w.folder.path) ? { kind: "all" } : w.folder,
      graphScope: w.graphScope.kind === "folder" && gone(w.graphScope.path) ? { kind: "all" } : w.graphScope,
      expanded: w.expanded.filter((p) => !gone(p)),
    };
  });
}

/** Trình đọc lấy việc cần làm khi mở (rồi xóa đi). */
export function takeIntent(id: string): PaperIntent | null {
  const all = paperIntents.get();
  const intent = all[id];
  if (!intent) return null;
  const { [id]: _taken, ...rest } = all;
  paperIntents.set(rest);
  return intent;
}

export function setAnswering(id: string, busy: boolean): void {
  const current = answering.get();
  if (current.has(id) === busy) return;
  const next = new Set(current);
  if (busy) next.add(id);
  else next.delete(id);
  answering.set(next);
}

// ---------- Đường dẫn trong app ----------

function currentRoute(): string {
  const w = workspace.get();
  if (w.view === "graph") return "#/graph";
  if (w.view === "settings") return "#/settings";
  return w.active ? `#/paper/${w.active}` : "#/";
}

function syncHash(): void {
  const route = currentRoute();
  if (location.hash !== route) history.replaceState(null, "", route);
}

/**
 * Đi tới một đường dẫn: #/paper/<id>[?page=&ask=], #/graph, #/ask (Đồ thị, khung Hỏi), #/settings, #/ (Thư viện).
 * `startup`: lần đầu mở trang; đường dẫn trống hay "#/" thì giữ nguyên tab đã lưu.
 */
export function applyRoute(hash: string, startup = false): void {
  const paper = /^#\/paper\/([A-Za-z0-9-]+)(?:\?(.*))?$/.exec(hash);
  if (paper) {
    const params = new URLSearchParams(paper[2] ?? "");
    const page = Number(params.get("page"));
    const ask = params.get("ask")?.trim().slice(0, 4000);
    openPaper(paper[1]!, { ...(Number.isInteger(page) && page >= 1 ? { page } : {}), ...(ask ? { ask } : {}) });
  } else if (hash.startsWith("#/graph")) {
    showView("graph");
  } else if (hash.startsWith("#/ask")) {
    openGraph(undefined, "ask");
  } else if (hash.startsWith("#/settings")) {
    showView("settings");
  } else if (!startup) {
    showLibrary();
  }
  syncHash();
}

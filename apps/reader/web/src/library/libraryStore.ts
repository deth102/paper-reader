/*
 * Thư viện dùng chung cho mọi màn hình: danh sách thư mục, bài báo, màu của từng thư mục.
 * Tải lại khi máy chủ báo thư viện đổi (qua /api/events) và sau mỗi thao tác của bạn.
 */
import { t } from "../../../shared/i18n.ts";
import { inScope, type LibraryInfo, type LibraryScope, type PaperRecord } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { createStore } from "../store.ts";
import { folderGone, workspace } from "../workspace.ts";

export interface LibraryState {
  info: LibraryInfo | null;
  error: string | null;
}

export const library = createStore<LibraryState>({ info: null, error: null });

let requestId = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

export async function refreshLibrary(): Promise<LibraryInfo | null> {
  const id = ++requestId;
  try {
    const info = await api.library();
    if (id !== requestId) return library.get().info;
    setLibrary(info);
    return info;
  } catch (error) {
    if (id === requestId) library.set({ ...library.get(), error: (error as Error).message });
    return null;
  }
}

/** Dùng kết quả máy chủ vừa trả về (ví dụ sau khi tạo thư viện) thay cho tải lại. */
export function setLibrary(info: LibraryInfo): void {
  requestId++;
  library.set({ info, error: null });
  // Thư mục đang chọn đã bị xóa hay đổi tên ngoài app: quay về "Tất cả bài".
  const w = workspace.get();
  const known = new Set(info.folders.map((f) => f.toLowerCase()));
  if (w.folder.kind === "folder" && !known.has(w.folder.path.toLowerCase())) folderGone(w.folder.path);
  if (w.graphScope.kind === "folder" && !known.has(w.graphScope.path.toLowerCase())) folderGone(w.graphScope.path);
}

/**
 * Gom nhiều sự kiện liền nhau thành một lần tải lại. Sự kiện đến khi đã hẹn giờ thì không dời lịch:
 * lần tải lại đã hẹn sẽ lấy luôn thay đổi mới, và sự kiện đến dồn dập (hỏi đáp, dựng đồ thị) không làm thư viện chờ mãi.
 */
export function scheduleLibraryRefresh(delay = 200): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void refreshLibrary();
  }, delay);
}

/** Máy chủ vừa trả về thông tin mới của một bài (ví dụ tên đoán từ PDF): hiện ngay, không chờ lần tải lại. */
export function patchPaper(record: Pick<PaperRecord, "id" | "title" | "titleSource" | "authors" | "year">): void {
  const state = library.get();
  if (!state.info?.papers.some((p) => p.id === record.id)) return;
  // Kết quả của lần tải lại đang dở (gửi trước khi đổi) đã cũ: bỏ qua.
  requestId++;
  const papers = state.info.papers.map((p) =>
    p.id === record.id ? { ...p, title: record.title, titleSource: record.titleSource, authors: record.authors ?? p.authors, year: record.year ?? p.year } : p,
  );
  library.set({ ...state, info: { ...state.info, papers } });
}

export function paperById(id: string | null | undefined): PaperRecord | undefined {
  if (!id) return undefined;
  return library.get().info?.papers.find((p) => p.id === id);
}

export function papersIn(info: LibraryInfo, scope: LibraryScope): PaperRecord[] {
  return info.papers.filter((p) => inScope(p.folder, scope));
}

/** Số bài trong từng thư mục, kể cả thư mục con (khóa viết thường); "" = chưa xếp thư mục. */
export function folderCounts(info: LibraryInfo): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of info.papers) {
    if (!p.folder) {
      counts.set("", (counts.get("") ?? 0) + 1);
      continue;
    }
    const parts = p.folder.toLowerCase().split("/");
    for (let i = 1; i <= parts.length; i++) {
      const key = parts.slice(0, i).join("/");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function folderName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** Tên phạm vi để hiển thị. */
export function scopeLabel(scope: LibraryScope): string {
  if (scope.kind === "all") return t("Tất cả bài");
  if (scope.kind === "unfiled") return t("Chưa xếp thư mục");
  return folderName(scope.path);
}

export function sameScope(a: LibraryScope, b: LibraryScope): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "folder" || a.path.toLowerCase() === (b as { path: string }).path.toLowerCase();
}

/** Đường dẫn thư mục tuyệt đối trên đĩa (để hiện và chép). */
export function folderAbsPath(info: LibraryInfo, folder: string): string {
  return folder ? `${info.root}\\${folder.replaceAll("/", "\\")}` : info.root;
}

// ---------- Màu thư mục ----------

/** Bảng màu cờ thư mục (hướng thiết kế "Bút dạ quang"). */
export const FOLDER_PALETTE = [
  { value: "#ffd23f", label: t("Vàng chanh") },
  { value: "#ff8a3d", label: t("Cam") },
  { value: "#ff5d8f", label: t("Hồng") },
  { value: "#5cc46a", label: t("Xanh lá") },
  { value: "#1fb3cc", label: t("Xanh ngọc") },
  { value: "#8a78f5", label: t("Tím") },
] as const;

/** Màu của bài chưa xếp thư mục. */
export const UNFILED_COLOR = "#c9c6bd";

const COLOR_KEY = "pr-folder-colors";

function loadColors(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLOR_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string" && /^#[0-9a-f]{6}$/i.test(e[1])));
  } catch {
    return {};
  }
}

export const folderColors = createStore<Record<string, string>>(loadColors());

folderColors.subscribe(() => {
  try {
    localStorage.setItem(COLOR_KEY, JSON.stringify(folderColors.get()));
  } catch {
    // Bỏ qua.
  }
});

function topKey(path: string): string {
  return (path.split("/")[0] ?? path).toLowerCase();
}

/** Màu vừa gán nhưng chưa lưu (để hai thư mục mới trong cùng một lần vẽ không trùng màu). */
const pendingColors = new Map<string, string>();

/** Màu ít dùng nhất trong các thư mục cấp trên cùng còn tồn tại (màu của thư mục đã xóa không tính). */
function leastUsedColor(): string {
  const colors = folderColors.get();
  const info = library.get().info;
  const live = info ? new Set(info.folders.filter((f) => !f.includes("/")).map((f) => f.toLowerCase())) : null;
  const used = new Map<string, number>(FOLDER_PALETTE.map((c) => [c.value, 0]));
  for (const [key, color] of Object.entries(colors)) {
    if (live && !live.has(key)) continue;
    if (used.has(color)) used.set(color, used.get(color)! + 1);
  }
  for (const color of pendingColors.values()) if (used.has(color)) used.set(color, used.get(color)! + 1);
  // sort ổn định: bằng nhau thì giữ thứ tự bảng màu.
  return [...used.entries()].sort((a, b) => a[1] - b[1])[0]![0];
}

/** Màu thư mục mới sẽ nhận (chỉ xem, không lưu): dùng cho ô nhập tên thư mục mới. */
export function nextFolderColor(): string {
  return leastUsedColor();
}

/** Màu của thư mục (thư mục con dùng màu của thư mục cấp trên cùng). Thư mục mới được gán màu ít dùng nhất. */
export function folderColor(path: string): string {
  if (!path) return UNFILED_COLOR;
  const key = topKey(path);
  const colors = folderColors.get();
  const existing = colors[key] ?? pendingColors.get(key);
  if (existing) return existing;
  const pick = leastUsedColor();
  pendingColors.set(key, pick);
  // Lưu sau khi vẽ xong để không đổi store giữa lúc render.
  queueMicrotask(() => {
    const color = pendingColors.get(key);
    pendingColors.delete(key);
    if (color && !folderColors.get()[key]) folderColors.set({ ...folderColors.get(), [key]: color });
  });
  return pick;
}

export function setFolderColor(path: string, color: string): void {
  folderColors.set({ ...folderColors.get(), [topKey(path)]: color });
}

/** Thư mục cấp trên cùng đổi tên: giữ màu cũ. */
export function moveFolderColor(from: string, to: string): void {
  if (from.includes("/")) return;
  const colors = folderColors.get();
  const color = colors[from.toLowerCase()];
  if (!color) return;
  const { [from.toLowerCase()]: _old, ...rest } = colors;
  folderColors.set({ ...rest, [to.toLowerCase()]: color });
}

/*
 * Menu thao tác với một bài (nút "…" ở khung xem trước, chuột phải trong danh sách).
 * Đổi tên và xóa làm ngay trong khung xem trước (xác nhận tại chỗ), nên chỉ gửi yêu cầu sang đó.
 */
import type { LibraryInfo, PaperRecord } from "../../../shared/types.ts";
import { createStore } from "../store.ts";
import type { MenuEntry } from "../ui.tsx";
import { openGraph, openPaper, selectPaper } from "../workspace.ts";
import { movePaper, revealPaper } from "./actions.ts";

/** Yêu cầu khung xem trước mở ô đổi tên hay hỏi xác nhận xóa. */
export const previewRequest = createStore<{ id: string; action: "rename" | "trash" } | null>(null);

export function requestPreview(id: string, action: "rename" | "trash"): void {
  selectPaper(id);
  previewRequest.set({ id, action });
}

export function moveEntries(paper: PaperRecord, info: LibraryInfo): MenuEntry[] {
  const current = paper.folder.toLowerCase();
  const entries: MenuEntry[] = [];
  if (current !== "") entries.push({ label: "Chưa xếp thư mục", icon: "inbox", onSelect: () => void movePaper(paper.id, "") });
  for (const folder of info.folders) {
    if (folder.toLowerCase() === current) continue;
    entries.push({ label: folder.replaceAll("/", " › "), icon: "folder", onSelect: () => void movePaper(paper.id, folder) });
  }
  if (!entries.length) entries.push({ label: "Chưa có thư mục nào khác", disabled: true });
  return entries;
}

export function paperMenuEntries(paper: PaperRecord, info: LibraryInfo): MenuEntry[] {
  return [
    { label: "Đọc trong tab mới", icon: "book-open", hint: "Enter", onSelect: () => openPaper(paper.id, { title: paper.title }) },
    { label: "Xem trong Đồ thị", icon: "waypoints", onSelect: () => openGraph({ kind: "paper", id: paper.id }, "details") },
    { kind: "separator" },
    { label: "Đổi tên", icon: "pencil", hint: "F2", onSelect: () => requestPreview(paper.id, "rename") },
    { label: "Chuyển tới thư mục", icon: "folder-input", submenu: { title: "Chuyển tới thư mục", entries: moveEntries(paper, info) } },
    { label: "Mở thư mục chứa file", icon: "folder-open", onSelect: () => void revealPaper(paper.id) },
    { kind: "separator" },
    { label: "Đưa vào Thùng rác…", icon: "trash", danger: true, hint: "Delete", onSelect: () => requestPreview(paper.id, "trash") },
  ];
}

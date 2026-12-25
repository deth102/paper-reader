/*
 * Thao tác với thư viện (dùng chung cho tab Thư viện, cây thư mục, khung xem trước, thanh tab):
 * thêm, chuyển, xóa bài; tạo, đổi tên, xóa thư mục. Kèm thông báo kết quả.
 */
import { t } from "../../../shared/i18n.ts";
import type { PaperRecord } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { showToast } from "../store.ts";
import { closeTab, folderGone, folderRenamed, selectPaper, setExpanded, setFolder, setTabTitle, workspace } from "../workspace.ts";
import { folderName, moveFolderColor, refreshLibrary, setLibrary } from "./libraryStore.ts";

/** Kiểu dữ liệu khi kéo một bài trong app (để thả vào thư mục khác). */
export const PAPER_DRAG_TYPE = "application/x-paper-reader-paper";

function errorToast(error: unknown): void {
  showToast((error as Error).message || t("Có lỗi xảy ra."), { kind: "error", timeout: 7000 });
}

function folderLabel(folder: string): string {
  return folder ? `“${folderName(folder)}”` : t("thư viện");
}

/** Hộp thoại chọn file của Windows: chép các PDF đã chọn vào thư mục. */
export async function addPapersWithPicker(folder: string): Promise<PaperRecord[]> {
  try {
    const result = await api.addPapers(folder);
    if (result.cancelled) return [];
    await refreshLibrary();
    reportAdded(result.added.length, result.existing.length, result.skipped, folder);
    const first = result.added[0] ?? result.existing[0];
    if (first) selectPaper(first.id);
    return result.added;
  } catch (error) {
    errorToast(error);
    return [];
  }
}

function reportAdded(added: number, existing: number, skipped: readonly string[], folder: string): void {
  const parts: string[] = [];
  if (added) parts.push(t("Đã chép {n} bài vào {folder}.", { n: added, folder: folderLabel(folder) }));
  if (existing) parts.push(t("{n} file đã nằm sẵn trong thư viện.", { n: existing }));
  if (skipped.length) {
    const names = skipped.slice(0, 3).join(", ") + (skipped.length > 3 ? "…" : "");
    parts.push(t("Bỏ qua {n} file không phải PDF: {names}.", { n: skipped.length, names }));
  }
  if (parts.length) showToast(parts.join(" "), { kind: skipped.length && !added ? "error" : "info", timeout: skipped.length ? 7000 : 3500 });
}

/** Kéo thả file từ máy vào app: tải lên và chép vào thư mục. */
export async function uploadFiles(files: readonly File[], folder: string): Promise<void> {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  const skipped = files.filter((f) => !pdfs.includes(f)).map((f) => f.name);
  if (!pdfs.length) {
    reportAdded(0, 0, skipped, folder);
    return;
  }
  let added = 0;
  let last: PaperRecord | null = null;
  showToast(pdfs.length > 1 ? t("Đang chép {n} file…", { n: pdfs.length }) : t("Đang chép “{name}”…", { name: pdfs[0]!.name }), { timeout: 2000 });
  for (const file of pdfs) {
    try {
      last = await api.uploadPaper(file, folder);
      added++;
    } catch (error) {
      errorToast(new Error(`${file.name}: ${(error as Error).message}`));
    }
  }
  await refreshLibrary();
  reportAdded(added, 0, skipped, folder);
  if (last) selectPaper(last.id);
}

export async function movePaper(id: string, folder: string): Promise<boolean> {
  try {
    const paper = await api.movePaper(id, folder);
    await refreshLibrary();
    showToast(t("Đã chuyển “{title}” tới {folder}.", { title: shorten(paper.title), folder: folderLabel(folder) }));
    return true;
  } catch (error) {
    errorToast(error);
    return false;
  }
}

export async function trashPaper(paper: PaperRecord): Promise<boolean> {
  try {
    await api.trashPaper(paper.id);
    closeTab(paper.id);
    if (workspace.get().selected === paper.id) selectPaper(null);
    await refreshLibrary();
    showToast(t("Đã đưa “{title}” vào Thùng rác.", { title: shorten(paper.title) }), { timeout: 5000 });
    return true;
  } catch (error) {
    errorToast(error);
    return false;
  }
}

export async function renamePaper(id: string, title: string): Promise<boolean> {
  const clean = title.trim();
  if (!clean) return false;
  try {
    const paper = await api.renamePaper(id, clean);
    setTabTitle(id, paper.title);
    await refreshLibrary();
    return true;
  } catch (error) {
    errorToast(error);
    return false;
  }
}

export async function revealPaper(id: string): Promise<void> {
  try {
    await api.revealPaper(id);
  } catch (error) {
    errorToast(error);
  }
}

export async function revealFolder(folder: string): Promise<void> {
  try {
    await api.revealFolder(folder);
  } catch (error) {
    errorToast(error);
  }
}

/** Tạo thư mục; trả về đường dẫn mới, hoặc ném lỗi (để hiện ngay dưới ô nhập). */
export async function createFolder(parent: string, name: string): Promise<string> {
  const { path } = await api.createFolder(parent, name.trim());
  await refreshLibrary();
  // Thư mục cha vẫn mở khi bạn chọn chỗ khác, để thư mục con vừa tạo không bị giấu đi.
  if (parent) setExpanded(parent, true);
  setFolder({ kind: "folder", path });
  return path;
}

export async function renameFolder(path: string, name: string): Promise<string> {
  const result = await api.renameFolder(path, name.trim());
  moveFolderColor(path, result.path);
  folderRenamed(path, result.path);
  await refreshLibrary();
  return result.path;
}

export async function deleteFolder(path: string): Promise<boolean> {
  try {
    await api.deleteFolder(path);
    folderGone(path);
    await refreshLibrary();
    showToast(t("Đã xóa thư mục “{name}”.", { name: folderName(path) }));
    return true;
  } catch (error) {
    errorToast(error);
    return false;
  }
}

export async function cleanupMissing(): Promise<void> {
  try {
    const { removed } = await api.cleanupLibrary();
    await refreshLibrary();
    showToast(removed ? t("Đã dọn dữ liệu của {n} bài đã xóa.", { n: removed }) : t("Không có gì để dọn."));
  } catch (error) {
    errorToast(error);
  }
}

/** Tạo thư viện ở thư mục mặc định hoặc thư mục bạn chọn. */
export async function setupLibrary(dir?: string): Promise<boolean> {
  try {
    setLibrary(await api.setupLibrary(dir));
    return true;
  } catch (error) {
    errorToast(error);
    return false;
  }
}

function shorten(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

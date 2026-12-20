/*
 * Tiện ích cho test: thư viện trong thư mục tạm, Thùng rác giả (không bao giờ đụng tới thư mục thật của máy).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Library } from "../server/library.ts";
import { moveUnique } from "../server/libraryFs.ts";
import type { SettingsStore } from "../server/settings.ts";

export interface TempLibrary {
  library: Library;
  root: string;
  trashDir: string;
}

/** Thư viện ở <dataDir>/library; xóa bài thì file chuyển vào <dataDir>/trash. Mặc định không theo dõi thư mục. */
export async function tempLibrary(dataDir: string, settings: SettingsStore, options: { watch?: boolean; rescanMs?: number } = {}): Promise<TempLibrary> {
  const root = join(dataDir, "library");
  const trashDir = join(dataDir, "trash");
  await mkdir(root, { recursive: true });
  const library = new Library({
    dataDir,
    settings,
    defaultRoot: async () => root,
    trash: async (path) => {
      await mkdir(trashDir, { recursive: true });
      await moveUnique(path, trashDir);
    },
    watch: options.watch ?? false,
    rescanMs: options.rescanMs,
  });
  await library.ready;
  return { library, root, trashDir };
}

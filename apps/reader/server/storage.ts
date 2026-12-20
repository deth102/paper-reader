import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Thư mục dữ liệu của phần mềm (lịch sử chat, chú thích, PDF tải lên). */
export function defaultDataDir(): string {
  if (process.env.PAPER_READER_DATA_DIR) return process.env.PAPER_READER_DATA_DIR;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "PaperReader");
  }
  return join(homedir(), ".paper-reader");
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    // File hỏng: giữ lại bản sao để không mất dữ liệu, rồi dùng giá trị mặc định.
    if (error instanceof SyntaxError) {
      await rename(path, `${path}.broken-${Date.now()}`).catch(() => {});
      return fallback;
    }
    throw error;
  }
}

const writeQueues = new Map<string, Promise<void>>();

/**
 * Ghi JSON an toàn: ghi ra file tạm rồi đổi tên, và xếp hàng các lần ghi
 * cùng một file để không ghi đè lẫn nhau.
 */
export function writeJson(path: string, data: unknown): Promise<void> {
  const previous = writeQueues.get(path) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 1), "utf8");
      await renameWithRetry(tmp, path);
    });
  writeQueues.set(path, next);
  void next.finally(() => {
    if (writeQueues.get(path) === next) writeQueues.delete(path);
  });
  return next;
}

/** Trên Windows, đổi tên có thể lỗi tạm thời nếu phần mềm diệt virus đang quét file. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        await rm(from, { force: true }).catch(() => {});
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

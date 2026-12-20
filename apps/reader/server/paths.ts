/*
 * Các thư mục mặc định trên máy người dùng.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

/** Thư mục Documents của người dùng (Windows có thể đổi chỗ, ví dụ sang OneDrive). */
export async function documentsDir(): Promise<string> {
  const fallback = join(homedir(), "Documents");
  if (process.platform !== "win32") return fallback;
  const raw = await new Promise<string>((done) => {
    execFile(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", "Personal"],
      { windowsHide: true, timeout: 5000 },
      (error, stdout) => done(error ? "" : String(stdout)),
    );
  });
  const match = /Personal\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(raw);
  if (!match) return fallback;
  const expanded = match[1]!.trim().replace(/%([^%]+)%/g, (_, name: string) => process.env[name] ?? `%${name}%`);
  return expanded.includes("%") ? fallback : expanded;
}

export const LIBRARY_FOLDER_NAME = "Paper Reader Library";

/** Thư mục thư viện mặc định: Documents\Paper Reader Library. */
export async function defaultLibraryDir(): Promise<string> {
  return join(await documentsDir(), LIBRARY_FOLDER_NAME);
}

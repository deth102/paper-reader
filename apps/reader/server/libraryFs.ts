/*
 * Thao tác với thư mục thư viện trên đĩa: quét PDF, kiểm tra tên thư mục, chép/chuyển file
 * không bao giờ ghi đè, đưa file vào Thùng rác.
 * Đường dẫn tương đối dùng dấu "/" (ví dụ "Digital Twin/Sản xuất"; "" là thư mục gốc).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { FORBIDDEN_CHARS, folderNameProblem, isReservedName, MAX_FOLDER_NAME, normalizeFolderName } from "../shared/folderName.ts";
import { t } from "../shared/i18n.ts";
import { RequestError } from "./errors.ts";

export { isReservedName, MAX_FOLDER_NAME };

/** Số cấp thư mục con tối đa được quét. */
export const MAX_FOLDER_DEPTH = 6;
/** Dấu vân tay của bài: sha256 phần đầu file (ghi chú thích chỉ nối thêm vào cuối file nên phần đầu không đổi). */
export const FINGERPRINT_BYTES = 64 * 1024;
const IGNORED_NAMES = new Set(["$recycle.bin", "system volume information", "desktop.ini", "thumbs.db", "node_modules"]);

/** Kiểm tra tên thư mục người dùng nhập (quy tắc chung trong shared/folderName.ts). Trả về tên đã chuẩn hóa hoặc ném lỗi (tiếng Việt). */
export function validateFolderName(raw: unknown): string {
  const problem = folderNameProblem(raw);
  if (problem) throw new RequestError(problem);
  return normalizeFolderName(raw as string);
}

/** Tên file an toàn cho PDF kéo thả vào (bỏ đường dẫn, ký tự cấm; luôn có đuôi .pdf). */
export function sanitizePdfFileName(raw: string): string {
  // Phần sau dấu "/" hay "\" cuối cùng (không dùng path.basename: trên Windows "a:b.pdf" bị hiểu là ổ đĩa "a:").
  let name = (String(raw ?? "").split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  if (!/\.pdf$/i.test(name)) name = `${name || "paper"}.pdf`;
  let stem = name.slice(0, -4).trim();
  if (!stem || stem.startsWith(".") || isReservedName(stem)) stem = `paper${stem ? `-${stem.replace(/^\.+/, "")}` : ""}`;
  if (stem.length > 150) stem = stem.slice(0, 150).trim();
  return `${stem}.pdf`;
}

/** Mục không đưa vào thư viện: ẩn, của hệ thống, file tạm. */
export function isIgnoredEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return name.startsWith(".") || name.startsWith("~$") || IGNORED_NAMES.has(lower);
}

/** Khóa so sánh đường dẫn (Windows không phân biệt hoa thường). */
export function pathKey(path: string): string {
  const full = resolve(path).normalize("NFC");
  return process.platform === "win32" || process.platform === "darwin" ? full.toLowerCase() : full;
}

/** `path` nằm trong (hoặc chính là) `root`, chỉ xét theo chữ. */
export function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Đường dẫn tương đối (dấu "/") của `abs` so với `root`. */
export function toRel(root: string, abs: string): string {
  return relative(resolve(root), resolve(abs)).split(/[\\/]+/).filter(Boolean).join("/");
}

/** Các phần của một đường dẫn tương đối do giao diện gửi lên; ném lỗi nếu không hợp lệ. */
export function parseRel(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === "") return [];
  if (typeof raw !== "string" || raw.length > 2000) throw new RequestError(t("Đường dẫn thư mục không hợp lệ."));
  const parts = raw.normalize("NFC").split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === ".." || FORBIDDEN_CHARS.test(part)) throw new RequestError(t("Đường dẫn thư mục không hợp lệ."));
  }
  if (parts.length > MAX_FOLDER_DEPTH) throw new RequestError(t("Thư mục lồng nhau quá sâu."));
  return parts;
}

/** Đường dẫn tuyệt đối của một thư mục con; luôn nằm trong thư mục gốc (kể cả khi đi qua junction/symlink). */
export async function resolveInside(root: string, raw: unknown, mustExist = true): Promise<{ abs: string; rel: string }> {
  const parts = parseRel(raw);
  const abs = join(resolve(root), ...parts);
  if (!isInside(root, abs)) throw new RequestError(t("Đường dẫn nằm ngoài thư viện."), 403);
  if (mustExist) {
    let real: string;
    let realRoot: string;
    try {
      [real, realRoot] = await Promise.all([realpath(abs), realpath(root)]);
    } catch {
      throw new RequestError(t("Không tìm thấy thư mục (có thể đã bị đổi tên hoặc xóa)."), 404);
    }
    if (!isInside(realRoot, real)) throw new RequestError(t("Đường dẫn nằm ngoài thư viện."), 403);
    if (!(await stat(abs)).isDirectory()) throw new RequestError(t("Đây không phải thư mục."), 400);
  }
  return { abs, rel: parts.join("/") };
}

export interface ScannedPdf {
  abs: string;
  /** Thư mục chứa file, tương đối so với thư mục gốc ("" = gốc). */
  folder: string;
  name: string;
  size: number;
  mtimeMs: number;
}

export interface ScanResult {
  folders: string[];
  files: ScannedPdf[];
}

/** Quét thư mục thư viện: các thư mục con (tối đa MAX_FOLDER_DEPTH cấp) và file .pdf. Không đi theo symlink/junction. */
export async function scanLibrary(root: string, maxDepth = MAX_FOLDER_DEPTH): Promise<ScanResult> {
  const folders: string[] = [];
  const files: ScannedPdf[] = [];
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs: [string, string][] = [];
    const pdfs: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || isIgnoredEntry(entry.name)) continue;
      if (entry.isDirectory()) subdirs.push([entry.name, rel ? `${rel}/${entry.name}` : entry.name]);
      else if (entry.isFile() && extname(entry.name).toLowerCase() === ".pdf") pdfs.push(entry.name);
    }
    const stats = await Promise.all(pdfs.map((name) => stat(join(dir, name)).catch(() => null)));
    pdfs.forEach((name, i) => {
      const info = stats[i];
      if (info?.isFile()) files.push({ abs: join(dir, name), folder: rel, name: name.normalize("NFC"), size: info.size, mtimeMs: info.mtimeMs });
    });
    if (depth >= maxDepth) return;
    for (const [name, childRel] of subdirs) {
      const abs = join(dir, name);
      // Junction trên Windows: lstat báo là symlink.
      const info = await lstat(abs).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isDirectory()) continue;
      folders.push(childRel.normalize("NFC"));
      await walk(abs, childRel.normalize("NFC"), depth + 1);
    }
  };
  await walk(resolve(root), "", 0);
  folders.sort((a, b) => a.localeCompare(b, "vi"));
  return { folders, files };
}

/** Đọc tối đa `length` byte đầu file. */
export async function readHead(path: string, length = FINGERPRINT_BYTES): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** File PDF có dòng "%PDF-" trong 1024 byte đầu (theo chuẩn PDF). */
export function looksLikePdf(head: Uint8Array): boolean {
  return Buffer.from(head.subarray(0, 1024)).includes("%PDF-", 0, "latin1");
}

export function fingerprint(head: Uint8Array, length = Math.min(head.length, FINGERPRINT_BYTES)): string {
  return createHash("sha256").update(head.subarray(0, length)).digest("hex");
}

/** "bài.pdf", "bài (2).pdf", "bài (3).pdf"... */
export function* uniqueNames(name: string, limit = 999): Generator<string> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  yield name;
  for (let n = 2; n <= limit; n++) yield `${stem} (${n})${ext}`;
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Chép file vào thư mục, không bao giờ ghi đè file đã có (trùng tên thì thêm " (2)"). */
export async function copyUnique(src: string, destDir: string, name = basename(src)): Promise<string> {
  for (const candidate of uniqueNames(name)) {
    const dest = join(destDir, candidate);
    try {
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      return dest;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
  }
  throw new RequestError(t("Thư mục đã có quá nhiều file trùng tên."));
}

/** Ghi file mới vào thư mục, không bao giờ ghi đè. */
export async function writeUnique(destDir: string, name: string, bytes: Uint8Array): Promise<string> {
  for (const candidate of uniqueNames(name)) {
    const dest = join(destDir, candidate);
    try {
      await writeFile(dest, bytes, { flag: "wx" });
      return dest;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
  }
  throw new RequestError(t("Thư mục đã có quá nhiều file trùng tên."));
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

/**
 * Chuyển file (hoặc thư mục) sang thư mục khác, không ghi đè (trùng tên thì thêm " (2)").
 * Khác ổ đĩa thì chép rồi xóa bản cũ.
 */
export async function moveUnique(src: string, destDir: string, name = basename(src)): Promise<string> {
  for (const candidate of uniqueNames(name)) {
    const dest = join(destDir, candidate);
    if (pathKey(dest) === pathKey(src)) return src;
    if (await exists(dest)) continue;
    try {
      await rename(src, dest);
      return dest;
    } catch (error) {
      const code = errnoCode(error);
      if (code === "EEXIST" || code === "ENOTEMPTY") continue;
      if (code !== "EXDEV") throw error;
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      await unlink(src);
      return dest;
    }
  }
  throw new RequestError(t("Thư mục đích đã có quá nhiều file trùng tên."));
}

// ---------- Thùng rác ----------

const RECYCLE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$target = $env:PAPER_READER_TRASH_TARGET
if (-not $target -or -not (Test-Path -LiteralPath $target)) { [Console]::Out.Write('missing'); exit 0 }
$full = (Resolve-Path -LiteralPath $target).ProviderPath
if ($full.StartsWith('\\\\')) { [Console]::Out.Write('nobin'); exit 0 }
$drive = New-Object System.IO.DriveInfo ([System.IO.Path]::GetPathRoot($full))
if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { [Console]::Out.Write('nobin'); exit 0 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PaperReaderRecycleBin {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct SHFILEOPSTRUCT {
    public IntPtr hwnd;
    public uint wFunc;
    [MarshalAs(UnmanagedType.LPWStr)] public string pFrom;
    [MarshalAs(UnmanagedType.LPWStr)] public string pTo;
    public ushort fFlags;
    [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted;
    public IntPtr hNameMappings;
    [MarshalAs(UnmanagedType.LPWStr)] public string lpszProgressTitle;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  private static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
  public static int Recycle(string path) {
    SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();
    op.wFunc = 3;
    op.pFrom = path + "\\0\\0";
    op.fFlags = (ushort)(0x0040 | 0x0010 | 0x0004 | 0x0400);
    int result = SHFileOperation(ref op);
    if (result == 0 && op.fAnyOperationsAborted) return 1223;
    return result;
  }
}
'@
[Console]::Out.Write([PaperReaderRecycleBin]::Recycle($full))
`;

/**
 * Đưa file hoặc thư mục vào Thùng rác.
 * - PAPER_READER_TRASH_DIR (kiểm thử tự động): chuyển vào thư mục đó thay cho Thùng rác thật.
 * - Windows: SHFileOperation với FOF_ALLOWUNDO, không hiện hộp thoại; chỉ trên ổ đĩa cố định
 *   (ổ USB, ổ mạng không có Thùng rác: từ chối thay vì xóa hẳn).
 */
export async function trashDefault(path: string): Promise<void> {
  const testDir = process.env.PAPER_READER_TRASH_DIR;
  if (testDir) {
    await mkdir(testDir, { recursive: true });
    await moveUnique(path, testDir);
    return;
  }
  if (process.platform !== "win32") throw new RequestError(t("Máy này chưa hỗ trợ chuyển file vào Thùng rác."), 501);
  const encoded = Buffer.from(RECYCLE_SCRIPT, "utf16le").toString("base64");
  const output = await new Promise<string>((done, fail) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, encoding: "utf8", timeout: 60_000, env: { ...process.env, PAPER_READER_TRASH_TARGET: path } },
      (error, stdout) => (error ? fail(new RequestError(t("Không chuyển được vào Thùng rác."), 500)) : done(String(stdout).trim())),
    );
  });
  if (output === "0" || output === "missing") return;
  if (output === "nobin") throw new RequestError(t("Ổ đĩa này không có Thùng rác nên Paper Reader không xóa. Bạn có thể tự xóa file trong File Explorer."), 409);
  const code = Number(output);
  if (code === 32 || code === 0x20) throw new RequestError(t("File đang được mở trong ứng dụng khác. Hãy đóng file rồi thử lại."), 409);
  if (code === 5) throw new RequestError(t("Windows không cho phép xóa file này (không đủ quyền)."), 403);
  if (code === 1223) throw new RequestError(t("Việc chuyển vào Thùng rác đã bị hủy."), 409);
  throw new RequestError(t("Không chuyển được vào Thùng rác (mã lỗi {code}).", { code: output || "?" }), 500);
}

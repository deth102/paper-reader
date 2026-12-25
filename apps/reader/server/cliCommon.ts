/*
 * Phần dùng chung khi gọi các chương trình AI cài trên máy (Claude Code, Codex):
 * tìm chương trình (PATH, extension của VS Code), chạy lệnh ngắn, dừng cả cây tiến trình.
 */
import { execFile } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, extname, join } from "node:path";

export interface CliCommand {
  /** Chương trình chạy (claude.exe, codex.exe, hoặc node khi chạy file .js giả lập trong test). */
  command: string;
  /** Tham số đặt trước các tham số của chương trình (ví dụ đường dẫn file .js). */
  prefixArgs: string[];
  /** Cần chạy qua shell (file .cmd/.bat trên Windows). */
  shell: boolean;
  /** Đường dẫn tìm được, để hiển thị. */
  path: string;
  source: string;
  /** Biến môi trường thêm cho tiến trình con. */
  env?: Record<string, string>;
}

export const IS_WIN = process.platform === "win32";

/** Mã phiên dạng UUID (Claude Code và Codex đều dùng). */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function toCommand(path: string, source: string): CliCommand {
  const ext = extname(path).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts") {
    // Trong bản desktop, process.execPath là chính Paper Reader.exe: phải bảo Electron chạy như Node.
    const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : undefined;
    return { command: process.execPath, prefixArgs: [path], shell: false, path, source, ...(env ? { env } : {}) };
  }
  return { command: path, prefixArgs: [], shell: IS_WIN && (ext === ".cmd" || ext === ".bat"), path, source };
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Bọc tham số khi phải chạy qua cmd.exe (file .cmd). Tham số của ta không chứa dấu ". */
export function shellQuote(arg: string): string {
  return arg === "" || /[\s&|<>^()]/.test(arg) ? `"${arg}"` : arg;
}

/** Thư mục extension của VS Code và các bản fork (Insiders, Cursor, Windsurf, VSCodium). */
export function editorExtensionRoots(home = homedir()): string[] {
  return [".vscode", ".vscode-insiders", ".cursor", ".windsurf", ".vscode-oss"].map((d) => join(home, d, "extensions"));
}

/** Tìm chương trình theo tên trong các thư mục của PATH. */
export async function findOnPath(names: readonly string[], path = process.env.PATH ?? ""): Promise<string | null> {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (await exists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Tìm chương trình đi kèm một extension của VS Code (và các bản fork): `pattern` khớp tên thư mục
 * extension, nhóm 1 là phiên bản; `candidates` trả về các đường dẫn có thể có của chương trình trong
 * thư mục extension đó. Có nhiều phiên bản thì lấy bản mới nhất còn chương trình.
 */
export async function findInEditorExtensions(
  pattern: RegExp,
  candidates: (extensionDir: string) => string[] | Promise<string[]>,
  home = homedir(),
): Promise<string | null> {
  let best: { version: string; path: string } | null = null;
  for (const root of editorExtensionRoots(home)) {
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = pattern.exec(entry);
      if (!match?.[1]) continue;
      if (best && compareVersions(match[1], best.version) <= 0) continue;
      for (const candidate of await candidates(join(root, entry))) {
        if (await exists(candidate)) {
          best = { version: match[1], path: candidate };
          break;
        }
      }
    }
  }
  return best?.path ?? null;
}

/** Dừng tiến trình; `tree` (Windows): dừng cả các tiến trình con (qua taskkill). */
export function killTree(pid: number | undefined, tree: boolean): void {
  if (!pid) return;
  if (IS_WIN && tree) {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(pid);
  } catch {
    // Tiến trình đã kết thúc.
  }
}

export interface CaptureResult {
  /** Mã thoát (null khi bị dừng hoặc không chạy được). */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Không chạy được chương trình (ví dụ không có file). */
  error?: string;
}

/** Chạy một lệnh ngắn (phiên bản, trạng thái đăng nhập...) và lấy kết quả; không bao giờ báo lỗi ra ngoài. */
export function runCapture(cmd: CliCommand, args: string[], options: { timeoutMs: number; env: NodeJS.ProcessEnv }): Promise<CaptureResult> {
  return new Promise((resolve) => {
    const allArgs = [...cmd.prefixArgs, ...args];
    try {
      execFile(
        cmd.shell ? shellQuote(cmd.command) : cmd.command,
        cmd.shell ? allArgs.map(shellQuote) : allArgs,
        { env: { ...options.env, ...cmd.env }, timeout: options.timeoutMs, windowsHide: true, shell: cmd.shell, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
          const code = err ? (typeof err.code === "number" ? err.code : null) : 0;
          resolve({
            code,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            ...(err && typeof err.code === "string" ? { error: err.message } : {}),
          });
        },
      );
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: "", error: (error as Error).message });
    }
  });
}

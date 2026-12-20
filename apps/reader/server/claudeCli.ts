/*
 * Gọi Claude Code CLI (`claude -p`) đã cài trên máy, để dùng hạn mức của gói
 * Claude (Pro/Max) thay vì API key. Mỗi lượt hỏi đáp là một tiến trình:
 * lượt đầu mở phiên mới (--session-id), các lượt sau nối tiếp (--resume).
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { access, readdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, extname, join, resolve } from "node:path";
import type { AnswerBlock, RateLimitInfo, TurnUsage } from "../shared/types.ts";

/**
 * Thư mục Claude Code lưu bản ghi các phiên chạy trong `cwd`:
 * <CLAUDE_CONFIG_DIR hoặc ~/.claude>/projects/<đường dẫn cwd, ký tự không phải chữ/số đổi thành "-">.
 */
export async function claudeSessionDir(cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const configDir = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const real = await realpath(cwd).catch(() => resolve(cwd));
  return join(configDir, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"));
}

/**
 * Xóa bản ghi một phiên do phần mềm tự tạo (bản ghi chứa cả nội dung PDF nên có thể khá nặng).
 * Chỉ xóa đúng file của phiên đó; không báo lỗi nếu không có.
 */
export async function deleteClaudeSession(cwd: string, sessionId: string | undefined): Promise<void> {
  if (!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return;
  const dir = await claudeSessionDir(cwd);
  await rm(join(dir, `${sessionId}.jsonl`), { force: true }).catch(() => {});
  await rm(join(dir, sessionId), { recursive: true, force: true }).catch(() => {});
}

export interface ClaudeCommand {
  /** Chương trình chạy (claude.exe, hoặc node khi chạy file .js giả lập trong test). */
  command: string;
  /** Tham số đặt trước các tham số của claude (ví dụ đường dẫn file .js). */
  prefixArgs: string[];
  /** Cần chạy qua shell (file .cmd/.bat trên Windows). */
  shell: boolean;
  /** Đường dẫn tìm được, để hiển thị. */
  path: string;
  source: string;
  /** Biến môi trường thêm cho tiến trình con. */
  env?: Record<string, string>;
}

const IS_WIN = process.platform === "win32";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function toCommand(path: string, source: string): ClaudeCommand {
  const ext = extname(path).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts") {
    // Trong bản desktop, process.execPath là chính Paper Reader.exe: phải bảo Electron chạy như Node.
    const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : undefined;
    return { command: process.execPath, prefixArgs: [path], shell: false, path, source, ...(env ? { env } : {}) };
  }
  return { command: path, prefixArgs: [], shell: IS_WIN && (ext === ".cmd" || ext === ".bat"), path, source };
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Bản claude đi kèm extension Claude Code của VS Code (và các bản fork như Cursor). */
async function findInEditorExtensions(): Promise<string | null> {
  const home = homedir();
  const binName = IS_WIN ? "claude.exe" : "claude";
  const roots = [".vscode", ".vscode-insiders", ".cursor", ".windsurf", ".vscode-oss"].map((d) =>
    join(home, d, "extensions"),
  );
  let best: { version: string; path: string } | null = null;
  for (const root of roots) {
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = /^anthropic\.claude-code-(\d+\.\d+\.\d+)/.exec(entry);
      if (!match) continue;
      const candidate = join(root, entry, "resources", "native-binary", binName);
      if (!(await exists(candidate))) continue;
      if (!best || compareVersions(match[1]!, best.version) > 0) {
        best = { version: match[1]!, path: candidate };
      }
    }
  }
  return best?.path ?? null;
}

/**
 * Tìm chương trình claude theo thứ tự: biến môi trường PAPER_READER_CLAUDE,
 * cài đặt của người dùng, PATH, thư mục cài đặt mặc định, extension VS Code.
 */
export async function findClaude(configuredPath = ""): Promise<ClaudeCommand | null> {
  const fromEnv = process.env.PAPER_READER_CLAUDE;
  if (fromEnv) return toCommand(fromEnv, "biến môi trường PAPER_READER_CLAUDE");
  if (configuredPath) {
    return (await exists(configuredPath)) ? toCommand(configuredPath, "cài đặt") : null;
  }
  const names = IS_WIN ? ["claude.exe", "claude.cmd"] : ["claude"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (await exists(candidate)) return toCommand(candidate, "PATH");
    }
  }
  const home = homedir();
  const defaults = IS_WIN
    ? [join(home, ".local", "bin", "claude.exe")]
    : [join(home, ".local", "bin", "claude"), join(home, ".claude", "local", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
  for (const candidate of defaults) {
    if (await exists(candidate)) return toCommand(candidate, "thư mục cài đặt mặc định");
  }
  const fromEditor = await findInEditorExtensions();
  if (fromEditor) return toCommand(fromEditor, "extension Claude Code trong VS Code");
  return null;
}

/**
 * Môi trường cho tiến trình con: bỏ các biến của phiên Claude Code đang chạy
 * (nếu phần mềm được mở từ trong Claude Code) và bỏ API key, để lệnh gọi luôn
 * dùng đăng nhập bằng gói Claude chứ không bị tính tiền theo API.
 */
export function buildChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_AGENT_SDK)/.test(key)) continue;
    if (key === "ANTHROPIC_API_KEY" || key === "ANTHROPIC_AUTH_TOKEN") continue;
    env[key] = value;
  }
  return env;
}

/** Bọc tham số khi phải chạy qua cmd.exe (file .cmd). Tham số của ta không chứa dấu ". */
function shellQuote(arg: string): string {
  return arg === "" || /[\s&|<>^()]/.test(arg) ? `"${arg}"` : arg;
}

function runSimple(cmd: ClaudeCommand, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const allArgs = [...cmd.prefixArgs, ...args];
    execFile(
      cmd.shell ? shellQuote(cmd.command) : cmd.command,
      cmd.shell ? allArgs.map(shellQuote) : allArgs,
      { env: { ...buildChildEnv(), ...cmd.env }, timeout: timeoutMs, windowsHide: true, shell: cmd.shell, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr: String(stderr) }));
        else resolve(String(stdout));
      },
    );
  });
}

export async function getClaudeVersion(cmd: ClaudeCommand): Promise<string | undefined> {
  try {
    return (await runSimple(cmd, ["--version"], 20_000)).trim().split(/\r?\n/)[0];
  } catch {
    return undefined;
  }
}

export interface AuthStatus {
  loggedIn: boolean;
  authMethod?: string;
  subscriptionType?: string;
}

/** `claude auth status --json`; chỉ giữ các trường cần hiển thị (bỏ email, tổ chức). */
export async function getAuthStatus(cmd: ClaudeCommand): Promise<AuthStatus | undefined> {
  try {
    const raw = JSON.parse(await runSimple(cmd, ["auth", "status", "--json"], 20_000)) as Record<string, unknown>;
    return {
      loggedIn: raw.loggedIn === true,
      authMethod: typeof raw.authMethod === "string" ? raw.authMethod : undefined,
      subscriptionType: typeof raw.subscriptionType === "string" ? raw.subscriptionType : undefined,
    };
  } catch {
    return undefined;
  }
}

// ---------------- Đọc luồng stream-json ----------------

export type CliEvent =
  | { type: "init"; sessionId: string; model?: string; apiKeySource?: string }
  | { type: "thinking" }
  | { type: "writing" }
  | { type: "blocks"; blocks: AnswerBlock[] }
  | { type: "rate-limit"; rateLimit: RateLimitInfo };

export interface CliResult {
  subtype?: string;
  isError: boolean;
  resultText?: string;
  stopReason?: string;
  usage?: TurnUsage;
  sessionId?: string;
  /** Kết quả có cấu trúc khi gọi kèm `--json-schema`. */
  structuredOutput?: unknown;
}

interface StreamBlock {
  kind: "text" | "thinking" | "other";
  text: string;
  citations: unknown[];
}

function toUsage(raw: unknown): TurnUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: num(u.cache_read_input_tokens),
    cacheWriteTokens: num(u.cache_creation_input_tokens),
  };
}

function toRateLimit(raw: unknown): RateLimitInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const info = raw as Record<string, any>;
  const windows = (info.unifiedWindows ?? {}) as Record<string, any>;
  const pick = (w: any) =>
    w && typeof w.utilization === "number"
      ? { utilization: w.utilization, resetsAt: typeof w.resetsAt === "number" ? w.resetsAt : undefined }
      : undefined;
  return {
    status: typeof info.status === "string" ? info.status : undefined,
    fiveHour: pick(windows.five_hour),
    sevenDay: pick(windows.seven_day),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Gom các dòng JSON của `claude -p --output-format stream-json` thành câu trả lời.
 * Dùng stream_event (từng mẩu chữ, từng trích dẫn) để hiển thị dần; khi có các
 * message "assistant" hoàn chỉnh thì dùng chúng làm kết quả cuối.
 */
export class TurnAccumulator {
  #stream: (StreamBlock | undefined)[] = [];
  #final = new Map<string, AnswerBlock[]>();
  #lastMessageId: string | undefined;
  #sawThinking = false;
  #sawWriting = false;
  result: CliResult | undefined;
  sessionId: string | undefined;
  model: string | undefined;

  handle(line: unknown): CliEvent[] {
    if (!line || typeof line !== "object") return [];
    const msg = line as Record<string, any>;
    const events: CliEvent[] = [];
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          this.sessionId = msg.session_id;
          this.model = msg.model;
          events.push({ type: "init", sessionId: msg.session_id, model: msg.model, apiKeySource: msg.apiKeySource });
        }
        break;
      case "stream_event":
        events.push(...this.#handleStreamEvent(msg.event));
        break;
      case "assistant": {
        const id: string = msg.message?.id ?? "unknown";
        this.#lastMessageId = id;
        const list = this.#final.get(id) ?? [];
        for (const block of msg.message?.content ?? []) {
          if (block?.type === "text" && typeof block.text === "string") {
            list.push(toAnswerBlock(block.text, block.citations));
          }
        }
        this.#final.set(id, list);
        break;
      }
      case "rate_limit_event": {
        const rateLimit = toRateLimit(msg.rate_limit_info);
        if (rateLimit) events.push({ type: "rate-limit", rateLimit });
        break;
      }
      case "result":
        this.result = {
          subtype: msg.subtype,
          isError: msg.is_error === true || (typeof msg.subtype === "string" && msg.subtype !== "success"),
          resultText: typeof msg.result === "string" ? msg.result : Array.isArray(msg.errors) ? msg.errors.join("\n") : undefined,
          stopReason: msg.stop_reason ?? undefined,
          usage: toUsage(msg.usage),
          sessionId: msg.session_id,
          ...(msg.structured_output !== undefined && msg.structured_output !== null ? { structuredOutput: msg.structured_output } : {}),
        };
        break;
    }
    return events;
  }

  #handleStreamEvent(event: any): CliEvent[] {
    if (!event || typeof event !== "object") return [];
    switch (event.type) {
      case "message_start":
        this.#stream = [];
        return [];
      case "content_block_start": {
        const block = event.content_block ?? {};
        const kind = block.type === "text" ? "text" : block.type === "thinking" ? "thinking" : "other";
        this.#stream[event.index] = {
          kind,
          text: kind === "text" && typeof block.text === "string" ? block.text : "",
          citations: Array.isArray(block.citations) ? [...block.citations] : [],
        };
        if (kind === "thinking" && !this.#sawThinking) {
          this.#sawThinking = true;
          return [{ type: "thinking" }];
        }
        return [];
      }
      case "content_block_delta": {
        const block = this.#stream[event.index];
        if (!block || block.kind !== "text") return [];
        const delta = event.delta ?? {};
        if (delta.type === "text_delta" && typeof delta.text === "string") block.text += delta.text;
        else if (delta.type === "citations_delta" && delta.citation) block.citations.push(delta.citation);
        else return [];
        const events: CliEvent[] = [];
        if (!this.#sawWriting) {
          this.#sawWriting = true;
          events.push({ type: "writing" });
        }
        events.push({ type: "blocks", blocks: this.streamedBlocks() });
        return events;
      }
      default:
        return [];
    }
  }

  streamedBlocks(): AnswerBlock[] {
    const out: AnswerBlock[] = [];
    for (const block of this.#stream) {
      if (block?.kind === "text") out.push(toAnswerBlock(block.text, block.citations));
    }
    return out;
  }

  /** Câu trả lời cuối: các block của message cuối cùng, hoặc phần đã stream được. */
  finalBlocks(): AnswerBlock[] {
    const final = this.#lastMessageId ? this.#final.get(this.#lastMessageId) : undefined;
    return final && final.length > 0 ? final : this.streamedBlocks();
  }
}

function toAnswerBlock(text: string, citations: unknown): AnswerBlock {
  const block: AnswerBlock = { type: "text", text };
  if (Array.isArray(citations) && citations.length > 0) block.citations = [...citations];
  return block;
}

// ---------------- Chạy một lượt ----------------

export interface RunTurnOptions {
  claude: ClaudeCommand;
  cwd: string;
  sessionId: string;
  /** true: nối tiếp phiên có sẵn; false: mở phiên mới với id `sessionId`. */
  resume: boolean;
  systemPromptFile: string;
  model?: string;
  effort?: string;
  /** Nội dung tin nhắn của người dùng (các content block theo định dạng Messages API). */
  content: unknown[];
  /** Khi nối tiếp phiên: tách sang phiên mới, phiên gốc giữ nguyên (dựng đồ thị không chen vào lịch sử chat). */
  forkSession?: boolean;
  /** Không lưu phiên ra đĩa (lượt tạm). */
  noSessionPersistence?: boolean;
  /** JSON Schema cho kết quả có cấu trúc (`--json-schema`). */
  jsonSchema?: object;
  signal?: AbortSignal;
  onEvent?: (event: CliEvent) => void;
}

export interface RunTurnResult {
  blocks: AnswerBlock[];
  result?: CliResult;
  sessionId?: string;
  model?: string;
  exitCode: number | null;
  stderr: string;
  cancelled: boolean;
  spawnError?: string;
  durationMs: number;
}

export function buildTurnArgs(options: RunTurnOptions): string[] {
  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    // Không cho dùng công cụ nào: trợ lý chỉ đọc bài báo được gửi kèm và trả lời.
    "--tools", "",
    // Bỏ qua CLAUDE.md, hook, plugin, MCP của người dùng để lệnh gọi nhanh và ổn định.
    "--safe-mode",
    "--disable-slash-commands",
    "--system-prompt-file", options.systemPromptFile,
  ];
  args.push(options.resume ? "--resume" : "--session-id", options.sessionId);
  if (options.resume && options.forkSession) args.push("--fork-session");
  if (options.noSessionPersistence) args.push("--no-session-persistence");
  if (options.jsonSchema) args.push("--json-schema", JSON.stringify(options.jsonSchema));
  if (options.model) args.push("--model", options.model);
  if (options.effort) args.push("--effort", options.effort);
  return args;
}

function killTree(pid: number | undefined, shell: boolean): void {
  if (!pid) return;
  if (IS_WIN && shell) {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(pid);
  } catch {
    // Tiến trình đã kết thúc.
  }
}

export function runClaudeTurn(options: RunTurnOptions): Promise<RunTurnResult> {
  const { claude } = options;
  const started = Date.now();
  // Qua cmd.exe (file .cmd) không truyền an toàn được chuỗi JSON có dấu ": bỏ schema, đọc JSON từ chữ trả lời.
  const args = [...claude.prefixArgs, ...buildTurnArgs(claude.shell ? { ...options, jsonSchema: undefined } : options)];
  const accumulator = new TurnAccumulator();

  return new Promise((resolve) => {
    let stderr = "";
    let cancelled = false;
    let settled = false;
    let child: ChildProcess | undefined;
    const onAbort = () => {
      cancelled = true;
      killTree(child?.pid, claude.shell);
    };
    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        blocks: accumulator.finalBlocks(),
        result: accumulator.result,
        sessionId: accumulator.sessionId ?? accumulator.result?.sessionId,
        model: accumulator.model,
        exitCode,
        stderr: stderr.slice(-4000),
        cancelled,
        spawnError,
        durationMs: Date.now() - started,
      });
    };

    try {
      child = spawn(claude.shell ? shellQuote(claude.command) : claude.command, claude.shell ? args.map(shellQuote) : args, {
        cwd: options.cwd,
        env: { ...buildChildEnv(), ...claude.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: claude.shell,
      });
    } catch (error) {
      finish(null, (error as Error).message);
      return;
    }

    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort);

    const proc = child;
    proc.on("error", (error) => finish(null, error.message));
    proc.on("close", (code) => finish(code));

    let buffer = "";
    proc.stdout!.setEncoding("utf8");
    proc.stdout!.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          stderr += `${line}\n`;
          continue;
        }
        for (const event of accumulator.handle(parsed)) options.onEvent?.(event);
      }
    });
    proc.stderr!.setEncoding("utf8");
    proc.stderr!.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 20_000) stderr = stderr.slice(-8000);
    });

    const message = { type: "user", message: { role: "user", content: options.content } };
    proc.stdin!.on("error", () => {});
    proc.stdin!.end(`${JSON.stringify(message)}\n`);
  });
}

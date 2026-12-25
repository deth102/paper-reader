/*
 * Gọi Codex CLI (`codex exec`) cài trên máy, thường đi kèm extension Codex (OpenAI) của VS Code, để dùng
 * hạn mức của gói ChatGPT thay vì API key. Mỗi lượt hỏi đáp là một tiến trình: lượt đầu mở phiên mới,
 * các lượt sau nối tiếp (`exec resume <id>`); dựng đồ thị thì rẽ nhánh tạm (`exec fork --ephemeral`).
 * Codex không nhận file PDF: bài báo được gửi dưới dạng chữ từng trang kèm ảnh chụp các trang (--image).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { msg, t } from "../shared/i18n.ts";
import type { AnswerBlock, TurnUsage } from "../shared/types.ts";
import { buildChildEnv, type CliEvent, type CliResult, type RunTurnResult } from "./claudeCli.ts";
import { type CliCommand, exists, findInEditorExtensions, findOnPath, IS_WIN, killTree, runCapture, shellQuote, toCommand, UUID_RE } from "./cliCommon.ts";

export type CodexCommand = CliCommand;

const BIN = IS_WIN ? "codex.exe" : "codex";

/** Thư mục chứa chương trình trong extension, theo hệ điều hành và kiến trúc máy (ví dụ windows-x86_64). */
function platformDir(): string {
  const os = IS_WIN ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  return `${os}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
}

async function extensionCandidates(extensionDir: string): Promise<string[]> {
  const bin = join(extensionDir, "bin");
  const preferred = join(bin, platformDir(), BIN);
  let others: string[] = [];
  try {
    others = (await readdir(bin)).map((d) => join(bin, d, BIN)).filter((p) => p !== preferred);
  } catch {
    // Extension không có thư mục bin.
  }
  return [preferred, ...others];
}

/**
 * Tìm chương trình codex theo thứ tự: biến môi trường PAPER_READER_CODEX, cài đặt của người dùng,
 * PATH (Codex CLI cài bằng npm), extension Codex của VS Code (và các bản fork như Cursor).
 */
export async function findCodex(configuredPath = "", home = homedir()): Promise<CodexCommand | null> {
  // Đường dẫn trong biến môi trường không có thật: coi như máy không có Codex (kiểm thử dùng cách này).
  const fromEnv = process.env.PAPER_READER_CODEX;
  if (fromEnv) return (await exists(fromEnv)) ? toCommand(fromEnv, msg("biến môi trường PAPER_READER_CODEX")) : null;
  if (configuredPath) {
    return (await exists(configuredPath)) ? toCommand(configuredPath, msg("cài đặt")) : null;
  }
  const onPath = await findOnPath(IS_WIN ? ["codex.exe", "codex.cmd"] : ["codex"]);
  if (onPath) return toCommand(onPath, "PATH");
  const fromEditor = await findInEditorExtensions(/^openai\.chatgpt-(\d+\.\d+\.\d+)/, extensionCandidates, home);
  if (fromEditor) return toCommand(fromEditor, msg("extension Codex (OpenAI) trong VS Code"));
  return null;
}

/**
 * Môi trường cho Codex: như với Claude Code, và bỏ thêm API key của OpenAI để lệnh gọi luôn dùng
 * đăng nhập bằng tài khoản ChatGPT chứ không bị tính tiền theo API.
 */
export function buildCodexEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = buildChildEnv(source);
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "OPENAI_API_KEY" || upper === "CODEX_API_KEY") delete env[key];
  }
  return env;
}

export async function getCodexVersion(cmd: CodexCommand): Promise<string | undefined> {
  const run = await runCapture(cmd, ["--version"], { timeoutMs: 20_000, env: buildCodexEnv() });
  if (run.code !== 0) return undefined;
  return run.stdout.trim().split(/\r?\n/)[0] || undefined;
}

export interface CodexAuth {
  loggedIn: boolean;
  /** chatgpt: tài khoản ChatGPT (trừ vào hạn mức gói); api-key: bị tính tiền theo API. */
  method?: "chatgpt" | "api-key" | "other";
}

/** Đọc kết quả `codex login status`; chỉ giữ cách đăng nhập (không bao giờ giữ key hay email). */
export function parseCodexLoginStatus(text: string): CodexAuth | undefined {
  if (/not logged in|logged out|no (stored )?credentials/i.test(text)) return { loggedIn: false };
  if (!/logged in/i.test(text)) return undefined;
  if (/chatgpt/i.test(text)) return { loggedIn: true, method: "chatgpt" };
  if (/api[ _-]?key/i.test(text)) return { loggedIn: true, method: "api-key" };
  return { loggedIn: true, method: "other" };
}

export async function getCodexAuth(cmd: CodexCommand): Promise<CodexAuth | undefined> {
  const run = await runCapture(cmd, ["login", "status"], { timeoutMs: 20_000, env: buildCodexEnv() });
  return parseCodexLoginStatus(`${run.stdout}\n${run.stderr}`);
}

// ---------------- Danh sách model ----------------

/** Thư mục cấu hình của Codex (biến môi trường CODEX_HOME, mặc định ~/.codex). */
export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || join(homedir(), ".codex");
}

export interface CodexModelInfo {
  slug: string;
  label: string;
  description: string;
  /** Các mức suy nghĩ model hỗ trợ (low, medium, high...). */
  efforts: string[];
  defaultEffort?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Các model hiện trong danh sách chọn của Codex (theo thứ tự Codex xếp), lấy từ models_cache.json. */
export function parseCodexModels(raw: unknown): CodexModelInfo[] {
  const list = (raw as { models?: unknown } | null)?.models;
  if (!Array.isArray(list)) return [];
  const out: (CodexModelInfo & { priority: number })[] = [];
  for (const item of list) {
    const m = (item ?? {}) as Record<string, unknown>;
    if (typeof m.slug !== "string" || !SLUG_RE.test(m.slug) || m.visibility !== "list") continue;
    const efforts = Array.isArray(m.supported_reasoning_levels)
      ? m.supported_reasoning_levels
          .map((l) => (l as { effort?: unknown })?.effort)
          .filter((e): e is string => typeof e === "string" && SLUG_RE.test(e))
      : [];
    out.push({
      slug: m.slug,
      label: typeof m.display_name === "string" && m.display_name.trim() ? m.display_name.trim().slice(0, 60) : m.slug,
      description: typeof m.description === "string" ? m.description.trim().slice(0, 200) : "",
      efforts,
      ...(typeof m.default_reasoning_level === "string" ? { defaultEffort: m.default_reasoning_level } : {}),
      priority: typeof m.priority === "number" ? m.priority : 1000,
    });
  }
  return out.sort((a, b) => a.priority - b.priority).map(({ priority: _priority, ...m }) => m);
}

export async function readCodexModels(env: NodeJS.ProcessEnv = process.env): Promise<CodexModelInfo[]> {
  try {
    return parseCodexModels(JSON.parse(await readFile(join(codexHome(env), "models_cache.json"), "utf8")));
  } catch {
    return [];
  }
}

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

/** Mức suy nghĩ gửi cho Codex: mức đã chọn, hoặc mức cao nhất model hỗ trợ mà không vượt mức đã chọn. */
export function clampCodexEffort(effort: string | undefined, supported: readonly string[] | undefined): string | undefined {
  if (!effort) return undefined;
  if (!supported?.length || supported.includes(effort)) return effort;
  const want = EFFORT_ORDER.indexOf(effort);
  let best: string | undefined;
  for (const level of supported) {
    const rank = EFFORT_ORDER.indexOf(level);
    if (rank >= 0 && rank <= want && (best === undefined || rank > EFFORT_ORDER.indexOf(best))) best = level;
  }
  return best ?? supported[0];
}

// ---------------- Tính năng không cần ----------------

/** Công cụ của Codex không cần cho việc đọc bài (chạy lệnh, trình duyệt, tạo ảnh, plugin...): tắt đi. */
export const CODEX_UNNEEDED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "browser_use",
  "computer_use",
  "image_generation",
  "apps",
  "plugins",
  "multi_agent",
  "goals",
] as const;

export interface CodexFeature {
  name: string;
  stage: string;
  enabled: boolean;
}

/** Đọc kết quả `codex features list` (mỗi dòng: tên, giai đoạn, true/false). */
export function parseFeatureList(text: string): CodexFeature[] {
  const out: CodexFeature[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z0-9_]+)\s+(.+?)\s+(true|false)\s*$/i.exec(line.trim());
    if (match) out.push({ name: match[1]!, stage: match[2]!.trim().toLowerCase(), enabled: match[3] === "true" });
  }
  return out;
}

/** Trong danh sách tính năng của bản Codex này, những tính năng nên tắt (chỉ tên có thật, chưa bị bỏ). */
export function featuresToDisable(features: readonly CodexFeature[]): string[] {
  const known = new Map(features.map((f) => [f.name, f]));
  return CODEX_UNNEEDED_FEATURES.filter((name) => {
    const feature = known.get(name);
    return feature !== undefined && feature.stage !== "removed";
  });
}

const featureCache = new Map<string, string[]>();

/** Tính năng cần tắt với chương trình codex này (hỏi `features list` một lần cho mỗi đường dẫn). */
export async function codexFeaturesToDisable(cmd: CodexCommand): Promise<string[]> {
  const cached = featureCache.get(cmd.path);
  if (cached) return cached;
  const run = await runCapture(cmd, ["features", "list"], { timeoutMs: 20_000, env: buildCodexEnv() });
  const features = run.code === 0 ? parseFeatureList(run.stdout) : [];
  const disable = featuresToDisable(features);
  // Chỉ nhớ khi đọc được danh sách: lần sau thử lại nếu lần này lỗi.
  if (features.length) featureCache.set(cmd.path, disable);
  return disable;
}

// ---------------- Đọc luồng JSONL ----------------

function errorMessage(raw: unknown): string | undefined {
  const message = (raw as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.trim() ? message.trim() : undefined;
}

function toCodexUsage(raw: unknown): TurnUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const cached = num(u.cached_input_tokens);
  const written = num(u.cache_write_input_tokens);
  return {
    // Codex tính cả phần đọc lại từ cache (và phần ghi vào cache) trong input_tokens; tách ra cho giống Claude.
    inputTokens: Math.max(0, num(u.input_tokens) - cached - written),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: cached,
    cacheWriteTokens: written,
  };
}

/**
 * Gom các dòng của `codex exec --json` thành câu trả lời: thread.started (mã phiên), item.* (suy nghĩ,
 * câu trả lời), turn.completed (số token), turn.failed / error (lỗi).
 */
export class CodexAccumulator {
  sessionId: string | undefined;
  usage: TurnUsage | undefined;
  /** Đã nhận turn.completed. */
  completed = false;
  /** Thông báo của turn.failed. */
  failure: string | undefined;
  readonly errors: string[] = [];
  readonly warnings: string[] = [];
  #order: string[] = [];
  #texts = new Map<string, string>();
  #sawThinking = false;
  #sawWriting = false;

  handle(line: unknown): CliEvent[] {
    if (!line || typeof line !== "object") return [];
    const msg = line as Record<string, unknown>;
    switch (msg.type) {
      case "thread.started":
        if (typeof msg.thread_id !== "string") return [];
        this.sessionId = msg.thread_id;
        return [{ type: "init", sessionId: msg.thread_id }];
      case "turn.started":
        // Codex đã nhận câu hỏi và bắt đầu làm (mức suy nghĩ thấp có khi không có mục suy nghĩ nào).
        if (this.#sawThinking) return [];
        this.#sawThinking = true;
        return [{ type: "thinking" }];
      case "item.started":
      case "item.updated":
      case "item.completed":
        return this.#item(msg.item);
      case "turn.completed":
        this.completed = true;
        this.usage = toCodexUsage(msg.usage);
        return [];
      case "turn.failed":
        this.failure = errorMessage(msg.error) ?? t("Codex không trả lời được.");
        return [];
      case "error": {
        const message = errorMessage(msg);
        if (message) this.errors.push(message);
        return [];
      }
      default:
        return [];
    }
  }

  #item(raw: unknown): CliEvent[] {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const events: CliEvent[] = [];
    switch (item.type) {
      case "reasoning":
        if (!this.#sawThinking) {
          this.#sawThinking = true;
          events.push({ type: "thinking" });
        }
        break;
      case "agent_message": {
        if (typeof item.text !== "string") break;
        const id = typeof item.id === "string" ? item.id : `message-${this.#order.length}`;
        if (!this.#texts.has(id)) this.#order.push(id);
        this.#texts.set(id, item.text);
        // item.started thường chưa có chữ: chưa phải lúc báo "đang viết".
        if (!item.text.trim()) break;
        if (!this.#sawWriting) {
          this.#sawWriting = true;
          events.push({ type: "writing" });
        }
        events.push({ type: "blocks", blocks: this.blocks() });
        break;
      }
      case "error":
        if (typeof item.message === "string") (item.severity === "warning" ? this.warnings : this.errors).push(item.message);
        break;
    }
    return events;
  }

  /** Toàn bộ câu trả lời (các tin nhắn của Codex theo thứ tự). */
  text(): string {
    return this.#order
      .map((id) => (this.#texts.get(id) ?? "").trim())
      .filter(Boolean)
      .join("\n\n");
  }

  blocks(): AnswerBlock[] {
    const text = this.text();
    return text ? [{ type: "text", text }] : [];
  }

  /** Tin nhắn cuối cùng (kết quả có cấu trúc khi gọi kèm --output-schema). */
  lastMessage(): string | undefined {
    for (let i = this.#order.length - 1; i >= 0; i--) {
      const text = this.#texts.get(this.#order[i]!);
      if (text?.trim()) return text;
    }
    return undefined;
  }

  result(withSchema: boolean): CliResult | undefined {
    if (!this.completed && this.failure === undefined && !this.errors.length) return undefined;
    const isError = !this.completed || this.failure !== undefined;
    let structuredOutput: unknown;
    if (withSchema && !isError) {
      try {
        structuredOutput = JSON.parse(this.lastMessage() ?? "");
      } catch {
        structuredOutput = undefined;
      }
    }
    return {
      subtype: isError ? "error" : "success",
      isError,
      resultText: isError ? (this.failure ?? this.errors.at(-1)) : this.text(),
      usage: this.usage,
      sessionId: this.sessionId,
      ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    };
  }
}

// ---------------- Chạy một lượt ----------------

export interface CodexTurnOptions {
  codex: CodexCommand;
  cwd: string;
  /** Có: nối tiếp phiên này (hoặc rẽ nhánh từ nó khi `fork`). Không có: mở phiên mới. */
  sessionId?: string;
  fork?: boolean;
  /** Không lưu phiên ra đĩa (lượt tạm). */
  ephemeral?: boolean;
  /** Toàn bộ tin nhắn gửi đi (qua stdin). */
  prompt: string;
  /** Ảnh đính kèm tin nhắn đầu của phiên mới (ảnh chụp các trang), theo thứ tự. */
  images?: readonly string[];
  /** Tên model của Codex (không có tiền tố "codex:"); không có = model mặc định. */
  model?: string;
  effort?: string;
  /** File JSON Schema cho câu trả lời cuối (`--output-schema`). */
  outputSchemaFile?: string;
  /** Tính năng tắt cho lượt này (`--disable`). */
  disableFeatures?: readonly string[];
  signal?: AbortSignal;
  onEvent?: (event: CliEvent) => void;
}

export function buildCodexArgs(options: Omit<CodexTurnOptions, "codex" | "cwd" | "prompt">): string[] {
  // Chỉ đọc: Codex không được sửa gì trên máy (các công cụ chạy lệnh cũng bị tắt).
  const args = ["exec", "--sandbox", "read-only"];
  if (options.sessionId) args.push(options.fork ? "fork" : "resume");
  // Bỏ qua config.toml của người dùng (model, mức suy nghĩ, MCP, plugin): lệnh gọi nhanh và ổn định;
  // đăng nhập vẫn dùng của Codex.
  args.push("--json", "--skip-git-repo-check", "--ignore-user-config");
  if (options.ephemeral) args.push("--ephemeral");
  if (options.outputSchemaFile) args.push("--output-schema", options.outputSchemaFile);
  if (options.model) args.push("-m", options.model);
  // Không bọc giá trị trong dấu ": Codex hiểu chữ không phải TOML là chuỗi, khỏi lo cmd.exe xử lý dấu ".
  if (options.effort) args.push("-c", `model_reasoning_effort=${options.effort}`);
  for (const feature of options.disableFeatures ?? []) args.push("--disable", feature);
  if (options.sessionId) {
    // "-": đọc tin nhắn từ stdin (rẽ nhánh tạm bắt buộc phải có tin nhắn).
    args.push(options.sessionId, "-");
  } else {
    // --image nhận nhiều giá trị: để cuối cùng, sau nó không có tham số vị trí nào (tin nhắn đọc từ stdin).
    for (const image of options.images ?? []) args.push(`--image=${image}`);
  }
  return args;
}

export function runCodexTurn(options: CodexTurnOptions): Promise<RunTurnResult> {
  const { codex } = options;
  const started = Date.now();
  const args = [...codex.prefixArgs, ...buildCodexArgs(options)];
  const accumulator = new CodexAccumulator();

  return new Promise((resolve) => {
    let stderr = "";
    let cancelled = false;
    let settled = false;
    let child: ChildProcess | undefined;
    // Codex chạy thêm tiến trình phụ: dừng cả cây.
    const onAbort = () => {
      cancelled = true;
      killTree(child?.pid, true);
    };
    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        blocks: accumulator.blocks(),
        result: accumulator.result(Boolean(options.outputSchemaFile)),
        sessionId: accumulator.sessionId,
        exitCode,
        stderr: stderr.slice(-4000),
        cancelled,
        spawnError,
        durationMs: Date.now() - started,
      });
    };

    try {
      child = spawn(codex.shell ? shellQuote(codex.command) : codex.command, codex.shell ? args.map(shellQuote) : args, {
        cwd: options.cwd,
        env: { ...buildCodexEnv(), ...codex.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: codex.shell,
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

    proc.stdin!.on("error", () => {});
    proc.stdin!.end(options.prompt);
  });
}

/** Xóa hẳn một phiên Codex do phần mềm tạo (`codex delete --force`). Không báo lỗi nếu không có. */
export async function deleteCodexSession(codex: CodexCommand | null, sessionId: string | undefined): Promise<void> {
  if (!codex || !sessionId || !UUID_RE.test(sessionId)) return;
  await runCapture(codex, ["delete", "--force", sessionId], { timeoutMs: 30_000, env: buildCodexEnv() });
}

/*
 * Lớp chung gọi trợ lý AI: Claude Code (gói Claude) hoặc Codex (gói ChatGPT).
 * Chọn chương trình theo model, đưa bài báo cho từng bên theo cách bên đó đọc được
 * (Claude: file PDF hoặc tài liệu từng trang; Codex: chữ có mốc [Trang N] kèm ảnh các trang),
 * phân loại lỗi và xóa phiên.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NO_TOOLS_RULE } from "@paper-reader/core/prompts";
import { dateLocale, t } from "../shared/i18n.ts";
import { codexSlug, type DocMode, type ErrorKind, type Provider, providerOf } from "../shared/types.ts";
import { type ClaudeCommand, type CliEvent, deleteClaudeSession, runClaudeTurn, type RunTurnResult } from "./claudeCli.ts";
import {
  clampCodexEffort,
  type CodexCommand,
  type CodexModelInfo,
  codexFeaturesToDisable,
  deleteCodexSession,
  readCodexModels,
  runCodexTurn,
} from "./codexCli.ts";
import { RequestError } from "./errors.ts";

export interface AiPrograms {
  locateClaude: () => Promise<ClaudeCommand | null>;
  /** Không có: máy không dùng Codex. */
  locateCodex?: () => Promise<CodexCommand | null>;
}

/** Bài báo gửi cho trợ lý ở lượt mở phiên, dạng chung cho cả hai bên. */
export interface PaperDocument {
  mode: DocMode;
  title: string;
  /** Nội dung file PDF (chế độ pdf; chỉ Claude đọc được). */
  pdf?: Buffer;
  /** Chữ của từng trang (phần tử i là trang i+1), cho chế độ text và pages. */
  pages?: string[];
  /** Ảnh chụp các trang theo thứ tự trang (chế độ pages). */
  images?: { page: number; path: string }[];
}

export interface AiTarget {
  provider: Provider;
  /** Model đầy đủ để lưu và hiển thị ("claude-haiku-5-5", "codex:gpt-6-luna"...); rỗng = mặc định của Claude Code. */
  model: string;
  /** Tên model truyền cho chương trình; không có = model mặc định của chương trình. */
  cliModel?: string;
  program: ClaudeCommand | CodexCommand | null;
}

export interface AiRunOptions {
  /** Có: nối tiếp phiên này (hoặc rẽ nhánh từ nó khi `fork`). Không có: mở phiên mới. */
  sessionId?: string;
  fork?: boolean;
  /** Lượt tạm: không lưu phiên. */
  ephemeral?: boolean;
  /**
   * Lời dặn hệ thống (tên file và nội dung). Claude: file system prompt.
   * Codex: đặt ở đầu tin nhắn đầu tiên của phiên mới (phiên nối tiếp vẫn giữ).
   */
  system: { name: string; text: string };
  /** Bài báo, chỉ gửi ở lượt mở phiên mới. */
  document?: PaperDocument;
  /** Các đoạn chữ gửi sau bài báo (lịch sử, ghi chú, câu hỏi...). */
  parts: string[];
  effort?: string;
  /** JSON Schema cho kết quả có cấu trúc. */
  jsonSchema?: object;
  signal?: AbortSignal;
  onEvent?: (event: CliEvent) => void;
}

type ErrorInfo = { kind: ErrorKind; message: string };
type RunInfo = Pick<RunTurnResult, "result" | "stderr" | "spawnError" | "exitCode">;

/** Thông báo khi không tìm thấy chương trình của model đã chọn. */
export function missingProgramError(provider: Provider): ErrorInfo {
  return provider === "codex"
    ? {
        kind: "codex-missing",
        message:
          t("Không tìm thấy Codex trên máy. Cài extension Codex (OpenAI) cho VS Code hoặc Codex CLI, đăng nhập bằng tài khoản ChatGPT, rồi bấm “Kiểm tra lại” trong Cài đặt."),
      }
    : {
        kind: "claude-missing",
        message:
          t("Không tìm thấy Claude Code trên máy. Cài extension Claude Code cho VS Code hoặc Claude Code CLI, đăng nhập bằng tài khoản Claude, rồi mở lại phần mềm."),
      };
}

function resetTime(text: string): string | undefined {
  const match = /\|(\d{10})\b/.exec(text) ?? /resets?\D{0,20}(\d{10})\b/i.exec(text);
  if (!match) return undefined;
  return new Date(Number(match[1]) * 1000).toLocaleString(dateLocale(), { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

function lastLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" · ")
    .slice(0, 400);
}

/** Đổi lỗi của Claude Code thành thông báo dễ hiểu (theo ngôn ngữ giao diện). */
export function classifyClaudeError(run: RunInfo): ErrorInfo {
  if (run.spawnError) {
    return {
      kind: "claude-missing",
      message: t("Không chạy được Claude Code ({spawnError}). Kiểm tra đường dẫn tới chương trình claude trong Cài đặt.", { spawnError: run.spawnError }),
    };
  }
  const text = [run.result?.resultText, run.stderr].filter(Boolean).join("\n");
  if (/usage limit|limit reached|out of (extra )?usage|rate[_ ]limit|weekly limit|5-hour limit/i.test(text)) {
    const when = resetTime(text);
    return {
      kind: "limit",
      message: when
        ? t("Đã dùng hết hạn mức của gói Claude; hạn mức được làm mới lúc {when}. Bạn có thể đổi sang model nhẹ hơn (Sonnet, Haiku) trong Cài đặt.", { when })
        : t("Đã dùng hết hạn mức của gói Claude. Bạn có thể đổi sang model nhẹ hơn (Sonnet, Haiku) trong Cài đặt."),
    };
  }
  if (/not logged in|please run \/login|invalid api key|authentication|oauth token|unauthorized|\b401\b/i.test(text)) {
    return {
      kind: "auth",
      message:
        t("Claude Code chưa đăng nhập hoặc phiên đăng nhập đã hết hạn. Mở Claude Code (trong VS Code hoặc gõ `claude` trong terminal) và đăng nhập lại bằng tài khoản Claude của bạn."),
    };
  }
  if (/prompt is too long|context (length|window)|too many tokens|exceeds? .*context/i.test(text)) {
    return {
      kind: "too-long",
      message: t("Bài báo quá dài so với giới hạn của model. Thử lại chỉ với phần chữ, hoặc bắt đầu cuộc trò chuyện mới."),
    };
  }
  if (/\bpdf\b|document/i.test(text) && /invalid|could not|unable|too large|exceed|password|encrypt|process|parse|corrupt/i.test(text)) {
    return {
      kind: "pdf",
      message: t("Claude không đọc được file PDF này (file scan, bị mã hóa hoặc quá lớn). Bạn có thể thử lại với chữ + ảnh các trang."),
    };
  }
  const detail = lastLines(text);
  return {
    kind: "other",
    message: detail ? t("Claude Code báo lỗi: {detail}", { detail }) : t("Claude Code dừng bất thường (mã thoát {code}).", { code: run.exitCode ?? "?" }),
  };
}

/** Đổi lỗi của Codex thành thông báo dễ hiểu (theo ngôn ngữ giao diện). */
export function classifyCodexError(run: RunInfo): ErrorInfo {
  if (run.spawnError) {
    return {
      kind: "codex-missing",
      message: t("Không chạy được Codex ({spawnError}). Kiểm tra đường dẫn tới chương trình codex trong Cài đặt.", { spawnError: run.spawnError }),
    };
  }
  const text = [run.result?.resultText, run.stderr].filter(Boolean).join("\n");
  if (/not supported when using codex|model[^.\n]{0,80}(is not supported|not found|does not exist)|unknown model|model_not_found/i.test(text)) {
    return {
      kind: "other",
      message: t("Model này không dùng được với tài khoản ChatGPT của bạn. Hãy chọn model Codex khác trong ô chọn model."),
    };
  }
  if (/usage limit|hit your (usage )?limit|rate[_ ]limit|too many requests|\b429\b|quota|try again in/i.test(text)) {
    const when = /try again (in [^.\n]{1,40}|at [^.\n]{1,40})/i.exec(text)?.[1];
    return {
      kind: "limit",
      message: when
        ? t("Đã dùng hết hạn mức Codex của gói ChatGPT (Codex báo: try again {when}). Bạn có thể đổi sang model Codex nhẹ hơn, hoặc dùng Claude trong ô chọn model.", { when: when.trim() })
        : t("Đã dùng hết hạn mức Codex của gói ChatGPT. Bạn có thể đổi sang model Codex nhẹ hơn, hoặc dùng Claude trong ô chọn model."),
    };
  }
  if (/not logged in|log ?in again|please (re-?)?log ?in|sign in|unauthori[sz]ed|\b401\b|token[^.\n]{0,30}(expired|invalid)|refresh token|authentication/i.test(text)) {
    return {
      kind: "auth",
      message:
        t("Codex chưa đăng nhập hoặc phiên đăng nhập đã hết hạn. Mở Codex trong VS Code (hoặc chạy `codex login` trong terminal) và đăng nhập lại bằng tài khoản ChatGPT của bạn."),
    };
  }
  if (/context[_ ](length|window)|maximum context|too many tokens|input is too (long|large)|exceeds? [^.\n]{0,40}context|too long/i.test(text)) {
    return {
      kind: "too-long",
      message: t("Bài báo quá dài so với giới hạn của model. Thử lại chỉ với phần chữ, hoặc bắt đầu cuộc trò chuyện mới."),
    };
  }
  const detail = lastLines(text);
  return {
    kind: "other",
    message: detail ? t("Codex báo lỗi: {detail}", { detail }) : t("Codex dừng bất thường (mã thoát {code}).", { code: run.exitCode ?? "?" }),
  };
}

export function isMissingClaudeSession(run: RunInfo): boolean {
  const text = `${run.result?.resultText ?? ""}\n${run.stderr}`;
  return /no conversation found|session .*not found|could not find session/i.test(text);
}

/** Phiên Codex không còn (đã bị xóa): "no rollout found for thread id …", "thread not loaded: …". */
export function isMissingCodexSession(run: RunInfo): boolean {
  const text = `${run.result?.resultText ?? ""}\n${run.stderr}`;
  return /no rollout found|thread not loaded|thread\/(resume|read) failed|no (saved )?(session|thread|conversation) found/i.test(text);
}

export function classifyAiError(provider: Provider, run: RunInfo): ErrorInfo {
  return provider === "codex" ? classifyCodexError(run) : classifyClaudeError(run);
}

export function isMissingAiSession(provider: Provider, run: RunInfo): boolean {
  return provider === "codex" ? isMissingCodexSession(run) : isMissingClaudeSession(run);
}

// ---------------- Đưa bài báo cho từng bên ----------------

/** Content block của Messages API cho Claude: file PDF, hoặc tài liệu mỗi trang một block (kèm ảnh trang). */
export async function claudeDocumentBlocks(doc: PaperDocument): Promise<unknown[]> {
  if (doc.mode === "pdf") {
    if (!doc.pdf) throw new RequestError(t("Không đọc được file PDF của bài báo."), 404);
    return [
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: doc.pdf.toString("base64") },
        title: doc.title,
        citations: { enabled: true },
      },
    ];
  }
  const pages = doc.pages ?? [];
  const document = {
    type: "document",
    // Mỗi trang là một content block: trích dẫn trả về chỉ số block = trang - 1.
    source: {
      type: "content",
      content: pages.map((text, i) => ({ type: "text", text: text.trim() || `(Trang ${i + 1} không có chữ)` })), // i18n-skip: gửi cho AI
    },
    title: doc.title,
    citations: { enabled: true },
  };
  if (doc.mode === "text") return [document];
  const images: { page: number; data: Buffer }[] = [];
  for (const image of doc.images ?? []) {
    try {
      images.push({ page: image.page, data: await readFile(image.path) });
    } catch {
      // Ảnh vừa bị xóa: bỏ qua.
    }
  }
  if (!images.length) throw new RequestError(t("Chưa có ảnh chụp các trang của bài báo. Hãy thử lại."));
  // i18n-skip-start: chữ gửi cho AI
  const last = images[images.length - 1]!.page;
  const intro =
    "Ảnh chụp các trang của bài báo ở trên (để xem hình vẽ, biểu đồ, bảng và công thức); trước mỗi ảnh có ghi số trang." +
    (last < pages.length ? ` Chỉ có ảnh tới trang ${last}; các trang sau chỉ có phần chữ.` : "");
  return [
    document,
    { type: "text", text: intro },
    ...images.flatMap(({ page, data }) => [
      { type: "text", text: `Ảnh trang ${page}:` },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: data.toString("base64") } },
    ]),
  ];
  // i18n-skip-end
}

// i18n-skip-start: chữ gửi cho AI
/** Bài báo cho Codex: chữ từng trang có mốc [Trang N], kèm câu giải thích thứ tự các ảnh trang đính kèm. */
export function codexDocumentText(doc: PaperDocument): string {
  const pages = doc.pages ?? [];
  const body = pages.map((text, i) => `[Trang ${i + 1}]\n${text.trim() || "(Trang này không có chữ)"}`).join("\n\n");
  const images = doc.images ?? [];
  let note = "";
  if (images.length) {
    const list = images.map((i) => i.page);
    const inOrder = list.every((page, k) => page === k + 1);
    note = inOrder
      ? `Kèm theo tin nhắn này là ${images.length} ảnh chụp các trang của bài, theo thứ tự: ảnh thứ k là trang k (từ trang 1 tới trang ${images.length})` +
        (images.length < pages.length ? `; các trang sau trang ${images.length} chỉ có phần chữ` : "") +
        ". Dùng ảnh để đọc đúng hình vẽ, biểu đồ, bảng và công thức."
      : `Kèm theo tin nhắn này là ${images.length} ảnh chụp các trang của bài, lần lượt là các trang ${list.join(", ")}. Dùng ảnh để đọc đúng hình vẽ, biểu đồ, bảng và công thức.`;
  }
  const title = doc.title.replace(/["<>]/g, "'");
  return `<paper title="${title}">\n${body}\n</paper>${note ? `\n\n${note}` : ""}`;
}
// i18n-skip-end

// ---------------- Chạy một lượt ----------------

export class AiRunner {
  /** Thư mục làm việc của Claude Code (bản ghi phiên nằm theo thư mục này). */
  readonly claudeCwd: string;
  /** Thư mục làm việc của Codex (trống; Codex chỉ được đọc). */
  readonly codexCwd: string;
  readonly #dataDir: string;
  readonly #programs: AiPrograms;
  #models: { at: number; list: CodexModelInfo[] } | null = null;

  constructor(dataDir: string, programs: AiPrograms) {
    this.#dataDir = dataDir;
    this.#programs = programs;
    this.claudeCwd = join(dataDir, "claude-workdir");
    this.codexCwd = join(dataDir, "codex-workdir");
  }

  locateClaude(): Promise<ClaudeCommand | null> {
    return this.#programs.locateClaude();
  }

  async locateCodex(): Promise<CodexCommand | null> {
    return (await this.#programs.locateCodex?.()) ?? null;
  }

  /**
   * Chương trình và tên model cho một giá trị model. Model mặc định ("") dùng Codex khi máy không có
   * Claude Code mà có Codex, để người chỉ có gói ChatGPT vẫn dùng được.
   */
  async resolve(model: string): Promise<AiTarget> {
    const provider = providerOf(model);
    if (provider === "codex") {
      const slug = codexSlug(model);
      return { provider, model, ...(slug ? { cliModel: slug } : {}), program: await this.locateCodex() };
    }
    const claude = await this.locateClaude();
    if (!claude && model === "") {
      const codex = await this.locateCodex();
      if (codex) return { provider: "codex", model: "codex:", program: codex };
    }
    return { provider, model, ...(model ? { cliModel: model } : {}), program: claude };
  }

  /** Danh sách model của Codex trên máy (nhớ 60 giây; `refresh`: đọc lại ngay). */
  async codexModels(refresh = false): Promise<CodexModelInfo[]> {
    if (!refresh && this.#models && Date.now() - this.#models.at < 60_000) return this.#models.list;
    const list = await readCodexModels();
    this.#models = { at: Date.now(), list };
    return list;
  }

  /** Ghi một nội dung (system prompt, JSON Schema...) ra file trong thư mục dữ liệu; chỉ ghi khi nội dung đổi. */
  async promptFile(name: string, content: string, ext = ".txt"): Promise<string> {
    const dir = join(this.#dataDir, "prompts");
    const path = join(dir, `${name}${ext}`);
    let current: string | null = null;
    try {
      current = await readFile(path, "utf8");
    } catch {
      // Chưa có file.
    }
    if (current !== content) {
      await mkdir(dir, { recursive: true });
      await writeFile(path, content, "utf8");
    }
    return path;
  }

  /**
   * Chạy một lượt. Với phiên mới, `sessionId` trong kết quả là mã của phiên vừa mở (kể cả khi lượt lỗi,
   * để còn dọn bản ghi dở dang); khi rẽ nhánh, đó là mã phiên mới (không bao giờ là phiên gốc).
   */
  async run(target: AiTarget, options: AiRunOptions): Promise<RunTurnResult> {
    if (!target.program) throw new Error(missingProgramError(target.provider).message);
    const parts = options.parts.filter((p) => p.trim());
    if (target.provider === "codex") return this.#runCodex(target, target.program, options, parts);

    await mkdir(this.claudeCwd, { recursive: true });
    const systemPromptFile = await this.promptFile(options.system.name, options.system.text);
    const sessionId = options.sessionId ?? randomUUID();
    const content = [...(options.document ? await claudeDocumentBlocks(options.document) : []), ...parts.map((text) => ({ type: "text", text }))];
    const run = await runClaudeTurn({
      claude: target.program,
      cwd: this.claudeCwd,
      sessionId,
      resume: Boolean(options.sessionId),
      forkSession: options.fork,
      noSessionPersistence: options.ephemeral,
      jsonSchema: options.jsonSchema,
      systemPromptFile,
      model: target.cliModel,
      effort: options.effort || undefined,
      content,
      signal: options.signal,
      onEvent: options.onEvent,
    });
    const own = options.fork ? undefined : sessionId;
    return { ...run, sessionId: run.sessionId ?? own };
  }

  async #runCodex(target: AiTarget, codex: CodexCommand, options: AiRunOptions, parts: string[]): Promise<RunTurnResult> {
    await mkdir(this.codexCwd, { recursive: true });
    const pieces: string[] = [];
    if (!options.sessionId) {
      const system = options.system.text.includes(NO_TOOLS_RULE) ? options.system.text : `${options.system.text}\n\n${NO_TOOLS_RULE}`;
      pieces.push(`<instructions>\n${system}\n</instructions>`);
      if (options.document) pieces.push(codexDocumentText(options.document));
    }
    pieces.push(...parts);
    const models = await this.codexModels();
    const info = target.cliModel ? models.find((m) => m.slug === target.cliModel) : models[0];
    const schema = options.jsonSchema ? JSON.stringify(options.jsonSchema, null, 2) : undefined;
    const outputSchemaFile = schema
      ? await this.promptFile(`schema-${createHash("sha1").update(schema).digest("hex").slice(0, 10)}`, schema, ".json")
      : undefined;
    const run = await runCodexTurn({
      codex,
      cwd: this.codexCwd,
      sessionId: options.sessionId,
      fork: options.fork,
      ephemeral: options.ephemeral,
      prompt: pieces.join("\n\n"),
      images: !options.sessionId && options.document?.mode === "pages" ? (options.document.images ?? []).map((i) => i.path) : [],
      model: target.cliModel,
      effort: clampCodexEffort(options.effort || undefined, info?.efforts),
      outputSchemaFile,
      disableFeatures: await codexFeaturesToDisable(codex),
      signal: options.signal,
      onEvent: options.onEvent,
    });
    // Nối tiếp phiên mà Codex không báo lại mã phiên: vẫn là phiên đó. Rẽ nhánh thì không bao giờ là phiên gốc.
    return { ...run, sessionId: run.sessionId ?? (options.fork ? undefined : options.sessionId) };
  }

  /** Xóa bản ghi một phiên do phần mềm tạo (khi bắt đầu lại, khi đổi phiên, khi xóa bài). */
  async deleteSession(provider: Provider, sessionId: string | undefined): Promise<void> {
    if (!sessionId) return;
    if (provider === "codex") await deleteCodexSession(await this.locateCodex(), sessionId);
    else await deleteClaudeSession(this.claudeCwd, sessionId);
  }
}

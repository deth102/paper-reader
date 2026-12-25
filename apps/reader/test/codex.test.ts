/*
 * Codex (gói ChatGPT): đọc kết quả `codex exec --json`, thứ tự tham số, đăng nhập, danh sách model, tìm chương trình,
 * và các luồng hỏi đáp / dựng đồ thị / hỏi các bài chạy bằng Codex giả (test/fixtures/fake-codex.mjs).
 * test/setup.ts đã đặt PAPER_READER_CODEX là Codex giả và CODEX_HOME là thư mục tạm.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderAnswer } from "@paper-reader/core/citations";
import { buildHistoryContext, GRAPH_SYSTEM_PROMPT, NO_TOOLS_RULE } from "@paper-reader/core/prompts";
import { GRAPH_JSON_SCHEMA } from "../shared/graph.ts";
import { type AppStatus, isValidModel, providerOf, shortModelName, type StreamEvent } from "../shared/types.ts";
import { AiRunner, classifyCodexError, codexDocumentText, isMissingCodexSession } from "../server/ai.ts";
import { createApp } from "../server/app.ts";
import { ChatService, parseTurnRequest } from "../server/chat.ts";
import { claudeSessionDir, findClaude } from "../server/claudeCli.ts";
import {
  buildCodexArgs,
  buildCodexEnv,
  clampCodexEffort,
  CodexAccumulator,
  featuresToDisable,
  findCodex,
  parseCodexLoginStatus,
  parseCodexModels,
  parseFeatureList,
} from "../server/codexCli.ts";
import { GraphService } from "../server/graph.ts";
import type { Library } from "../server/library.ts";
import { LibraryChatService } from "../server/libraryChat.ts";
import { sanitizeSettings, SettingsStore } from "../server/settings.ts";
import { tempLibrary } from "./helpers.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));
const TEXT_PAGES = ["Sparse Gated Widgets. Trang một.", "The secret calibration constant used in all experiments is 42.", "Kết quả: 97.3% top-1."];
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const ALL = { kind: "all" } as const;

/** models_cache.json giả (Codex thật tự tải danh sách này về ~/.codex). */
const MODELS_CACHE = {
  fetched_at: "2026-12-20T00:00:00Z",
  models: [
    {
      slug: "gpt-fake-mini",
      display_name: "GPT-Fake-Mini",
      description: "Fast and affordable.",
      default_reasoning_level: "medium",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
      visibility: "list",
      priority: 5,
    },
    {
      slug: "gpt-fake-pro",
      display_name: "GPT-Fake-Pro",
      description: "Best.",
      default_reasoning_level: "low",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "xhigh" }, { effort: "ultra" }],
      visibility: "list",
      priority: 1,
    },
    { slug: "gpt-hidden", display_name: "Hidden", visibility: "hide", priority: 0 },
    { slug: "bad slug!", display_name: "Bad", visibility: "list", priority: 2 },
  ],
};

let tmp: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-codex-test-"));
  process.env.PAPER_READER_CLAUDE = FAKE_CLAUDE;
  // Thư mục cấu hình Claude Code giả: test không bao giờ đụng tới ~/.claude thật.
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude-config");
  process.env.FAKE_CODEX_LOG = join(tmp, "fake-codex.log");
  await writeFile(join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify(MODELS_CACHE));
});
afterAll(async () => {
  delete process.env.PAPER_READER_CLAUDE;
  delete process.env.FAKE_CODEX_LOG;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  await rm(tmp, { recursive: true, force: true });
});

interface CodexCall {
  args: string[];
  sub: "new" | "resume" | "fork";
  sourceId?: string;
  id: string;
  ephemeral: boolean;
  model?: string;
  config: string[];
  disabled: string[];
  schema?: string;
  images: string[];
  missingImages: string[];
  prompt: string;
}

/** Các lần chạy `codex exec` giả. */
async function codexCalls(): Promise<CodexCall[]> {
  const path = process.env.FAKE_CODEX_LOG!;
  if (!existsSync(path)) return [];
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as CodexCall);
}

const threadFile = (id: string) => join(process.env.CODEX_HOME!, "fake-threads", `${id}.json`);

/** Bản PDF khác nội dung (thư viện nhận diện bài theo nội dung file). */
async function pdfVariant(tag: string): Promise<Buffer> {
  return Buffer.concat([await readFile(FIXTURE_PDF), Buffer.from(`\n% variant ${tag}\n`)]);
}

// ---------------- Từng phần nhỏ ----------------

describe("Tham số và kết quả của codex exec", () => {
  it("thứ tự tham số: phiên mới kèm ảnh, nối tiếp phiên, rẽ nhánh tạm có lược đồ", () => {
    const base = ["exec", "--sandbox", "read-only"];
    const common = ["--json", "--skip-git-repo-check", "--ignore-user-config"];
    expect(buildCodexArgs({ model: "gpt-6-luna", effort: "low", disableFeatures: ["shell_tool"], images: ["a.jpg", "b.jpg"] })).toEqual([
      ...base,
      ...common,
      "-m",
      "gpt-6-luna",
      "-c",
      "model_reasoning_effort=low",
      "--disable",
      "shell_tool",
      "--image=a.jpg",
      "--image=b.jpg",
    ]);
    // Nối tiếp phiên: không gửi lại ảnh; mã phiên rồi "-" (đọc tin nhắn từ stdin).
    expect(buildCodexArgs({ sessionId: "id-1", images: ["bo-qua.jpg"] })).toEqual([...base, "resume", ...common, "id-1", "-"]);
    expect(buildCodexArgs({ sessionId: "id-1", fork: true, ephemeral: true, outputSchemaFile: "s.json" })).toEqual([
      ...base,
      "fork",
      ...common,
      "--ephemeral",
      "--output-schema",
      "s.json",
      "id-1",
      "-",
    ]);
  });

  it("đọc JSONL: mã phiên, suy nghĩ, câu trả lời hiện dần, số token (tách phần đọc lại từ cache)", () => {
    const acc = new CodexAccumulator();
    const events = [
      { type: "thread.started", thread_id: "t-1" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "item_0", type: "error", message: "Model metadata not found", severity: "warning" } },
      { type: "item.completed", item: { id: "item_1", type: "reasoning", text: "**Đọc**" } },
      { type: "item.started", item: { id: "item_2", type: "agent_message", text: "" } },
      { type: "item.updated", item: { id: "item_2", type: "agent_message", text: "Xin" } },
      { type: "item.completed", item: { id: "item_2", type: "agent_message", text: "Xin chào [tr. 2]" } },
      { type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 700, cache_write_input_tokens: 100, output_tokens: 20, reasoning_output_tokens: 5 } },
    ].flatMap((l) => acc.handle(l));
    expect(events[0]).toEqual({ type: "init", sessionId: "t-1" });
    expect(events.map((e) => e.type)).toEqual(["init", "thinking", "writing", "blocks", "blocks"]);
    expect(acc.blocks()).toEqual([{ type: "text", text: "Xin chào [tr. 2]" }]);
    expect(acc.warnings).toEqual(["Model metadata not found"]);
    expect(acc.errors).toEqual([]);
    expect(acc.result(false)).toEqual({
      subtype: "success",
      isError: false,
      resultText: "Xin chào [tr. 2]",
      usage: { inputTokens: 200, outputTokens: 20, cacheReadTokens: 700, cacheWriteTokens: 100 },
      sessionId: "t-1",
    });
  });

  it("như Codex thật ở mức suy nghĩ thấp: không có mục suy nghĩ, câu trả lời đến một lần (chỉ item.completed)", () => {
    const acc = new CodexAccumulator();
    const events = [
      { type: "thread.started", thread_id: "t-2" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "42 [tr. 2]" } },
      {
        type: "turn.completed",
        usage: { input_tokens: 15520, cached_input_tokens: 4864, cache_write_input_tokens: 0, output_tokens: 11, reasoning_output_tokens: 0 },
      },
    ].flatMap((l) => acc.handle(l));
    // "Đang suy nghĩ" báo ngay khi Codex bắt đầu lượt, không phải chờ tới lúc có câu trả lời.
    expect(events.map((e) => e.type)).toEqual(["init", "thinking", "writing", "blocks"]);
    expect(acc.result(false)?.usage).toEqual({ inputTokens: 10656, outputTokens: 11, cacheReadTokens: 4864, cacheWriteTokens: 0 });
  });

  it("lượt lỗi và kết quả có cấu trúc (--output-schema)", () => {
    const failed = new CodexAccumulator();
    const message = "The 'x' model is not supported when using Codex with a ChatGPT account.";
    for (const l of [{ type: "thread.started", thread_id: "t-2" }, { type: "error", message }, { type: "turn.failed", error: { message } }]) failed.handle(l);
    expect(failed.result(false)).toMatchObject({ isError: true, resultText: message });
    expect(classifyCodexError({ result: failed.result(false), stderr: "", exitCode: 1 }).message).toMatch(/Model này không dùng được/);

    const structured = new CodexAccumulator();
    structured.handle({ type: "item.completed", item: { id: "m", type: "agent_message", text: '{"topics":["A"]}' } });
    structured.handle({ type: "turn.completed", usage: {} });
    expect(structured.result(true)?.structuredOutput).toEqual({ topics: ["A"] });
    // Chưa kết thúc lượt (bị dừng giữa chừng): chưa có kết quả.
    const unfinished = new CodexAccumulator();
    unfinished.handle({ type: "item.updated", item: { id: "m", type: "agent_message", text: "dở" } });
    expect(unfinished.result(false)).toBeUndefined();
  });

  it("phân loại lỗi và nhận ra phiên đã mất", () => {
    const run = (text: string) => ({ stderr: "Reading prompt from stdin...\n", exitCode: 1, result: { isError: true, resultText: text } });
    const limit = classifyCodexError(run("You've hit your usage limit. Upgrade to Pro, or try again in 2 hours 5 minutes."));
    expect(limit.kind).toBe("limit");
    expect(limit.message).toContain("try again in 2 hours 5 minutes");
    expect(classifyCodexError(run("unexpected status 401 Unauthorized: Your refresh token has expired.")).kind).toBe("auth");
    expect(classifyCodexError(run("Codex ran out of room in the model's context window.")).kind).toBe("too-long");
    expect(classifyCodexError({ stderr: "", exitCode: null, spawnError: "spawn ENOENT" }).kind).toBe("codex-missing");
    expect(classifyCodexError({ stderr: "Error: something odd", exitCode: 1 }).message).toContain("something odd");
    const stderr = (text: string) => ({ stderr: text, exitCode: 1 });
    expect(isMissingCodexSession(stderr("Error: thread/resume: thread/resume failed: no rollout found for thread id 019a (code -32600)"))).toBe(true);
    expect(isMissingCodexSession(stderr("Error: thread/read: thread/read failed: thread not loaded: 019a (code -32600)"))).toBe(true);
    expect(isMissingCodexSession(stderr("Reading prompt from stdin..."))).toBe(false);
  });

  it("bài báo cho Codex: chữ có mốc [Trang N] và câu giải thích thứ tự ảnh trang", () => {
    const text = codexDocumentText({
      mode: "pages",
      title: 'A "quoted" <title>',
      pages: ["Một", "", "Ba"],
      images: [
        { page: 1, path: "p1.jpg" },
        { page: 2, path: "p2.jpg" },
      ],
    });
    expect(text).toContain(`<paper title="A 'quoted' 'title'">`);
    expect(text).toContain("[Trang 1]\nMột");
    expect(text).toContain("[Trang 2]\n(Trang này không có chữ)");
    expect(text).toContain("ảnh thứ k là trang k (từ trang 1 tới trang 2); các trang sau trang 2 chỉ có phần chữ");
    const gaps = codexDocumentText({ mode: "pages", title: "T", pages: ["a", "b", "c"], images: [{ page: 1, path: "x" }, { page: 3, path: "y" }] });
    expect(gaps).toContain("lần lượt là các trang 1, 3");
    expect(codexDocumentText({ mode: "text", title: "T", pages: ["a"] })).not.toContain("ảnh");
  });

  it("lịch sử hỏi đáp gửi kèm phiên mới: lượt mới nhất được giữ, câu trả lời dài bị rút gọn", () => {
    expect(buildHistoryContext([])).toBe("");
    const items = Array.from({ length: 30 }, (_, i) => ({ request: `Câu ${i + 1}`, answer: "x".repeat(5000) }));
    const text = buildHistoryContext(items, 20_000);
    expect(text).toContain("### Hỏi: Câu 30");
    expect(text).not.toContain("### Hỏi: Câu 1\n");
    expect(text.length).toBeLessThan(22_000);
  });
});

describe("Đăng nhập, model, tính năng, môi trường của Codex", () => {
  it("chỉ đọc cách đăng nhập, không bao giờ giữ key", () => {
    expect(parseCodexLoginStatus("Logged in using ChatGPT")).toEqual({ loggedIn: true, method: "chatgpt" });
    const apiKey = parseCodexLoginStatus("Logged in using an API key - sk-proj-***ABCDE");
    expect(apiKey).toEqual({ loggedIn: true, method: "api-key" });
    expect(JSON.stringify(apiKey)).not.toContain("sk-");
    expect(parseCodexLoginStatus("Not logged in")).toEqual({ loggedIn: false });
    expect(parseCodexLoginStatus("")).toBeUndefined();
  });

  it("danh sách model: chỉ model hiện trong ô chọn của Codex, theo thứ tự của Codex; mức suy nghĩ hạ cho vừa model", () => {
    const models = parseCodexModels(MODELS_CACHE);
    expect(models.map((m) => m.slug)).toEqual(["gpt-fake-pro", "gpt-fake-mini"]);
    expect(models[1]).toEqual({
      slug: "gpt-fake-mini",
      label: "GPT-Fake-Mini",
      description: "Fast and affordable.",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    });
    expect(parseCodexModels(null)).toEqual([]);
    expect(clampCodexEffort("max", ["low", "medium", "high"])).toBe("high");
    expect(clampCodexEffort("xhigh", ["low", "medium", "high", "xhigh", "ultra"])).toBe("xhigh");
    expect(clampCodexEffort("minimal", ["low", "medium"])).toBe("low");
    expect(clampCodexEffort("low", undefined)).toBe("low");
    expect(clampCodexEffort(undefined, ["low"])).toBeUndefined();
  });

  it("tắt các công cụ không cần (chỉ tên có trong bản Codex này, chưa bị bỏ)", () => {
    const features = parseFeatureList("apps   stable   true\nbrowser_use   under development   false\ngoals  removed  false\nnoise\n");
    expect(features).toEqual([
      { name: "apps", stage: "stable", enabled: true },
      { name: "browser_use", stage: "under development", enabled: false },
      { name: "goals", stage: "removed", enabled: false },
    ]);
    expect(featuresToDisable(features)).toEqual(["browser_use", "apps"]);
  });

  it("môi trường chạy Codex bỏ API key của OpenAI (luôn dùng đăng nhập ChatGPT)", () => {
    expect(buildCodexEnv({ PATH: "x", OPENAI_API_KEY: "sk", codex_api_key: "k", ANTHROPIC_API_KEY: "a", CLAUDECODE: "1", CODEX_HOME: "h" })).toEqual({
      PATH: "x",
      CODEX_HOME: "h",
    });
  });

  it("findCodex: tìm trong extension Codex của VS Code (bản mới nhất); biến môi trường trỏ sai thì coi như không có", async () => {
    const home = join(tmp, "home");
    const platform = `${process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux"}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
    const bin = process.platform === "win32" ? "codex.exe" : "codex";
    const install = async (version: string) => {
      const dir = join(home, ".vscode", "extensions", `openai.chatgpt-${version}-win32-x64`, "bin", platform);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, bin), "");
      return join(dir, bin);
    };
    await install("26.1.5");
    const newest = await install("26.10.2");
    const saved = { codex: process.env.PAPER_READER_CODEX, path: process.env.PATH };
    delete process.env.PAPER_READER_CODEX;
    process.env.PATH = join(tmp, "empty-path");
    try {
      const found = await findCodex("", home);
      expect(found?.path).toBe(newest);
      expect(found?.source).toContain("extension Codex");
      // Đường dẫn trong Cài đặt: phải có thật.
      expect(await findCodex(join(tmp, "khong-co.exe"), home)).toBeNull();
      expect((await findCodex(newest, home))?.source).toBe("cài đặt");
      process.env.PAPER_READER_CODEX = join(tmp, "khong-co-codex.mjs");
      expect(await findCodex("", home)).toBeNull();
    } finally {
      process.env.PAPER_READER_CODEX = saved.codex;
      process.env.PATH = saved.path;
    }
  });

  it("giá trị model: codex:<tên> hợp lệ, tên hiển thị gọn; cài đặt nhận model Codex và đường dẫn codex", () => {
    expect(isValidModel("codex:gpt-6.3-astra")).toBe(true);
    expect(isValidModel("codex:")).toBe(true);
    expect(isValidModel("codex:x y")).toBe(false);
    expect(providerOf("codex:gpt-6-luna")).toBe("codex");
    expect(providerOf("claude-haiku-5-5")).toBe("claude");
    expect(shortModelName("codex:gpt-6.3-astra")).toBe("GPT-6.3-Astra");
    expect(shortModelName("codex:")).toBe("Codex");
    expect(parseTurnRequest({ kind: "summary", model: "codex:gpt-6-luna" }).model).toBe("codex:gpt-6-luna");
    expect(parseTurnRequest({ kind: "summary", model: "codex:--dangerous" }).model).toBeUndefined();
    const s = sanitizeSettings({ model: "codex:gpt-6-luna", graphModel: "codex:", codexPath: "  C:\\Tools\\codex.exe " });
    expect(s).toMatchObject({ model: "codex:gpt-6-luna", graphModel: "codex:", codexPath: "C:\\Tools\\codex.exe" });
    expect(sanitizeSettings({ model: "codex:bad model" }).model).toBe("");
  });
});

// ---------------- Hỏi đáp bằng Codex ----------------

describe("ChatService với Codex giả", () => {
  let library: Library;
  let settings: SettingsStore;
  let chat: ChatService;
  let dataDir: string;
  let paperId: string;

  beforeAll(async () => {
    dataDir = join(tmp, "chat-data");
    settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude(), locateCodex: () => findCodex() });
    paperId = (await library.addUpload(await readFile(FIXTURE_PDF), "Toy - 2026 - Sparse Gated Widgets.pdf", "")).id;
    for (const page of [1, 2, 3]) await chat.pageImages.save(paperId, page, 1200, JPEG);
  });
  beforeEach(async () => {
    await rm(process.env.FAKE_CODEX_LOG!, { force: true });
  });

  it("chọn chương trình theo model; máy chỉ có Codex thì model mặc định dùng Codex", async () => {
    const both = new AiRunner(dataDir, { locateClaude: () => findClaude(), locateCodex: () => findCodex() });
    expect(await both.resolve("")).toMatchObject({ provider: "claude", model: "" });
    expect(await both.resolve("codex:gpt-fake-pro")).toMatchObject({ provider: "codex", cliModel: "gpt-fake-pro" });
    expect((await both.resolve("codex:")).cliModel).toBeUndefined();
    const onlyCodex = new AiRunner(dataDir, { locateClaude: async () => null, locateCodex: () => findCodex() });
    expect(await onlyCodex.resolve("")).toMatchObject({ provider: "codex", model: "codex:" });
    expect((await onlyCodex.resolve("claude-haiku-5-5")).program).toBeNull();
  });

  it("lượt đầu gửi lời dặn, chữ có mốc [Trang N] và ảnh các trang; lượt sau nối tiếp phiên", async () => {
    const events: StreamEvent[] = [];
    const first = await chat.runTurn(paperId, { kind: "summary", model: "codex:gpt-fake-mini", textPages: TEXT_PAGES, pageImages: true }, (e) => events.push(e));
    expect(first).toMatchObject({ status: "done", newSession: true, docMode: "pages", model: "codex:gpt-fake-mini" });
    const markdown = renderAnswer(first.answer).markdown;
    expect(markdown).toContain("Hằng số bí mật là 42 [tr. 2]");
    expect(markdown).toContain("3 mốc trang, ảnh trang: 3");
    expect(markdown).toContain("Có lời dặn.");
    expect(markdown).not.toContain("Có lịch sử");
    expect(first.usage).toEqual({ inputTokens: 1200, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0 });
    const statuses = events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toEqual(["starting", "reading", "thinking", "writing"]);
    expect(events.some((e) => e.type === "update")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", provider: "codex" });

    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "new", model: "gpt-fake-mini", ephemeral: false, config: [], missingImages: [] });
    expect(call!.images).toHaveLength(3);
    expect(call!.args.slice(0, 3)).toEqual(["exec", "--sandbox", "read-only"]);
    expect(call!.args).toContain("--ignore-user-config");
    // Các công cụ chạy lệnh, trình duyệt, tạo ảnh... bị tắt (chỉ những tên có trong bản Codex này).
    expect(call!.disabled).toEqual(["shell_tool", "unified_exec", "browser_use", "image_generation", "apps"]);
    expect(call!.prompt.startsWith("<instructions>\n")).toBe(true);
    expect(call!.prompt).toContain(NO_TOOLS_RULE);
    expect(call!.prompt).toContain("[Trang 2]\nThe secret calibration constant");
    expect(call!.prompt).toContain("ảnh thứ k là trang k");

    const state = await chat.getState(paperId);
    expect(state).toMatchObject({ provider: "codex", docMode: "pages" });
    expect(existsSync(threadFile(state.sessionId!))).toBe(true);

    const second = await chat.runTurn(paperId, { kind: "ask", question: "Hằng số là bao nhiêu?", model: "codex:gpt-fake-mini" });
    expect(second).toMatchObject({ status: "done", model: "codex:gpt-fake-mini" });
    expect(second.newSession).toBeUndefined();
    expect(renderAnswer(second.answer).markdown).toContain("lượt 2");
    expect(second.usage?.cacheReadTokens).toBe(1000);
    const resume = (await codexCalls())[1]!;
    expect(resume).toMatchObject({ sub: "resume", sourceId: state.sessionId, images: [] });
    expect(resume.prompt).not.toContain("<instructions>");
    expect(resume.args.slice(-2)).toEqual([state.sessionId, "-"]);
    expect((await chat.getState(paperId)).sessionId).toBe(state.sessionId);
  });

  it("mức suy nghĩ trong Cài đặt được hạ về mức cao nhất model Codex hỗ trợ", async () => {
    await settings.update({ effort: "max" });
    try {
      const turn = await chat.runTurn(paperId, { kind: "ask", question: "Câu khó?", model: "codex:gpt-fake-mini" });
      expect(turn.status).toBe("done");
      expect((await codexCalls()).at(-1)?.config).toEqual(["model_reasoning_effort=high"]);
    } finally {
      await settings.update({ effort: "" });
    }
  });

  it("đổi sang Claude: phiên Claude mới đọc thẳng file PDF, kèm lịch sử hỏi đáp; phiên Codex cũ bị xóa", async () => {
    const codexSession = (await chat.getState(paperId)).sessionId!;
    const turn = await chat.runTurn(paperId, { kind: "ask", question: "Tóm lại bài nói gì?", model: "claude-haiku-5-5" });
    expect(turn).toMatchObject({ status: "done", newSession: true, docMode: "pdf", model: "claude-haiku-5-5" });
    expect(renderAnswer(turn.answer).markdown).toContain("tài liệu: base64");
    const state = await chat.getState(paperId);
    expect(state).toMatchObject({ provider: "claude", docMode: "pdf" });
    const session = JSON.parse(await readFile(join(chat.claudeCwd, "fake-sessions", `${state.sessionId}.json`), "utf8")) as { history: boolean };
    expect(session.history).toBe(true);
    expect(existsSync(threadFile(codexSession))).toBe(false);
  });

  it("đổi lại sang Codex: phiên Codex mới dùng chữ và ảnh trang đã lưu, kèm lịch sử; bản ghi phiên Claude bị xóa", async () => {
    const claudeSession = (await chat.getState(paperId)).sessionId!;
    const transcript = join(await claudeSessionDir(chat.claudeCwd), `${claudeSession}.jsonl`);
    expect(existsSync(transcript)).toBe(true);
    const turn = await chat.runTurn(paperId, { kind: "ask", question: "Còn gì nữa?", model: "codex:gpt-fake-pro" });
    expect(turn).toMatchObject({ status: "done", newSession: true, docMode: "pages", model: "codex:gpt-fake-pro" });
    const markdown = renderAnswer(turn.answer).markdown;
    expect(markdown).toContain("Có lịch sử hỏi đáp.");
    expect(markdown).toContain("Hằng số bí mật là 42");
    const call = (await codexCalls()).at(-1)!;
    expect(call).toMatchObject({ sub: "new", model: "gpt-fake-pro" });
    expect(call.images).toHaveLength(3);
    expect(call.prompt).toContain("### Hỏi: Tóm lại bài nói gì?");
    expect(existsSync(transcript)).toBe(false);
  });

  it("phiên Codex không còn: tự mở phiên mới từ chữ và ảnh đã lưu", async () => {
    const { sessionId } = await chat.getState(paperId);
    await rm(threadFile(sessionId!));
    const turn = await chat.runTurn(paperId, { kind: "ask", question: "Còn nhớ không?", model: "codex:gpt-fake-pro" });
    expect(turn).toMatchObject({ status: "done", newSession: true, docMode: "pages" });
    const calls = await codexCalls();
    expect(calls.map((c) => c.sub)).toEqual(["resume", "new"]);
    expect(calls[0]!.sourceId).toBe(sessionId);
    expect((await chat.getState(paperId)).sessionId).toBe(calls[1]!.id);
  });

  it("lỗi của Codex: hết hạn mức (giữ phiên), hết đăng nhập, model không dùng được với tài khoản ChatGPT", async () => {
    const before = (await chat.getState(paperId)).sessionId;
    const limit = await chat.runTurn(paperId, { kind: "ask", question: "FAIL_LIMIT", model: "codex:gpt-fake-pro" });
    expect(limit.error?.kind).toBe("limit");
    expect(limit.error?.message).toContain("gói ChatGPT");
    expect((await chat.getState(paperId)).sessionId).toBe(before);
    expect((await chat.runTurn(paperId, { kind: "ask", question: "FAIL_AUTH", model: "codex:gpt-fake-pro" })).error?.kind).toBe("auth");
    const model = await chat.runTurn(paperId, { kind: "ask", question: "FAIL_MODEL", model: "codex:gpt-fake-pro" });
    expect(model.error?.message).toMatch(/Model này không dùng được/);
    expect((await chat.getState(paperId)).sessionId).toBe(before);
  });

  it("dừng được câu trả lời Codex đang chạy", async () => {
    let writing!: () => void;
    const started = new Promise<void>((r) => (writing = r));
    const running = chat.runTurn(paperId, { kind: "ask", question: "SLOW please", model: "codex:gpt-fake-pro" }, (e) => {
      if (e.type === "update") writing();
    });
    await started;
    expect(chat.isBusy(paperId)).toBe(true);
    expect(chat.cancel(paperId)).toBe(true);
    const turn = await running;
    expect(turn.status).toBe("cancelled");
    expect(chat.isBusy(paperId)).toBe(false);
  });

  it("bài chưa có chữ đã lưu: báo cần chữ + ảnh các trang mà không gọi Codex; phiên mở lỗi không để lại gì", async () => {
    const otherId = (await library.addUpload(await pdfVariant("codex-no-text"), "Other - 2026 - No text yet.pdf", "")).id;
    const turn = await chat.runTurn(otherId, { kind: "summary", model: "codex:" });
    expect(turn.error).toMatchObject({ kind: "pdf" });
    expect(turn.error?.message).toContain("chữ + ảnh các trang");
    expect(await codexCalls()).toHaveLength(0);

    const failed = await chat.runTurn(otherId, { kind: "ask", question: "FAIL_LIMIT", model: "codex:", textPages: TEXT_PAGES });
    expect(failed).toMatchObject({ status: "error", docMode: "text" });
    const [call] = await codexCalls();
    // "codex:" = model mặc định của Codex: không truyền -m.
    expect(call!.model).toBeUndefined();
    expect(call!.images).toEqual([]);
    expect(existsSync(threadFile(call!.id))).toBe(false);
    expect((await chat.getState(otherId)).sessionId).toBeUndefined();
  });

  it("không tìm thấy Codex: báo lỗi riêng (codex-missing)", async () => {
    const noCodex = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude(), locateCodex: async () => null });
    const turn = await noCodex.runTurn(paperId, { kind: "ask", question: "Codex đâu?", model: "codex:gpt-fake-pro" });
    expect(turn.error).toMatchObject({ kind: "codex-missing" });
    expect(turn.error?.message).toContain("Không tìm thấy Codex");
  });

  it("bắt đầu lại: xóa phiên Codex của bài", async () => {
    const { sessionId, provider } = await chat.getState(paperId);
    expect(provider).toBe("codex");
    expect(existsSync(threadFile(sessionId!))).toBe(true);
    await chat.reset(paperId);
    expect(existsSync(threadFile(sessionId!))).toBe(false);
    expect((await chat.getState(paperId)).sessionId).toBeUndefined();
  });
});

// ---------------- Dựng đồ thị và hỏi các bài bằng Codex ----------------

describe("Đồ thị và hỏi các bài bằng Codex", () => {
  let library: Library;
  let settings: SettingsStore;
  let chat: ChatService;
  let graphs: GraphService;
  let dataDir: string;
  let paperId: string;

  beforeAll(async () => {
    dataDir = join(tmp, "graph-data");
    settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    // Chỉ dựng đồ thị khi bấm (không tự dựng sau câu trả lời đầu).
    await settings.update({ autoGraph: false });
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude(), locateCodex: () => findCodex() });
    graphs = new GraphService({ library, settings, chat });
    paperId = (await library.addUpload(await pdfVariant("codex-graph"), "Toy - 2026 - Sparse Gated Widgets.pdf", "")).id;
    for (const page of [1, 2, 3]) await chat.pageImages.save(paperId, page, 1200, JPEG);
    const turn = await chat.runTurn(paperId, { kind: "summary", model: "codex:gpt-fake-mini", textPages: TEXT_PAGES, pageImages: true });
    expect(turn.status).toBe("done");
  });
  beforeEach(async () => {
    await rm(process.env.FAKE_CODEX_LOG!, { force: true });
  });

  it("cùng model với phiên hỏi đáp: rẽ nhánh tạm (fork --ephemeral) có --output-schema, phiên gốc giữ nguyên", async () => {
    const { sessionId } = await chat.getState(paperId);
    // Giao diện dựa vào hai trường này để báo trước có dùng lại phiên hỏi đáp hay không.
    expect(await graphs.info(paperId)).toMatchObject({ hasSession: true, sessionProvider: "codex", sessionModel: "codex:gpt-fake-mini" });
    await graphs.enqueue(paperId, "pdf", "codex:gpt-fake-mini");
    await graphs.idle();
    expect(graphs.job(paperId)).toEqual({ state: "idle" });
    const graph = await graphs.get(paperId);
    expect(graph?.oneLiner).toContain("codex rẽ nhánh");
    expect(graph?.model).toBe("codex:gpt-fake-mini");
    expect(graph?.concepts.length).toBeGreaterThan(2);
    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "fork", sourceId: sessionId, ephemeral: true, model: "gpt-fake-mini", config: ["model_reasoning_effort=low"] });
    expect(call!.schema).toMatch(/schema-[0-9a-f]{10}\.json$/);
    expect(JSON.parse(await readFile(call!.schema!, "utf8"))).toEqual(GRAPH_JSON_SCHEMA);
    expect(existsSync(threadFile(sessionId!))).toBe(true);
    expect(existsSync(threadFile(call!.id))).toBe(false);
    expect((await chat.getState(paperId)).sessionId).toBe(sessionId);
  });

  it("khác model: phiên tạm gửi lời dặn, chữ và ảnh trang đã lưu", async () => {
    await graphs.enqueue(paperId, "pdf", "codex:gpt-fake-pro");
    await graphs.idle();
    expect(graphs.job(paperId)).toEqual({ state: "idle" });
    expect((await graphs.get(paperId))?.oneLiner).toContain("codex phiên mới, 3 ảnh");
    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "new", ephemeral: true, model: "gpt-fake-pro" });
    expect(call!.images).toHaveLength(3);
    expect(call!.prompt).toContain("<instructions>");
    expect(call!.prompt).toContain("[Trang 2]");
  });

  it("dựng từ ghi chú: phiên tạm, không gửi bài", async () => {
    await graphs.enqueue(paperId, "notes", "codex:gpt-fake-pro");
    await graphs.idle();
    expect(graphs.job(paperId)).toEqual({ state: "idle" });
    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "new", ephemeral: true, images: [] });
    expect(call!.prompt).toContain(GRAPH_SYSTEM_PROMPT);
    expect(call!.prompt).not.toContain("<paper");
  });

  it("máy không có Claude: model dựng đồ thị Haiku chuyển sang Codex, rẽ nhánh phiên Codex của bài", async () => {
    const onlyCodex = new ChatService({ dataDir, library, settings, locateClaude: async () => null, locateCodex: () => findCodex() });
    const fallback = new GraphService({ library, settings, chat: onlyCodex });
    await fallback.enqueue(paperId, "pdf", "claude-haiku-5-5");
    await fallback.idle();
    expect(fallback.job(paperId)).toEqual({ state: "idle" });
    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "fork", model: "gpt-fake-mini" });
  });

  it("Codex cần chữ đã lưu của bài; không có chương trình nào thì báo rõ", async () => {
    const bare = (await library.addUpload(await pdfVariant("codex-bare"), "Bare - 2026 - Untouched.pdf", "")).id;
    await graphs.enqueue(bare, "pdf", "codex:gpt-fake-pro");
    await graphs.idle();
    expect(graphs.job(bare)).toMatchObject({ state: "error", message: expect.stringContaining("Codex cần phần chữ của bài") });
    const nothing = new ChatService({ dataDir, library, settings, locateClaude: async () => null, locateCodex: async () => null });
    const none = new GraphService({ library, settings, chat: nothing });
    await none.enqueue(paperId, "pdf", "codex:gpt-fake-pro");
    await none.idle();
    expect(none.job(paperId)).toMatchObject({ state: "error", message: expect.stringContaining("Không tìm thấy Codex") });
    expect(await codexCalls()).toHaveLength(0);
  });

  it("hỏi các bài bằng Codex: nối tiếp phiên; đổi sang Claude thì mở phiên mới kèm lịch sử; bắt đầu lại xóa phiên", async () => {
    const service = new LibraryChatService({ dataDir, settings, graphs, chat });
    const first = await service.runTurn({ question: "SGW là gì?", scope: ALL, model: "codex:gpt-fake-mini" });
    expect(first).toMatchObject({ status: "done", newSession: true, model: "codex:gpt-fake-mini" });
    expect(first.papers.map((p) => p.id)).toContain(paperId);
    const [call] = await codexCalls();
    expect(call).toMatchObject({ sub: "new", images: [] });
    expect(call!.prompt).toContain("<instructions>");
    expect(call!.prompt).toContain(NO_TOOLS_RULE);
    expect(call!.prompt).toContain(`[bài ${paperId}]`);

    const second = await service.runTurn({ question: "Còn gì nữa?", scope: ALL, model: "codex:gpt-fake-mini" });
    expect(second.status).toBe("done");
    expect(second.newSession).toBeUndefined();
    expect((await codexCalls()).at(-1)).toMatchObject({ sub: "resume", sourceId: call!.id });

    // Xem trước biết lượt tới có mở phiên mới không (đổi bên thì có).
    expect((await service.preview(ALL, "SGW?", "codex:gpt-fake-mini")).followUp).toBe(true);
    expect((await service.preview(ALL, "SGW?", "claude-haiku-5-5")).followUp).toBe(false);

    const third = await service.runTurn({ question: "Tóm lại?", scope: ALL, model: "claude-haiku-5-5" });
    expect(third).toMatchObject({ status: "done", newSession: true, model: "claude-haiku-5-5" });
    const { state } = await service.info(ALL);
    expect(state.provider).toBe("claude");
    const session = JSON.parse(await readFile(join(chat.claudeCwd, "fake-sessions", `${state.sessionId}.json`), "utf8")) as { lastPrompt: string };
    expect(session.lastPrompt).toContain("Tóm lại?");
    expect(existsSync(threadFile(call!.id))).toBe(false);

    const back = await service.runTurn({ question: "Quay lại Codex", scope: ALL, model: "codex:gpt-fake-mini" });
    expect(back).toMatchObject({ status: "done", newSession: true });
    expect((await codexCalls()).at(-1)!.prompt).toContain("### Hỏi: Tóm lại?");
    const codexThread = (await service.info(ALL)).state.sessionId!;
    expect(existsSync(threadFile(codexThread))).toBe(true);
    await service.reset(ALL);
    expect(existsSync(threadFile(codexThread))).toBe(false);
  });
});

// ---------------- Trạng thái Codex qua API ----------------

describe("API trạng thái có Codex", () => {
  let server: Server;
  let app: ReturnType<typeof createApp>;
  let base: string;
  const port = 5900 + Math.floor(Math.random() * 200);

  beforeAll(async () => {
    const dataDir = join(tmp, "http-data");
    const webDir = join(tmp, "web");
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, "index.html"), "<!doctype html><title>PR</title>");
    app = createApp({ dataDir, webDir, port, defaultLibraryDir: async () => join(tmp, "http-library"), watchLibrary: false });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => {
    app.close();
    delete process.env.FAKE_CODEX_LOGIN;
    return new Promise<void>((r) => server.close(() => r()));
  });

  it("/api/status báo Codex: phiên bản, đăng nhập bằng ChatGPT, danh sách model (không lộ key)", async () => {
    const status = (await (await fetch(`${base}/api/status`)).json()) as AppStatus;
    expect(status.codex).toMatchObject({
      found: true,
      version: "codex-cli 0.0.0-fake",
      auth: { loggedIn: true, method: "chatgpt" },
      models: [
        { value: "codex:gpt-fake-pro", label: "GPT-Fake-Pro", hint: "Best." },
        { value: "codex:gpt-fake-mini", label: "GPT-Fake-Mini", hint: "Fast and affordable." },
      ],
    });
    expect(status.codex?.source).toContain("PAPER_READER_CODEX");
    expect(status.settings.codexPath).toBe("");

    process.env.FAKE_CODEX_LOGIN = "api-key";
    const refreshed = await (await fetch(`${base}/api/status?refresh=1`)).text();
    expect((JSON.parse(refreshed) as AppStatus).codex?.auth).toEqual({ loggedIn: true, method: "api-key" });
    expect(refreshed).not.toContain("sk-");
  });

  it("lưu model Codex trong Cài đặt", async () => {
    const res = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "X-Paper-Reader": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ model: "codex:gpt-fake-mini", graphModel: "codex:", codexPath: " " }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ model: "codex:gpt-fake-mini", graphModel: "codex:", codexPath: "" });
  });
});

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderAnswer } from "@paper-reader/core/citations";
import { MAX_PDF_BYTES, type StreamEvent } from "../shared/types.ts";
import { createApp } from "../server/app.ts";
import { ChatService, classifyError, guardSlashCommand, parseTurnRequest } from "../server/chat.ts";
import { buildChildEnv, claudeSessionDir, findClaude, TurnAccumulator } from "../server/claudeCli.ts";
import { type Library, parseFileName } from "../server/library.ts";
import { SettingsStore } from "../server/settings.ts";
import { writeJson } from "../server/storage.ts";
import { tempLibrary } from "./helpers.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));

let tmp: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-test-"));
  process.env.PAPER_READER_CLAUDE = FAKE_CLAUDE;
  // Thư mục cấu hình Claude Code giả: test không bao giờ đụng tới ~/.claude thật.
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude-config");
});
afterAll(async () => {
  delete process.env.PAPER_READER_CLAUDE;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  await rm(tmp, { recursive: true, force: true });
});

describe("TurnAccumulator", () => {
  it("gom stream_event thành câu trả lời kèm trích dẫn và ưu tiên message hoàn chỉnh", () => {
    const acc = new TurnAccumulator();
    const cite = { type: "page_location", cited_text: "x", start_page_number: 2, end_page_number: 3 };
    const lines = [
      { type: "system", subtype: "init", session_id: "s1", model: "claude-haiku-5-5", apiKeySource: "none" },
      { type: "stream_event", event: { type: "message_start", message: { id: "m1" } } },
      { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } },
      { type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Xin " } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "chào" } } },
      { type: "stream_event", event: { type: "content_block_start", index: 2, content_block: { type: "text", text: "", citations: [] } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: cite } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "trích" } } },
    ];
    const events = lines.flatMap((l) => acc.handle(l));
    expect(events[0]).toEqual({ type: "init", sessionId: "s1", model: "claude-haiku-5-5", apiKeySource: "none" });
    expect(events.filter((e) => e.type === "thinking")).toHaveLength(1);
    expect(events.filter((e) => e.type === "writing")).toHaveLength(1);
    expect(acc.streamedBlocks()).toEqual([
      { type: "text", text: "Xin chào" },
      { type: "text", text: "trích", citations: [cite] },
    ]);
    // Message hoàn chỉnh đến sau thì dùng làm kết quả cuối.
    acc.handle({ type: "assistant", message: { id: "m1", content: [{ type: "thinking", thinking: "" }] } });
    acc.handle({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Xin chào!" }] } });
    acc.handle({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 7 } });
    expect(acc.finalBlocks()).toEqual([{ type: "text", text: "Xin chào!" }]);
    expect(acc.result).toMatchObject({ isError: false, stopReason: "end_turn", usage: { cacheReadTokens: 7 } });
  });
});

describe("buildChildEnv", () => {
  it("bỏ biến của phiên Claude Code và API key", () => {
    const env = buildChildEnv({
      PATH: "x",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "s",
      ANTHROPIC_API_KEY: "sk",
      CLAUDE_CONFIG_DIR: "c",
    });
    expect(env).toEqual({ PATH: "x", CLAUDE_CONFIG_DIR: "c" });
  });
});

describe("classifyError", () => {
  const run = (resultText: string, stderr = "") => ({
    result: { isError: true, resultText },
    stderr,
    exitCode: 1,
  });
  it("nhận ra hết hạn mức, kèm giờ làm mới", () => {
    const e = classifyError(run("Claude AI usage limit reached|1797595200"));
    expect(e.kind).toBe("limit");
    expect(e.message).toMatch(/làm mới lúc/);
  });
  it("nhận ra lỗi đăng nhập, lỗi PDF và lỗi khác", () => {
    expect(classifyError(run("Invalid API key · Please run /login")).kind).toBe("auth");
    expect(classifyError(run("API Error: 400 The PDF specified could not be processed.")).kind).toBe("pdf");
    expect(classifyError(run("Prompt is too long")).kind).toBe("too-long");
    expect(classifyError(run("something odd")).message).toContain("something odd");
    expect(classifyError({ stderr: "", exitCode: null, spawnError: "spawn ENOENT" }).kind).toBe("claude-missing");
  });
});

describe("parseTurnRequest / guardSlashCommand", () => {
  it("kiểm tra dữ liệu đầu vào", () => {
    expect(() => parseTurnRequest({ kind: "hack" })).toThrow();
    expect(() => parseTurnRequest({ kind: "ask" })).toThrow();
    expect(() => parseTurnRequest({ kind: "explain", selection: { text: "a", page: 0 } })).toThrow();
    const req = parseTurnRequest({
      kind: "explain",
      mode: "math",
      selection: { text: " L = x ", page: 2, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.01 }, { x: "bad" }] },
    });
    expect(req).toEqual({
      kind: "explain",
      mode: "math",
      selection: { text: "L = x", page: 2, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.01 }] },
    });
  });
  it("nhận model chọn nhanh hợp lệ, bỏ giá trị lạ", () => {
    expect(parseTurnRequest({ kind: "summary", model: "claude-haiku-5-5" }).model).toBe("claude-haiku-5-5");
    expect(parseTurnRequest({ kind: "summary", model: "" }).model).toBe("");
    expect(parseTurnRequest({ kind: "summary", model: "x --tools Bash" }).model).toBeUndefined();
    expect(parseTurnRequest({ kind: "summary", model: 5 }).model).toBeUndefined();
  });
  it("không để câu hỏi bị hiểu là lệnh của Claude Code", () => {
    expect(guardSlashCommand("/help tôi")).toBe("Câu hỏi: /help tôi");
    expect(guardSlashCommand("Bình thường")).toBe("Bình thường");
  });
});

describe("Tên file thành tên bài", () => {
  it("nhận mẫu Tác giả - Năm - Tiêu đề, tên khác dùng nguyên tên", () => {
    expect(parseFileName("Pan et al. - 2027 - Uncertainty-aware deep learning.pdf")).toEqual({
      authors: "Pan et al.",
      year: "2027",
      title: "Uncertainty-aware deep learning",
    });
    expect(parseFileName("random name.pdf")).toEqual({ title: "random name" });
    expect(parseFileName("Tran2024_DigitalTwin_CNC.pdf")).toEqual({ title: "Tran2024 DigitalTwin CNC" });
  });
});

describe("ChatService với Claude Code giả lập", () => {
  let library: Library;
  let chat: ChatService;
  let paperId: string;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = join(tmp, "data");
    const settings = new SettingsStore(dataDir);
    ({ library } = await tempLibrary(dataDir, settings));
    chat = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude() });
    paperId = (await library.addUpload(await readFile(FIXTURE_PDF), "Toy - 2026 - Sparse Gated Widgets.pdf", "")).id;
  });

  it("lượt đầu gửi kèm PDF, có trích dẫn số trang; lượt sau nối tiếp phiên", async () => {
    const events: StreamEvent[] = [];
    const first = await chat.runTurn(paperId, { kind: "summary" }, (e) => events.push(e));
    expect(first.status).toBe("done");
    expect(first.newSession).toBe(true);
    expect(events.map((e) => e.type)).toContain("update");
    expect(events.at(-1)?.type).toBe("done");
    const statuses = events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toEqual(["starting", "reading", "thinking", "writing"]);
    const rendered = renderAnswer(first.answer);
    expect(rendered.markdown).toContain("tài liệu: base64");
    expect(rendered.citations[0]).toMatchObject({ startPage: 2, endPage: 2 });

    const second = await chat.runTurn(paperId, { kind: "ask", question: "/lệnh giả?" });
    expect(second.status).toBe("done");
    expect(second.newSession).toBeUndefined();
    expect(renderAnswer(second.answer).markdown).toContain("lượt 2");
    expect(renderAnswer(second.answer).markdown).toContain("Câu hỏi: /lệnh giả?");
    expect(second.usage?.cacheReadTokens).toBeGreaterThan(0);

    const state = await chat.getState(paperId);
    expect(state.turns).toHaveLength(2);
    expect(state.sessionId).toBeTruthy();
    expect(state.docMode).toBe("pdf");
  });

  it("tự mở phiên mới khi phiên cũ không còn", async () => {
    await rm(join(chat.claudeCwd, "fake-sessions"), { recursive: true, force: true });
    const turn = await chat.runTurn(paperId, { kind: "ask", question: "Còn nhớ không?" });
    expect(turn.status).toBe("done");
    expect(turn.newSession).toBe(true);
    expect(renderAnswer(turn.answer).markdown).toContain("lượt 1");
  });

  it("model chọn ở khung hỏi được dùng cho lượt đó, không có thì theo Cài đặt", async () => {
    const quick = await chat.runTurn(paperId, { kind: "ask", question: "Câu dễ", model: "claude-haiku-5-5" });
    expect(quick.status).toBe("done");
    expect(quick.model).toBe("claude-haiku-5-5");
    const settings = new SettingsStore(dataDir);
    await settings.update({ model: "claude-sonnet-5-5" });
    const viaSettings = new ChatService({ dataDir, library, settings, locateClaude: () => findClaude() });
    const normal = await viaSettings.runTurn(paperId, { kind: "ask", question: "Câu thường" });
    expect(normal.model).toBe("claude-sonnet-5-5");
    const defaultModel = await viaSettings.runTurn(paperId, { kind: "ask", question: "Mặc định", model: "" });
    expect(defaultModel.model).toBe("claude-fake-1");
    await settings.update({ model: "" });
  });

  it("báo lỗi hết hạn mức và giữ nguyên phiên", async () => {
    const before = (await chat.getState(paperId)).sessionId;
    const turn = await chat.runTurn(paperId, { kind: "ask", question: "FAIL_LIMIT" });
    expect(turn.status).toBe("error");
    expect(turn.error?.kind).toBe("limit");
    expect((await chat.getState(paperId)).sessionId).toBe(before);
  });

  it("PDF quá lớn: không gửi nguyên file (kể cả phiên PDF cũ), chạy được ở chế độ văn bản", async () => {
    const big = Buffer.concat([await readFile(FIXTURE_PDF), Buffer.alloc(MAX_PDF_BYTES + 1024, 0x20)]);
    const bigId = (await library.addUpload(big, "Big - 2026 - Huge figures.pdf", "")).id;

    const first = await chat.runTurn(bigId, { kind: "summary" });
    expect(first.status).toBe("error");
    expect(first.error?.kind).toBe("pdf");
    expect(first.error?.message).toContain("ảnh các trang");
    expect((await chat.getState(bigId)).sessionId).toBeUndefined();

    // Phiên PDF có từ trước (Claude Code đã lặng lẽ bỏ file): không hỏi tiếp trong phiên đó.
    await writeJson(library.chatPath(bigId), { version: 1, sessionId: randomUUID(), docMode: "pdf", turns: [] });
    const stale = await chat.runTurn(bigId, { kind: "ask", question: "Bài nói gì?" });
    expect(stale.error?.kind).toBe("pdf");

    const asText = await chat.runTurn(bigId, { kind: "summary", textPages: ["Trang một", "Hằng số là 42."] });
    expect(asText.status).toBe("done");
    expect(asText.newSession).toBe(true);
    expect(renderAnswer(asText.answer).markdown).toContain("tài liệu: content");
    const next = await chat.runTurn(bigId, { kind: "ask", question: "Còn gì nữa?" });
    expect(next.status).toBe("done");
    expect(next.docMode).toBe("text");
    expect(next.newSession).toBeUndefined();
  });

  it("PDF quá lớn: chữ kèm ảnh chụp các trang; ảnh được lưu để dựng lại phiên", async () => {
    const big = Buffer.concat([await readFile(FIXTURE_PDF), Buffer.alloc(MAX_PDF_BYTES + 2048, 0x20)]);
    const bigId = (await library.addUpload(big, "Big - 2026 - Figures everywhere.pdf", "")).id;
    const textPages = ["Trang một", "The secret calibration constant used in all experiments is 42."];

    const missing = await chat.runTurn(bigId, { kind: "summary", textPages, pageImages: true });
    expect(missing.status).toBe("error");
    expect(missing.error?.message).toMatch(/ảnh chụp các trang/);

    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
    await expect(chat.pageImages.save(bigId, 1, 1200, Buffer.from("not a jpeg"))).rejects.toThrow(/JPEG/);
    await expect(chat.pageImages.save(bigId, 0, 1200, jpeg)).rejects.toThrow(/trang/);
    await chat.pageImages.save(bigId, 1, 1200, jpeg);
    await chat.pageImages.save(bigId, 2, 1200, jpeg);
    expect(await chat.pageImages.list(bigId)).toEqual({ longEdge: 1200, pages: [1, 2] });

    const turn = await chat.runTurn(bigId, { kind: "summary", textPages, pageImages: true });
    expect(turn.status).toBe("done");
    expect(turn.docMode).toBe("pages");
    const rendered = renderAnswer(turn.answer, { contentBlocksArePages: true });
    expect(rendered.markdown).toContain("tài liệu: content, ảnh trang: 2");
    expect(rendered.citations[0]).toMatchObject({ startPage: 2, endPage: 2 });

    // Phiên của Claude Code mất: dựng lại từ chữ và ảnh đã lưu.
    const { sessionId } = await chat.getState(bigId);
    await rm(join(chat.claudeCwd, "fake-sessions", `${sessionId}.json`));
    const again = await chat.runTurn(bigId, { kind: "ask", question: "Hình 1 nói gì?" });
    expect(again).toMatchObject({ status: "done", newSession: true, docMode: "pages" });
    expect(renderAnswer(again.answer).markdown).toContain("ảnh trang: 2");

    // Đổi kích thước ảnh thì bộ ảnh cũ bị bỏ.
    await chat.pageImages.save(bigId, 1, 1000, jpeg);
    expect(await chat.pageImages.list(bigId)).toEqual({ longEdge: 1000, pages: [1] });
  });

  /** Tạo bản ghi phiên giả ở chỗ Claude Code thật sẽ lưu, để kiểm tra phần mềm dọn đúng file. */
  async function fakeTranscript(sessionId: string): Promise<string> {
    const dir = await claudeSessionDir(chat.claudeCwd);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${sessionId}.jsonl`);
    await writeFile(file, "{}\n");
    return file;
  }

  it("chế độ văn bản: mỗi trang là một block, trích dẫn đổi được ra số trang", async () => {
    const oldTranscript = await fakeTranscript((await chat.getState(paperId)).sessionId!);
    const other = await fakeTranscript("00000000-0000-4000-8000-000000000000");
    const turn = await chat.runTurn(paperId, {
      kind: "ask",
      question: "Hằng số?",
      textPages: ["Trang một", "The secret calibration constant used in all experiments is 42.", ""],
    });
    expect(turn.status).toBe("done");
    expect(turn.docMode).toBe("text");
    const rendered = renderAnswer(turn.answer, { contentBlocksArePages: true });
    expect(rendered.markdown).toContain("tài liệu: content");
    expect(rendered.citations[0]).toMatchObject({ startPage: 2, endPage: 2 });
    expect((await chat.getState(paperId)).docMode).toBe("text");
    // Chuyển sang phiên mới thì bản ghi phiên cũ bị xóa; bản ghi khác giữ nguyên.
    expect(existsSync(oldTranscript)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it("dừng được câu trả lời đang chạy và không cho chạy song song", async () => {
    const running = chat.runTurn(paperId, { kind: "ask", question: "SLOW please" });
    await new Promise((r) => setTimeout(r, 600));
    expect(chat.isBusy(paperId)).toBe(true);
    await expect(chat.runTurn(paperId, { kind: "summary" })).rejects.toThrow(/đang trả lời/);
    expect(chat.cancel(paperId)).toBe(true);
    const turn = await running;
    expect(turn.status).toBe("cancelled");
    expect(chat.isBusy(paperId)).toBe(false);
  });

  it("cuộc trò chuyện mới xóa lịch sử, phiên và bản ghi phiên của Claude Code", async () => {
    const transcript = await fakeTranscript((await chat.getState(paperId)).sessionId!);
    const state = await chat.reset(paperId);
    expect(state.turns).toHaveLength(0);
    expect((await chat.getState(paperId)).sessionId).toBeUndefined();
    expect(existsSync(transcript)).toBe(false);
  });

  it("phiên mới mở thất bại thì không để lại bản ghi; xóa bài thì xóa bản ghi phiên", async () => {
    const dir = await claudeSessionDir(chat.claudeCwd);
    const transcripts = async () => (existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort() : []);
    const before = await transcripts();
    const failed = await chat.runTurn(paperId, { kind: "ask", question: "FAIL_PDF" });
    expect(failed.status).toBe("error");
    expect(failed.error?.kind).toBe("pdf");
    expect((await chat.getState(paperId)).sessionId).toBeUndefined();
    expect(await transcripts()).toEqual(before);

    const ok = await chat.runTurn(paperId, { kind: "summary" });
    expect(ok.status).toBe("done");
    const sessionId = (await chat.getState(paperId)).sessionId!;
    expect(await transcripts()).toContain(`${sessionId}.jsonl`);
    await chat.discardSession(paperId);
    expect(await transcripts()).not.toContain(`${sessionId}.jsonl`);
  });
});

describe("Máy chủ HTTP", () => {
  let server: Server;
  let app: ReturnType<typeof createApp>;
  let base: string;
  let libDir: string;
  const port = 5600 + Math.floor(Math.random() * 300);

  beforeAll(async () => {
    const dataDir = join(tmp, "http-data");
    const webDir = join(tmp, "web");
    libDir = join(tmp, "http-library");
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, "index.html"), "<!doctype html><title>PR</title>");
    app = createApp({ dataDir, webDir, port, defaultLibraryDir: async () => libDir, watchLibrary: false });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => {
    app.close();
    return new Promise<void>((r) => server.close(() => r()));
  });

  const headers = { "X-Paper-Reader": "1" };

  it("chặn Host lạ, Origin lạ và POST thiếu header", async () => {
    // fetch không cho đổi header Host, nên dùng node:http.
    const rebindingStatus = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path: "/api/papers", headers: { Host: "evil.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(rebindingStatus).toBe(403);
    const crossOrigin = await fetch(`${base}/api/papers`, { headers: { Origin: "https://evil.example" } });
    expect(crossOrigin.status).toBe(403);
    const noHeader = await fetch(`${base}/api/library/setup`, { method: "POST", body: "{}" });
    expect(noHeader.status).toBe(403);
  });

  it("tạo thư viện, tải PDF lên, đọc lại, lưu và đọc chú thích", async () => {
    const before = (await (await fetch(`${base}/api/library`)).json()) as { exists: boolean; root: string };
    expect(before).toMatchObject({ exists: false, root: libDir });
    expect(existsSync(libDir)).toBe(false);
    const setup = await fetch(`${base}/api/library/setup`, { method: "POST", headers, body: "{}" });
    expect(((await setup.json()) as { exists: boolean }).exists).toBe(true);
    expect(existsSync(libDir)).toBe(true);

    const bytes = await readFile(FIXTURE_PDF);
    const up = await fetch(`${base}/api/library/upload`, {
      method: "POST",
      headers: { ...headers, "X-File-Name": encodeURIComponent("Bài báo thử.pdf") },
      body: bytes,
    });
    expect(up.status).toBe(200);
    const paper = (await up.json()) as { id: string; title: string };
    expect(paper.title).toBe("Bài báo thử");

    const pdf = await fetch(`${base}/api/papers/${paper.id}/pdf`);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).equals(bytes)).toBe(true);

    const item = {
      id: "a1",
      type: "highlight",
      page: 2,
      color: "red",
      note: "",
      text: "x",
      rects: [{ x: 0, y: 0, w: 1, h: 0.1 }],
      createdAt: "",
      updatedAt: "",
    };
    const put = await fetch(`${base}/api/papers/${paper.id}/annotations`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [item, { id: "bad", type: "evil", page: 1 }] }),
    });
    expect(await put.json()).toMatchObject({ ok: true, count: 1, reload: false });
    const got = (await (await fetch(`${base}/api/papers/${paper.id}/annotations`)).json()) as { items: unknown[] };
    expect(got.items).toEqual([item]);

    const list = (await (await fetch(`${base}/api/library`)).json()) as { papers: { id: string; annotations?: number }[] };
    expect(list.papers.find((p) => p.id === paper.id)?.annotations).toBe(1);
    expect(existsSync(join(libDir, "Bài báo thử.pdf"))).toBe(true);
  });

  it("thư mục và chuyển bài qua HTTP; sự kiện báo giao diện khi thư viện đổi", async () => {
    const json = { ...headers, "Content-Type": "application/json" };
    const controller = new AbortController();
    const events = await fetch(`${base}/api/events`, { signal: controller.signal });
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    const reader = events.body!.getReader();
    let received = "";
    const sawLibraryEvent = (async () => {
      while (!received.includes("event: library")) {
        const { value, done } = await reader.read();
        if (done) return;
        received += Buffer.from(value).toString("utf8");
      }
    })();

    const created = await fetch(`${base}/api/library/folders`, { method: "POST", headers: json, body: JSON.stringify({ parent: "", name: "Đọc sau" }) });
    expect(await created.json()).toEqual({ path: "Đọc sau" });
    await sawLibraryEvent;
    controller.abort();
    expect(received).toMatch(/event: library\ndata: \{"type":"library","rev":\d+\}/);
    expect(existsSync(join(libDir, "Đọc sau"))).toBe(true);

    const bad = await fetch(`${base}/api/library/folders`, { method: "POST", headers: json, body: JSON.stringify({ parent: "", name: "a/b" }) });
    expect(bad.status).toBe(400);
    const renamed = await fetch(`${base}/api/library/folders`, { method: "PATCH", headers: json, body: JSON.stringify({ path: "Đọc sau", name: "Ưu tiên" }) });
    expect(await renamed.json()).toEqual({ path: "Ưu tiên" });

    const library = (await (await fetch(`${base}/api/library`)).json()) as { papers: { id: string }[]; folders: string[] };
    expect(library.folders).toEqual(["Ưu tiên"]);
    const id = library.papers[0]!.id;
    const moved = await fetch(`${base}/api/papers/${id}/move`, { method: "POST", headers: json, body: JSON.stringify({ folder: "Ưu tiên" }) });
    expect(((await moved.json()) as { folder: string }).folder).toBe("Ưu tiên");
    const busy = await fetch(`${base}/api/library/folders`, { method: "DELETE", headers: json, body: JSON.stringify({ path: "Ưu tiên" }) });
    expect(busy.status).toBe(409);
    await fetch(`${base}/api/papers/${id}/move`, { method: "POST", headers: json, body: JSON.stringify({ folder: "" }) });
    const removed = await fetch(`${base}/api/library/folders`, { method: "DELETE", headers: json, body: JSON.stringify({ path: "Ưu tiên" }) });
    expect(removed.status).toBe(200);
    expect(existsSync(join(libDir, "Ưu tiên"))).toBe(false);
    // Không có hộp thoại thật trong test: thư mục lạ bị chặn trước khi mở hộp thoại.
    const outside = await fetch(`${base}/api/library/add`, { method: "POST", headers: json, body: JSON.stringify({ folder: "../.." }) });
    expect(outside.status).toBe(400);
  });

  it("từ chối file không phải PDF và đường dẫn lạ", async () => {
    const up = await fetch(`${base}/api/library/upload`, { method: "POST", headers, body: "hello" });
    expect(up.status).toBe(400);
    expect(((await up.json()) as { error: string }).error).toMatch(/không phải PDF/);
    expect((await fetch(`${base}/api/papers/..%2F..%2Fetc/pdf`)).status).toBe(404);
    expect((await fetch(`${base}/..%2F..%2Fsecret.txt`)).status).toBe(403);
    expect((await fetch(`${base}/some/route`)).status).toBe(200);
  });
});

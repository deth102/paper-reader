#!/usr/bin/env node
// Giả lập `claude -p --input-format stream-json --output-format stream-json` cho test.
// Lưu phiên trong <cwd>/fake-sessions/<id>.json để kiểm tra --resume.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (args[0] === "--version") {
  console.log("9.9.9 (Claude Code giả lập)");
  process.exit(0);
}
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro", email: "test@example.com" }));
  process.exit(0);
}

const sessionsDir = join(process.cwd(), "fake-sessions");
mkdirSync(sessionsDir, { recursive: true });
const resume = flag("--resume");
// --fork-session: đọc phiên gốc nhưng chạy dưới id mới, phiên gốc giữ nguyên.
const fork = Boolean(resume) && args.includes("--fork-session");
// --no-session-persistence: không lưu gì ra đĩa.
const persist = !args.includes("--no-session-persistence");
const sessionId = fork ? randomUUID() : (resume ?? flag("--session-id"));
const sourceFile = join(sessionsDir, `${resume ?? sessionId}.json`);
const sessionFile = join(sessionsDir, `${sessionId}.json`);
if (resume && !existsSync(sourceFile)) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(args) + "\n");
// Như Claude Code thật: ghi bản ghi phiên vào <CLAUDE_CONFIG_DIR>/projects/<cwd mã hóa>/<phiên>.jsonl
// (chỉ khi test đặt CLAUDE_CONFIG_DIR, để không bao giờ ghi vào ~/.claude thật).
if (process.env.CLAUDE_CONFIG_DIR && sessionId && persist) {
  const transcriptDir = join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(transcriptDir, { recursive: true });
  appendFileSync(join(transcriptDir, `${sessionId}.jsonl`), JSON.stringify({ args }) + "\n");
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", async () => {
  const message = JSON.parse(input.trim().split("\n")[0]);
  const content = message.message.content;
  // Câu hỏi là khối chữ cuối cùng (trước đó có thể có nhãn ảnh trang).
  const prompt = content.filter((b) => b.type === "text").at(-1)?.text ?? "";
  const doc = content.find((b) => b.type === "document");
  const images = content.filter((b) => b.type === "image" && b.source?.media_type === "image/jpeg" && b.source?.data).length;
  const session = existsSync(sourceFile) ? JSON.parse(readFileSync(sourceFile, "utf8")) : { turns: 0, docType: null };
  if (doc) {
    session.docType = doc.source.type;
    session.images = images;
    // Phiên mới mở lại (đổi model, đổi giữa Claude và Codex) có gửi kèm lịch sử hỏi đáp không.
    session.history = content.some((b) => b.type === "text" && b.text.includes("Lịch sử hỏi đáp trước đó"));
  }
  session.turns += 1;
  session.lastPrompt = prompt;
  // Hỏi các bài đã đọc (system prompt của thư viện): nhớ các bài có ghi chú đã được gửi trong phiên.
  const libraryMode = /library-/.test(flag("--system-prompt-file") ?? "");
  if (libraryMode) {
    session.lastIds = [...new Set([...prompt.matchAll(/^## \[bài (f-[a-z0-9]+)\]/gm)].map((m) => m[1]))];
    session.ids = [...new Set([...(session.ids ?? []), ...session.lastIds])];
  }
  if (persist) writeFileSync(sessionFile, JSON.stringify(session));

  const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  out({ type: "system", subtype: "init", session_id: sessionId, model: flag("--model") ?? "claude-fake-1", apiKeySource: "none", tools: [] });

  // Dựng đồ thị (--json-schema): trả đồ thị mẫu của bài báo giả trong structured_output.
  if (flag("--json-schema")) {
    const allText = content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const source = session.docType ? `tài liệu ${session.docType}` : "ghi chú";
    const graph = fakeGraph(`${source}, lượt ${session.turns}, ${fork ? "rẽ nhánh" : "phiên mới"}`);
    if (allText.includes("GRAPH_BAD_JSON")) {
      out({ type: "assistant", message: { id: "msg_graph", content: [{ type: "text", text: "Xin lỗi, tôi không làm được." }] }, session_id: sessionId });
      out({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: "Xin lỗi", session_id: sessionId, usage: { input_tokens: 5, output_tokens: 5 } });
      return;
    }
    // FAKE_CLAUDE_NO_STRUCTURED=1: như khi không có structured output, đồ thị nằm trong phần chữ.
    const inText = process.env.FAKE_CLAUDE_NO_STRUCTURED === "1";
    const text = inText ? `Đây là đồ thị:\n\`\`\`json\n${JSON.stringify(graph, null, 1)}\n\`\`\`` : "Đã trích đồ thị.";
    out({ type: "assistant", message: { id: "msg_graph", content: [{ type: "text", text }] }, session_id: sessionId });
    out({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.43 } } } });
    out({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: text, session_id: sessionId,
      usage: { input_tokens: 30, output_tokens: 400, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      ...(inText ? {} : { structured_output: graph }) });
    return;
  }

  if (prompt.includes("FAIL_LIMIT")) {
    out({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached|1797595200", session_id: sessionId });
    return;
  }
  if (prompt.includes("FAIL_PDF")) {
    out({ type: "result", subtype: "success", is_error: true, result: 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"The PDF specified could not be processed."}}', session_id: sessionId });
    return;
  }

  const slow = prompt.includes("SLOW");
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const msgId = `msg_fake_${session.turns}`;
  const pageCitation = doc?.source.type === "content"
    ? { type: "content_block_location", cited_text: "The secret calibration constant used in all experiments is 42.", document_index: 0, start_block_index: 1, end_block_index: 2 }
    : { type: "page_location", cited_text: "The secret calibration constant used in all experiments is 42.", document_index: 0, document_title: doc?.title ?? "Paper", start_page_number: 2, end_page_number: 3 };

  const blocks = libraryMode ? [{ text: libraryAnswer(session, prompt) }] : [
    { text: `### Trả lời (lượt ${session.turns}, tài liệu: ${session.docType}${session.images ? `, ảnh trang: ${session.images}` : ""})\nHằng số bí mật là ` },
    { text: "The secret calibration constant used in all experiments is 42.", citations: [pageCitation] },
    { text: ` Công thức loss: $L = \\sum_i g_i (y_i - f(x_i))^2$. Xem thêm [tr. 3].\n\n<img src=x onerror="window.__xss=1">\n\nCâu hỏi gốc: ${prompt.slice(0, 80).replace(/\n/g, " ")}` },
  ];

  out({ type: "stream_event", event: { type: "message_start", message: { id: msgId, model: "claude-fake-1", content: [] } } });
  out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } } });
  out({ type: "stream_event", event: { type: "content_block_stop", index: 0 } });
  out({ type: "assistant", message: { id: msgId, content: [{ type: "thinking", thinking: "", signature: "sig" }] }, session_id: sessionId });
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const index = i + 1;
    out({ type: "stream_event", event: { type: "content_block_start", index, content_block: b.citations ? { type: "text", text: "", citations: [] } : { type: "text", text: "" } } });
    if (b.citations) for (const c of b.citations) out({ type: "stream_event", event: { type: "content_block_delta", index, delta: { type: "citations_delta", citation: c } } });
    const pieces = b.text.match(/.{1,12}/gs) ?? [];
    for (const piece of pieces) {
      out({ type: "stream_event", event: { type: "content_block_delta", index, delta: { type: "text_delta", text: piece } } });
      if (slow) await delay(120);
    }
    out({ type: "stream_event", event: { type: "content_block_stop", index } });
    out({ type: "assistant", message: { id: msgId, content: [b.citations ? { type: "text", text: b.text, citations: b.citations } : { type: "text", text: b.text }] }, session_id: sessionId });
  }
  out({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1797595200 }, seven_day: { utilization: 0.1 } } } });
  out({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: "ok", session_id: sessionId,
    usage: { input_tokens: 10, output_tokens: 200, cache_read_input_tokens: session.turns > 1 ? 6900 : 0, cache_creation_input_tokens: session.turns > 1 ? 50 : 6900 } });
});

/** Câu trả lời của "Hỏi các bài đã đọc": nhắc tới các bài có ghi chú vừa gửi (hoặc đã gửi trước đó). */
function libraryAnswer(session, prompt) {
  const ids = session.lastIds.length ? session.lastIds : (session.ids ?? []);
  const refs = ids.slice(0, 3).map((id, i) => `[bài ${id}${i === 0 ? ", tr. 2" : ""}]`).join(" và ");
  const question = /Câu hỏi: ([^\n]*)\s*$/.exec(prompt)?.[1] ?? "";
  const catalog = prompt.includes("# Danh mục các bài đã đọc") ? ", có danh mục" : "";
  return `### Trả lời thư viện (lượt ${session.turns})\nTheo ghi chú, ${refs || "không có bài nào"} nói về SGW. Ngữ cảnh mới: ${prompt.length} ký tự${catalog}. Mã lạ: [bài f-zzzz999999].\n\nCâu hỏi gốc: ${question}`;
}

function fakeGraph(note) {
  const c = (id, label, kind, aliases, definition, pages) => ({ id, label, kind, aliases, definition, pages });
  const r = (source, relation, target, pages, confidence = "EXTRACTED", n = "") => ({ source, target, relation, note: n, pages, confidence });
  return {
    topics: ["Few-shot Learning", "Sparse Models"],
    one_liner: `SGW đạt 97.3% top-1 trên ToyBench chỉ với 50 nhãn (${note}).`,
    concepts: [
      c("few-labels", "Toy widget classification with few labels", "problem", [], "Phân loại widget khi chỉ có rất ít nhãn.", [1]),
      c("sgw", "Sparse Gated Widgets", "method", ["SGW"], "Cơ chế gating chọn ít đặc trưng, chỉ dùng mẫu sạch.", [1, 2]),
      c("l1", "L1 sparsity penalty", "concept", ["L1 term"], "Số hạng lambda·|g|_1 đẩy phần lớn gate về 0.", [2]),
      c("densenet-toy", "DenseNet-Toy", "model", [], "Baseline cần hàng nghìn nhãn, đạt 81.2%.", [1, 3]),
      c("linearprobe", "LinearProbe", "model", [], "Baseline tuyến tính, đạt 74.5%.", [3]),
      c("toybench", "ToyBench", "dataset", [], "10 lớp, 5.000 ảnh.", [3]),
      c("top1", "Top-1 accuracy", "metric", [], "Tỉ lệ dự đoán đúng nhãn đầu tiên.", [3]),
      c("result", "97.3% top-1 with 50 labels", "result", [], "Kết quả chính của SGW.", [1, 3]),
    ],
    relations: [
      r("paper", "addresses", "few-labels", [1]),
      r("paper", "proposes", "sgw", [1]),
      r("sgw", "uses", "l1", [2]),
      r("sgw", "improves_on", "densenet-toy", [3], "EXTRACTED", "97.3% so với 81.2%"),
      r("sgw", "compared_with", "linearprobe", [3]),
      r("sgw", "evaluated_on", "toybench", [3]),
      r("toybench", "measured_by", "top1", [3]),
      r("sgw", "achieves", "result", [1, 3]),
      r("sgw", "applied_to", "few-labels", [1], "INFERRED"),
    ],
    metadata: { title: "Sparse Gated Widgets for Toy Classification", authors: ["Toy, A.", "Widget, B."], year: "2026" },
  };
}

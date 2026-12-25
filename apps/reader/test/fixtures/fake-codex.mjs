#!/usr/bin/env node
/*
 * Codex giả cho kiểm thử: giả lập các lệnh Paper Reader dùng, không gọi mạng.
 *   --version · login status · features list · delete --force <id>
 *   exec [resume|fork <id> -] --json ... (tin nhắn đọc từ stdin): in JSONL như `codex exec --json` thật
 *   (thread.started, turn.started, item.*, turn.completed / error, turn.failed).
 * Phiên lưu ở $CODEX_HOME/fake-threads/<id>.json (test luôn đặt CODEX_HOME là thư mục tạm).
 * Biến môi trường:
 *   FAKE_CODEX_LOG    file JSONL ghi lại mỗi lần chạy exec (tham số, tin nhắn, ảnh nhận được).
 *   FAKE_CODEX_LOGIN  chatgpt (mặc định) | api-key | none.
 * Trong tin nhắn: FAIL_LIMIT, FAIL_AUTH, FAIL_MODEL, FAIL_LONG (giả lỗi), SLOW (trả lời chậm, để thử hủy),
 * GRAPH_BAD_JSON (dựng đồ thị mà không trả JSON).
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const home = process.env.CODEX_HOME;
if (!home) {
  process.stderr.write("fake-codex: thiếu CODEX_HOME (test phải đặt thư mục tạm)\n");
  process.exit(2);
}
const threadsDir = join(home, "fake-threads");
mkdirSync(threadsDir, { recursive: true });
const threadFile = (id) => join(threadsDir, `${id}.json`);

if (args[0] === "--version") {
  console.log("codex-cli 0.0.0-fake");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  const mode = process.env.FAKE_CODEX_LOGIN ?? "chatgpt";
  if (mode === "none") console.log("Not logged in");
  else if (mode === "api-key") console.log("Logged in using an API key - sk-proj-***FAKE1");
  else console.log("Logged in using ChatGPT");
  process.exit(0);
}
if (args[0] === "features" && args[1] === "list") {
  // Định dạng như bản thật: tên, giai đoạn (có thể hai chữ), bật/tắt.
  console.log(
    [
      "apps                              stable             true",
      "browser_use                       under development  false",
      "goals                             removed            false",
      "image_generation                  experimental       true",
      "shell_tool                        stable             true",
      "undo                              stable             false",
      "unified_exec                      stable             true",
    ].join("\n"),
  );
  process.exit(0);
}
if (args[0] === "delete") {
  const id = args.at(-1);
  if (!id || !existsSync(threadFile(id))) {
    process.stderr.write(`Error: no thread found with id ${id}\n`);
    process.exit(1);
  }
  rmSync(threadFile(id));
  console.log(`Deleted thread ${id}`);
  process.exit(0);
}
if (args[0] !== "exec") {
  process.stderr.write(`fake-codex: lệnh không hỗ trợ: ${args.join(" ")}\n`);
  process.exit(2);
}

// ---------- exec ----------
const VALUE_FLAGS = new Set(["--sandbox", "-s", "--output-schema", "-m", "--model", "-c", "--config", "--disable", "--enable", "-C", "--cd", "-o"]);
const opts = { images: [], disabled: [], config: [], positional: [] };
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith("--image=")) opts.images.push(a.slice("--image=".length));
  else if (a === "--image" || a === "-i") opts.images.push(args[++i]);
  else if (VALUE_FLAGS.has(a)) {
    const v = args[++i];
    if (a === "--output-schema") opts.schema = v;
    else if (a === "-m" || a === "--model") opts.model = v;
    else if (a === "-c" || a === "--config") opts.config.push(v);
    else if (a === "--disable") opts.disabled.push(v);
    else if (a === "--sandbox" || a === "-s") opts.sandbox = v;
  } else if (a.startsWith("-") && a !== "-") opts[a.replace(/^-+/, "")] = true;
  else opts.positional.push(a);
}
const sub = opts.positional[0] === "resume" || opts.positional[0] === "fork" ? opts.positional.shift() : "new";
const sourceId = sub === "new" ? undefined : opts.positional[0];
const ephemeral = Boolean(opts.ephemeral);

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", async () => {
  const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  process.stderr.write("Reading prompt from stdin...\n");

  const missingThread = Boolean(sourceId) && !existsSync(threadFile(sourceId));
  let thread = { turns: 0, messages: [], images: 0 };
  if (sourceId && !missingThread) thread = JSON.parse(readFileSync(threadFile(sourceId), "utf8"));
  const id = sub === "resume" ? sourceId : randomUUID();
  const missingImages = opts.images.filter((p) => !existsSync(p));
  if (sub === "new") thread.images = opts.images.length;
  thread.turns += 1;
  thread.messages.push(input);
  thread.model = opts.model ?? thread.model ?? "fake-default";
  if (process.env.FAKE_CODEX_LOG) {
    appendFileSync(
      process.env.FAKE_CODEX_LOG,
      JSON.stringify({ args, sub, sourceId, id, ephemeral, model: opts.model, config: opts.config, disabled: opts.disabled, schema: opts.schema, images: opts.images, missingImages, missingThread, prompt: input }) + "\n",
    );
  }
  // Như Codex thật: phiên không còn thì báo lỗi ở stderr (không in JSONL nào) và thoát mã 1.
  if (missingThread) {
    process.stderr.write(
      sub === "resume"
        ? `Error: thread/resume: thread/resume failed: no rollout found for thread id ${sourceId} (code -32600)\n`
        : `Error: thread/read: thread/read failed: thread not loaded: ${sourceId} (code -32600)\n`,
    );
    process.exit(1);
  }
  if (missingImages.length) {
    process.stderr.write(`Error: failed to read image ${missingImages[0]}\n`);
    process.exit(1);
  }
  if (!ephemeral) writeFileSync(threadFile(id), JSON.stringify(thread));

  out({ type: "thread.started", thread_id: id });
  out({ type: "turn.started" });

  const fail = (message) => {
    out({ type: "error", message });
    out({ type: "turn.failed", error: { message } });
    process.exit(1);
  };
  if (input.includes("FAIL_LIMIT")) fail("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again in 2 hours 5 minutes.");
  if (input.includes("FAIL_AUTH")) fail("unexpected status 401 Unauthorized: Your refresh token has expired. Please log out and sign in again.");
  if (input.includes("FAIL_MODEL")) fail(`The '${opts.model ?? "x"}' model is not supported when using Codex with a ChatGPT account.`);
  if (input.includes("FAIL_LONG")) fail("Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.");

  out({ type: "item.completed", item: { id: "item_0", type: "reasoning", text: "**Đọc bài báo**" } });

  let text;
  if (opts.schema) {
    // Dựng đồ thị (--output-schema): tin nhắn cuối là JSON theo lược đồ.
    JSON.parse(readFileSync(opts.schema, "utf8"));
    text = input.includes("GRAPH_BAD_JSON")
      ? "Xin lỗi, tôi không làm được."
      : JSON.stringify(fakeGraph(`codex ${sub === "fork" ? "rẽ nhánh" : "phiên mới"}, ${thread.images} ảnh, lượt ${thread.turns}`));
  } else {
    const all = thread.messages.join("\n");
    const knows42 = /secret calibration constant used in all experiments is 42/.test(all);
    const pageMarkers = (all.match(/\[Trang \d+\]/g) ?? []).length;
    const question = input.split("\n").filter(Boolean).at(-1) ?? "";
    text =
      `### Codex trả lời (lượt ${thread.turns}, ${pageMarkers} mốc trang, ảnh trang: ${thread.images})\n` +
      (knows42 ? "Hằng số bí mật là 42 [tr. 2]. Xem thêm (tr. 3).\n\n" : "Không thấy bài báo trong cuộc trò chuyện.\n\n") +
      (input.includes("Lịch sử hỏi đáp trước đó") ? "Có lịch sử hỏi đáp.\n\n" : "") +
      (input.includes("<instructions>") ? "Có lời dặn.\n\n" : "") +
      `Câu hỏi gốc: ${question.slice(0, 80)}`;
  }

  const slow = input.includes("SLOW");
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  out({ type: "item.started", item: { id: "item_1", type: "agent_message", text: "" } });
  const half = text.slice(0, Math.ceil(text.length / 2));
  out({ type: "item.updated", item: { id: "item_1", type: "agent_message", text: half } });
  if (slow) await delay(4000);
  out({ type: "item.completed", item: { id: "item_1", type: "agent_message", text } });
  out({
    type: "turn.completed",
    usage: { input_tokens: 1200 * thread.turns, cached_input_tokens: thread.turns > 1 ? 1000 : 0, output_tokens: 60, reasoning_output_tokens: 12 },
  });
});

function fakeGraph(note) {
  const c = (id, label, kind, aliases, definition, pages) => ({ id, label, kind, aliases, definition, pages });
  const r = (source, relation, target, pages, confidence = "EXTRACTED", n = "") => ({ source, target, relation, note: n, pages, confidence });
  return {
    topics: ["Few-shot Learning", "Sparse Models"],
    one_liner: `SGW đạt 97.3% top-1 trên ToyBench chỉ với 50 nhãn (${note}).`,
    concepts: [
      c("few-labels", "Toy widget classification with few labels", "problem", [], "Phân loại widget khi chỉ có rất ít nhãn.", [1]),
      c("sgw", "Sparse Gated Widgets", "method", ["SGW"], "Cơ chế gating chọn ít đặc trưng, chỉ dùng mẫu sạch.", [1, 2]),
      c("toybench", "ToyBench", "dataset", [], "10 lớp, 5.000 ảnh.", [3]),
      c("result", "97.3% top-1 with 50 labels", "result", [], "Kết quả chính của SGW.", [1, 3]),
    ],
    relations: [
      r("paper", "addresses", "few-labels", [1]),
      r("paper", "proposes", "sgw", [1]),
      r("sgw", "evaluated_on", "toybench", [3]),
      r("sgw", "achieves", "result", [1, 3]),
    ],
    metadata: { title: "Sparse Gated Widgets for Toy Classification", authors: ["Toy, A.", "Widget, B."], year: "2026" },
  };
}

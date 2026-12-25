// Kiểm thử bản desktop ĐÃ ĐÓNG GÓI (release/win-unpacked/Paper Reader.exe) bằng Playwright (_electron).
// Dùng Claude Code giả và Codex giả nên không tốn hạn mức. Dữ liệu, thư viện, Thùng rác, file tải xuống đều nằm trong thư mục tạm;
// không mở trình duyệt hay File Explorer (PAPER_READER_NO_EXTERNAL=1 chỉ ghi lại), không mở hộp thoại thật
// (PAPER_READER_PICK_FILE, PAPER_READER_PICK_FOLDER thay hộp thoại), không đụng Thùng rác thật (PAPER_READER_TRASH_DIR).
//
// Chạy: pnpm -F paper-reader-desktop run pack && pnpm -F paper-reader-desktop run e2e (phải có "run": thiếu nó, "pnpm pack" là lệnh tạo file .tgz có sẵn của pnpm)
// Biến môi trường: E2E_SHOTS=<thư mục lưu ảnh chụp màn hình>, E2E_KEEP=1 (giữ thư mục tạm để xem lại).
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName } from "pdf-lib";
import { _electron as electron } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(here, "..");
const readerDir = join(desktopDir, "..", "reader");
const exe = join(desktopDir, "release", "win-unpacked", "Paper Reader.exe");
const toyPdf = join(readerDir, "e2e", "fixtures", "toy-paper.pdf");
const fakeClaude = join(readerDir, "test", "fixtures", "fake-claude.mjs");
const fakeCodex = join(readerDir, "test", "fixtures", "fake-codex.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(condition, label, detail) {
  console.log(`${condition ? "  ✓" : "  ✗"} ${label}${!condition && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!condition) failures++;
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error(`Chờ quá lâu: ${label}`);
}

/** Một cổng trống (hệ điều hành chọn). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Máy chủ nhỏ chiếm một cổng: giả làm Paper Reader đang chạy (trả lời ping) hoặc chương trình khác. */
function startDummyServer(port, { paperReader }) {
  const server = createServer((req, res) => {
    if (req.url === "/api/ping" && paperReader) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ app: "paper-reader", ok: true }));
    } else if (req.url === "/" && paperReader) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><title>Máy chủ có sẵn</title><p>Bản đang chạy bằng trình duyệt</p>");
    } else {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

/** Các chú thích của Paper Reader (NM bắt đầu bằng paper-reader:) trong file PDF. */
async function ourAnnotations(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().flatMap((p) => {
    const annots = p.node.lookup(PDFName.of("Annots"));
    if (!annots) return [];
    return annots
      .asArray()
      .map((ref) => doc.context.lookup(ref))
      .filter((dict) => dict.lookup(PDFName.of("NM"))?.decodeText?.().startsWith("paper-reader:"));
  });
}

/**
 * Bôi đen một đoạn chữ trong trang đang hiện cho tới khi khung chọn màu hiện ra.
 * Thử lại vài lần: ngay sau khi đổi kích thước cửa sổ, PDF.js còn vẽ lại lớp chữ.
 */
async function selectText(page, text) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const span = page.locator('.view:not(.is-hidden) .page[data-page-number="1"] .textLayer span', { hasText: text }).first();
    await span.waitFor({ timeout: 15000 });
    await span.scrollIntoViewIfNeeded();
    await sleep(300);
    const box = await span.boundingBox();
    if (box) {
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
      try {
        await page.waitForSelector(".pr-selpop", { timeout: 3000 });
        return;
      } catch {
        // Lớp chữ vừa được vẽ lại: thử lần nữa.
      }
    }
    await page.mouse.click(5, 300);
    await sleep(800);
  }
  throw new Error(`Bôi đen “${text}” không hiện khung chọn màu`);
}

/** Bản sao của file PDF mẫu với tiêu đề khác (nội dung đầu file khác nên là một bài khác). */
async function toyVariant(path, title) {
  const doc = await PDFDocument.load(await readFile(toyPdf));
  doc.setTitle(title);
  await writeFile(path, await doc.save());
}

if (!existsSync(exe)) {
  console.error(`Chưa có bản đóng gói: ${exe}\nChạy trước: pnpm -F paper-reader-desktop run pack`);
  process.exit(1);
}

const workDir = await mkdtemp(join(tmpdir(), "paper-reader-desktop-e2e-"));
const shotsDir = process.env.E2E_SHOTS || join(workDir, "shots");
await mkdir(shotsDir, { recursive: true });
const dataDir = join(workDir, "app-data");
const libraryDir = join(workDir, "Thư viện bài báo");
const trashDir = join(workDir, "Thùng rác giả");
const saveDir = join(workDir, "Tải xuống");
const sourceDir = join(workDir, "Bài tải về");
const otherFolder = join(workDir, "Thư mục khác");
await mkdir(sourceDir, { recursive: true });
await mkdir(saveDir, { recursive: true });
await mkdir(trashDir, { recursive: true });
const sourceA = join(sourceDir, "Bài A.pdf");
const sourceB = join(sourceDir, "Bài B.pdf");
await copyFile(toyPdf, sourceA);
await toyVariant(sourceB, "Bài B");
const sourceABytes = await readFile(sourceA);
const folderName = "Digital Twin";
const folderDir = join(libraryDir, folderName);
// Thư mục Codex giả (CODEX_HOME): danh sách model như Codex thật tải về ~/.codex, phiên của Codex giả.
const codexHome = join(workDir, "codex-home");
await mkdir(codexHome, { recursive: true });
await writeFile(
  join(codexHome, "models_cache.json"),
  JSON.stringify({
    models: [{ slug: "gpt-fake-mini", display_name: "GPT-Fake-Mini", description: "Fast.", supported_reasoning_levels: [{ effort: "low" }], visibility: "list", priority: 1 }],
  }),
);

function appEnv(overrides) {
  // Không để lọt API key của OpenAI vào app thử (Codex thật dùng key đó thì bị tính tiền theo API).
  const { OPENAI_API_KEY: _openai, CODEX_API_KEY: _codexKey, ...baseEnv } = process.env;
  const env = {
    ...baseEnv,
    PAPER_READER_DATA_DIR: dataDir,
    PAPER_READER_LIBRARY_DIR: libraryDir,
    PAPER_READER_TRASH_DIR: trashDir,
    PAPER_READER_NO_EXTERNAL: "1",
    PAPER_READER_CLAUDE: fakeClaude,
    PAPER_READER_PICK_FILE: `${sourceA}|${sourceB}`,
    PAPER_READER_PICK_FOLDER: otherFolder,
    PAPER_READER_SAVE_DIR: saveDir,
    // Cấu hình Claude Code giả: không đụng tới ~/.claude thật.
    CLAUDE_CONFIG_DIR: join(workDir, "claude-config"),
    // Codex giả và thư mục Codex tạm: không bao giờ chạy Codex thật hay đọc ~/.codex.
    PAPER_READER_CODEX: fakeCodex,
    CODEX_HOME: codexHome,
    APPDATA: join(workDir, "fake-appdata"),
    // Cổng cho iPad (bước 8b) chỉ nghe ở 127.0.0.1: không mở ra mạng, Windows không hỏi tường lửa.
    PAPER_READER_REMOTE_HOST: "127.0.0.1",
    ...overrides,
  };
  // Nếu cửa sổ lệnh này đặt sẵn biến này thì Paper Reader.exe sẽ chạy như Node, không mở cửa sổ.
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

let app;
let currentPage = null;
const dummies = [];
try {
  // ---------- 1. Mở app lần đầu: tạo thư viện ----------
  console.log("1. Mở bản desktop đã đóng gói, tạo thư viện");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/`;
  const env = appEnv({ PAPER_READER_PORT: String(port) });
  app = await electron.launch({ executablePath: exe, env, timeout: 60000 });
  const page = await app.firstWindow();
  currentPage = page;
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  const shot = (name) => page.screenshot({ path: join(shotsDir, `${name}.png`) });
  const api = async (path) => (await fetch(`${base}api/${path}`)).json();
  const send = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const res = await fetch(path, {
          method,
          headers: { "x-paper-reader": "1", "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return res.status;
      },
      { method, path, body },
    );
  await page.waitForSelector(".setup-card", { timeout: 30000 });
  const info = await app.evaluate(({ app: electronApp }) => ({
    packaged: electronApp.isPackaged,
    name: electronApp.getName(),
    userData: electronApp.getPath("userData"),
    backend: globalThis.__paperReaderTest?.backend,
  }));
  check(info.packaged && info.name === "Paper Reader", "Chạy bản đã đóng gói, tên Paper Reader", info);
  check(info.backend?.own === true && info.backend.url === base, "Máy chủ đọc báo chạy ngay trong app, ở cổng đã chọn", info.backend);
  check(page.url().startsWith(base), "Cửa sổ mở giao diện của máy chủ trong app", page.url());
  check(info.userData === join(dataDir, "desktop"), "Dữ liệu riêng của Electron nằm chung chỗ với dữ liệu Paper Reader", info.userData);
  check((await page.title()).includes("Paper Reader"), "Tiêu đề cửa sổ", await page.title());
  const status = await api("status");
  check(status.claude?.found === true && status.filePicker === true, "Tìm thấy Claude Code, có hộp thoại chọn file", { claude: status.claude, filePicker: status.filePicker });
  const before = await api("library");
  check(before.exists === false && before.root === libraryDir && !existsSync(libraryDir), "Chưa tạo thư mục thư viện trước khi bấm nút", before);
  await shot("desktop-1-setup");
  await page.locator(".setup-actions .btn.is-primary").click();
  await page.waitForSelector(".lib .list .empty", { timeout: 15000 });
  check(existsSync(libraryDir) && statSync(libraryDir).isDirectory(), "Bấm “Tạo thư viện ở đây”: thư mục thư viện có trên đĩa");

  // ---------- 2. Tạo thư mục, thêm PDF ----------
  console.log("2. Tạo thư mục trong app, thêm PDF bằng hộp thoại");
  await page.locator(".tree-new").click();
  await page.locator(".tree-input input").fill(folderName);
  await page.keyboard.press("Enter");
  await page.locator(".tree-item", { hasText: folderName }).first().waitFor({ timeout: 10000 });
  check(existsSync(folderDir) && statSync(folderDir).isDirectory(), "Thư mục tạo trong app có trên đĩa", folderDir);
  await page.locator(".tree-item", { hasText: folderName }).first().click();
  await page.locator(".lib .btn.is-primary", { hasText: "Thêm PDF" }).first().click();
  await waitFor(async () => (await page.locator(".table-body .tr").count()) === 2, "hai bài hiện trong thư mục");
  check(existsSync(join(folderDir, "Bài A.pdf")) && existsSync(join(folderDir, "Bài B.pdf")), "Thêm PDF: file được chép vào đúng thư mục trên đĩa");
  check(existsSync(sourceA) && existsSync(sourceB), "File gốc vẫn ở chỗ cũ (chép, không chuyển)");

  // ---------- 3. Lưu file thẳng vào thư mục trên đĩa ----------
  console.log("3. Lưu PDF thẳng vào thư mục trên đĩa (như khi tải báo về)");
  await toyVariant(join(folderDir, "Bài C tải về.pdf"), "Bài C");
  await writeFile(join(folderDir, "Đang tải.pdf.crdownload"), "%PDF-1.7 dở dang");
  await waitFor(async () => (await api("library")).papers.some((p) => p.fileName === "Bài C tải về.pdf"), "bài mới tự hiện", 20000);
  await waitFor(async () => (await page.locator(".table-body .tr").count()) === 3, "bài mới hiện trong danh sách", 10000);
  const lib = await api("library");
  check(!lib.papers.some((p) => p.fileName.includes("crdownload")), "File đang tải dở (.crdownload) không thành bài");
  const idOf = (fileName) => lib.papers.find((p) => p.fileName === fileName)?.id;
  const idA = idOf("Bài A.pdf");
  const idB = idOf("Bài B.pdf");
  const idC = idOf("Bài C tải về.pdf");
  check(Boolean(idA && idB && idC) && lib.papers.every((p) => /^f-[a-z0-9]+$/.test(p.id)), "Mỗi file là một bài, có mã bài", lib.papers.map((p) => p.id));
  await shot("desktop-2-library");

  // ---------- 4. Hai tab, mỗi tab một phiên hỏi riêng; đồ thị nhỏ tự dựng ----------
  console.log("4. Mở hai bài trong hai tab, hỏi ở tab A");
  await page.locator(".table-body .tr", { hasText: "Bài A" }).dblclick();
  await page.waitForSelector('.view:not(.is-hidden) .page[data-page-number="1"] .textLayer span', { timeout: 20000 });
  await page.locator(".view:not(.is-hidden) .pr-input").fill("Hằng số hiệu chỉnh là bao nhiêu?");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".view:not(.is-hidden) .pr-turn.is-done", { timeout: 30000 });
  const answer = await page.locator(".view:not(.is-hidden) .pr-turn.is-done .pr-answer").last().innerText();
  check(answer.includes("Hằng số bí mật"), "Claude (giả) trả lời: chạy được Claude Code từ trong app", answer.slice(0, 120));
  await waitFor(async () => Boolean((await api(`papers/${idA}/graph`)).graph), "đồ thị nhỏ tự dựng", 40000);
  check(true, "Đồ thị nhỏ của bài tự dựng sau câu trả lời đầu tiên");
  const toyTitle = "Sparse Gated Widgets for Toy Classification";
  const recA = (await api("library")).papers.find((p) => p.id === idA);
  check(recA?.title === toyTitle && recA.titleSource !== "file" && recA.authors === "Toy, A. · Widget, B.", "Tên bài tự đổi theo tên trong PDF; tác giả lấy từ lượt dựng đồ thị", recA);
  // Không chờ: tên tab phải đổi ngay khi máy chủ nhận tên mới, không đợi hết loạt sự kiện hỏi đáp và dựng đồ thị.
  const tabTitle = await page.locator(".tab.is-active .tab-title").innerText();
  check(tabTitle === toyTitle, "Tab đã mang tên bài mới", tabTitle);
  await shot("desktop-3-reader");
  await page.locator(".tab.is-home").click();
  await page.locator(".table-body .tr", { hasText: "Bài B" }).dblclick();
  await page.waitForSelector('.view:not(.is-hidden) .page[data-page-number="1"] .textLayer span', { timeout: 20000 });
  check((await page.locator(".tab").count()) === 3, "Thanh tab: Thư viện + hai bài", await page.locator(".tab").count());
  check((await page.locator(".view:not(.is-hidden) .pr-turn").count()) === 0, "Tab B không có lịch sử hỏi của tab A");
  const chatA = await api(`papers/${idA}/chat`);
  const chatB = await api(`papers/${idB}/chat`);
  const turnsA = chatA.state?.turns?.length ?? -1;
  const turnsB = chatB.state?.turns?.length ?? -1;
  check(turnsA === 1 && turnsB === 0, "Mỗi bài một cuộc trò chuyện riêng (máy chủ lưu riêng từng bài)", { a: turnsA, b: turnsB });

  // ---------- 4b. Hỏi bằng Codex (giả) ở tab B ----------
  console.log("4b. Tab B: hỏi bằng Codex (giả)");
  check(
    status.codex?.found === true && status.codex.auth?.method === "chatgpt" && status.codex.models?.[0]?.value === "codex:gpt-fake-mini",
    "Tìm thấy Codex (giả), đăng nhập bằng ChatGPT, có danh sách model",
    status.codex,
  );
  const pickerB = page.locator(".view:not(.is-hidden) .pr-model-select");
  const modelBefore = await pickerB.inputValue();
  await pickerB.selectOption("codex:gpt-fake-mini");
  await page.locator(".view:not(.is-hidden) .pr-input").fill("Hằng số hiệu chỉnh là bao nhiêu?");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".view:not(.is-hidden) .pr-turn.is-done", { timeout: 40000 });
  const codexAnswer = await page.locator(".view:not(.is-hidden) .pr-turn.is-done .pr-answer").last().innerText();
  check(
    codexAnswer.includes("Codex trả lời") && codexAnswer.includes("ảnh trang: 3") && codexAnswer.includes("Hằng số bí mật"),
    "Codex (giả) trả lời từ chữ + ảnh chụp các trang: chạy được Codex từ trong app",
    codexAnswer.slice(0, 160),
  );
  await waitFor(async () => Boolean((await api(`papers/${idB}/graph`)).graph), "đồ thị nhỏ của bài B", 40000);
  const graphB = (await api(`papers/${idB}/graph`)).graph;
  check(graphB.model === "claude-haiku-5-5", "Hỏi bằng Codex, đồ thị nhỏ vẫn dựng bằng model trong Cài đặt (Haiku 5.5)", graphB.model);
  await pickerB.selectOption(modelBefore);
  await shot("desktop-3b-codex");

  // ---------- 5. Màn hình Đồ thị ----------
  console.log("5. Màn hình Đồ thị");
  await page.locator(".rail-btn[aria-label='Đồ thị']").click();
  await page.waitForSelector(".graph-canvas", { timeout: 10000 });
  const view = await api("graph/view?scope=all");
  check(view.papers === 3 && view.papersWithGraph >= 1 && view.nodes.length > 3, "Đồ thị của cả thư viện có bài và khái niệm", { papers: view.papers, withGraph: view.papersWithGraph, nodes: view.nodes?.length });
  await sleep(2500);
  await shot("desktop-4-graph");

  // ---------- 6. Link ra ngoài, mở thư mục, lưu file ----------
  console.log("6. Link ra ngoài, mở thư mục, lưu file");
  const externalLog = () => app.evaluate(() => globalThis.__paperReaderTest.externalLog);
  await page.evaluate(() => window.open("https://example.com/paper", "_blank"));
  await waitFor(async () => (await externalLog()).some((e) => e.target === "https://example.com/paper"), "mở link ngoài");
  check(app.windows().length === 1, "Link ngoài mở bằng trình duyệt, không mở cửa sổ mới trong app");
  await page.evaluate(() => {
    location.href = "https://example.org/elsewhere";
  });
  await waitFor(async () => (await externalLog()).some((e) => e.target === "https://example.org/elsewhere"), "chặn điều hướng");
  await sleep(300);
  check(page.url().startsWith(base), "Không cho cửa sổ app rời khỏi giao diện Paper Reader", page.url());
  check((await send("POST", `/api/papers/${idA}/reveal`)) === 200, "API mở thư mục chứa file PDF");
  check((await send("POST", "/api/library/reveal", { folder: folderName })) === 200, "API mở thư mục trong thư viện");
  const log = await externalLog();
  check(log.some((e) => e.kind === "file" && e.target === join(folderDir, "Bài A.pdf")), "Mở File Explorer chọn sẵn file PDF (qua Electron)", log);
  check(log.some((e) => e.kind === "folder" && e.target === folderDir), "Mở thư mục của thư viện (qua Electron)", log);
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["# Ghi chú\nxin chào"], { type: "text/markdown" }));
    a.download = "Ghi chú thử.md";
    document.body.append(a);
    a.click();
    a.remove();
  });
  const saved = join(saveDir, "Ghi chú thử.md");
  await waitFor(async () => existsSync(saved) && (await readFile(saved, "utf8")).includes("xin chào"), "lưu file tải xuống");
  check(true, "Xuất file (tải xuống) được lưu thành file trên máy");

  // ---------- 7. Link paper-reader:// khi app đang mở ----------
  console.log("7. Link paper-reader:// khi app đang mở");
  const second = spawn(exe, [`paper-reader://open/${idA}?page=2`], { env, stdio: "ignore" });
  const secondExit = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), 20000);
    second.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  check(secondExit === 0, "Lần mở thứ hai tự thoát, chuyển link cho cửa sổ đang mở", secondExit);
  await page.waitForFunction((id) => location.hash.startsWith(`#/paper/${id}`), idA, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector(".view:not(.is-hidden) .page-input")?.value === "2", null, { timeout: 15000 });
  check(app.windows().length === 1 && (await page.locator(".tab").count()) === 3, "Mở đúng bài (tab đã có), tới đúng trang, trong cửa sổ đang có");

  // ---------- 8. Chuyển bài, xóa bài ----------
  console.log("8. Chuyển bài sang thư mục khác, xóa bài");
  check((await send("POST", `/api/papers/${idB}/move`, { folder: "" })) === 200, "API chuyển bài B ra ngoài thư mục");
  check(existsSync(join(libraryDir, "Bài B.pdf")) && !existsSync(join(folderDir, "Bài B.pdf")), "File của bài B được chuyển theo trên đĩa");
  check((await send("DELETE", `/api/papers/${idC}`)) === 200, "API xóa bài C");
  const trashed = await readdir(trashDir, { recursive: true });
  check(!existsSync(join(folderDir, "Bài C tải về.pdf")) && trashed.some((f) => String(f).endsWith(".pdf")), "Xóa bài: file vào Thùng rác (giả), không mất hẳn", trashed);
  await waitFor(async () => !(await api("library")).papers.some((p) => p.id === idC), "bài C biến khỏi thư viện");

  // ---------- 8b. Dùng trên iPad: cổng riêng, ghép nối bằng mã ----------
  console.log("8b. Dùng trên iPad: bật cổng riêng, ghép nối bằng mã, đọc thư viện qua cổng đó");
  const remotePort = await freePort();
  const remoteBase = `http://127.0.0.1:${remotePort}`;
  check((await send("PUT", "/api/remote", { enabled: true, port: remotePort })) === 200, "Bật “Dùng trên iPad” trong bản desktop");
  const remote = await api("remote");
  check(
    remote.listening && /^\d{6}$/.test(remote.code ?? "") && remote.urls.some((u) => u.url === remoteBase),
    "Cổng cho iPad mở (khi chạy thử chỉ ở 127.0.0.1), có mã ghép nối 6 số",
    { listening: remote.listening, urls: remote.urls },
  );
  check((await fetch(`${remoteBase}/api/library`)).status === 401, "Chưa ghép nối: cổng iPad trả 401");
  const pairRes = await fetch(`${remoteBase}/api/pair`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Paper-Reader": "1",
      "User-Agent": "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    },
    body: JSON.stringify({ code: remote.code, touch: true }),
  });
  const deviceCookie = (pairRes.headers.get("set-cookie") ?? "").split(";")[0];
  check(pairRes.status === 200 && deviceCookie.startsWith("pr_device="), "Ghép nối bằng mã: nhận cookie thiết bị", pairRes.status);
  const viaRemote = (path, init = {}) =>
    fetch(`${remoteBase}/api/${path}`, { ...init, headers: { Cookie: deviceCookie, "X-Paper-Reader": "1", "Content-Type": "application/json", ...init.headers } });
  const remoteLib = await (await viaRemote("library")).json();
  check(remoteLib.papers?.length === (await api("library")).papers.length, "Qua cổng iPad: đọc được thư viện của máy tính", remoteLib.papers?.length);
  const remoteStatus = await (await viaRemote("status")).json();
  check(
    remoteStatus.remote === true && remoteStatus.filePicker === false && remoteStatus.dataDir === "",
    "Qua cổng iPad: không có hộp thoại chọn file, không thấy đường dẫn trên máy tính",
    { remote: remoteStatus.remote, filePicker: remoteStatus.filePicker, dataDir: remoteStatus.dataDir },
  );
  check((await viaRemote("library/reveal", { method: "POST", body: "{}" })).status === 403, "Qua cổng iPad: không mở được File Explorer của máy tính (403)");
  const devices = (await api("remote")).devices.map((d) => d.name);
  check(devices.length === 1 && devices[0].startsWith("iPad"), "Máy tính thấy iPad trong danh sách máy đã ghép nối", devices);

  // ---------- 8c. Giao diện và ngôn ngữ ----------
  console.log("8c. Giao diện: theme Tối và tiếng Anh cho cả cửa sổ và menu");
  const shell = () =>
    app.evaluate(({ BrowserWindow, Menu, nativeTheme }) => ({
      source: nativeTheme.themeSource,
      dark: nativeTheme.shouldUseDarkColors,
      background: BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
      menu: Menu.getApplicationMenu()?.items.map((item) => item.label) ?? [],
      view: Menu.getApplicationMenu()?.items[2]?.submenu?.items.map((item) => item.label).filter(Boolean) ?? [],
    }));
  const pageLook = () => page.evaluate(() => `${document.documentElement.lang}/${document.documentElement.dataset.theme}`).catch(() => "");
  const lightShell = await shell();
  check(
    lightShell.source === "light" && lightShell.background === "#ffffff" && lightShell.menu.join() === "Tệp,Sửa,Xem,Trợ giúp",
    "Mặc định: theme Sáng, nền cửa sổ trắng, menu tiếng Việt",
    lightShell,
  );
  check((await send("PUT", "/api/settings", { uiLanguage: "en", theme: "dark" })) === 200, "Chọn English và theme Tối trong Cài đặt");
  await waitFor(async () => {
    const now = await shell();
    return now.source === "dark" && now.menu.join() === "File,Edit,View,Help";
  }, "menu tiếng Anh, theme Tối", 10000);
  const darkShell = await shell();
  check(darkShell.dark && darkShell.background === "#1b1a18", "Theme Tối: thanh tiêu đề, menu, thanh cuộn tối theo (nativeTheme), nền cửa sổ tối", darkShell);
  check(darkShell.view.includes("Reload") && darkShell.view.includes("Full screen"), "Menu bằng tiếng Anh, cả các mục con", darkShell.view);
  await waitFor(async () => (await pageLook()) === "en/dark", "cửa sổ tải lại bằng tiếng Anh, theme Tối", 20000);
  await page.locator(".rail-btn[aria-label='Reading']").waitFor({ timeout: 10000 });
  check(true, "Cửa sổ tự tải lại: giao diện tiếng Anh, theme Tối");
  await sleep(500);
  await shot("desktop-dark-en");
  check((await send("PUT", "/api/settings", { uiLanguage: "vi", theme: "light" })) === 200, "Đổi lại Tiếng Việt, theme Sáng");
  await waitFor(async () => {
    const now = await shell();
    return now.source === "light" && now.background === "#ffffff" && now.menu.join() === "Tệp,Sửa,Xem,Trợ giúp";
  }, "menu tiếng Việt, theme Sáng", 10000);
  await waitFor(async () => (await pageLook()) === "vi/light", "cửa sổ về tiếng Việt, theme Sáng", 20000);
  await page.locator(".rail-btn[aria-label='Đọc báo']").waitFor({ timeout: 10000 });
  check(true, "Đổi lại: menu, cửa sổ về tiếng Việt, theme Sáng");

  // ---------- 9. Thoát app: ghi nốt chú thích vào PDF, nhớ kích thước cửa sổ ----------
  console.log("9. Thoát app ngay sau khi bôi màu");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.unmaximize();
    win.setBounds({ x: 60, y: 40, width: 1100, height: 760 });
  });
  await sleep(1000);
  await selectText(page, "SGW reaches");
  await page.locator(".pr-selpop .pr-color-dot").nth(1).click();
  // Đợi máy chủ nhận chú thích (chưa kịp ghi vào file), rồi thoát ngay.
  await waitFor(async () => (await api(`papers/${idA}/annotations`)).items?.length === 1, "máy chủ nhận chú thích", 10000);
  const embedBefore = (await api(`papers/${idA}/embed`)).state;
  check(pageErrors.length === 0, "Không có lỗi JavaScript trên trang", pageErrors);
  check(consoleErrors.length === 0, "Không có lỗi trong console", consoleErrors);
  await app.close();
  app = null;
  check(await fetch(`${remoteBase}/api/ping`).then(() => false, () => true), "Thoát app: cổng cho iPad đóng theo");
  const libraryCopy = join(folderDir, "Bài A.pdf");
  const annots = await ourAnnotations(await readFile(libraryCopy));
  check(annots.length === 1, `Thoát app: chú thích được ghi nốt vào file PDF trong thư viện (lúc thoát: ${embedBefore})`, annots.length);
  const fileStart = (await readFile(libraryCopy)).subarray(0, sourceABytes.length);
  check(Buffer.from(fileStart).equals(sourceABytes), "Phần gốc của file PDF giữ nguyên từng byte");
  check((await readFile(sourceA)).equals(sourceABytes), "File gốc ngoài thư viện không bị đụng tới");
  const winState = JSON.parse(await readFile(join(dataDir, "desktop", "window-state.json"), "utf8"));
  check(winState.width === 1100 && winState.height === 760, "Nhớ kích thước cửa sổ cho lần mở sau", winState);

  // ---------- 10. Mở lại: đúng kích thước cũ, thư viện và tab còn nguyên ----------
  console.log("10. Mở lại app");
  app = await electron.launch({ executablePath: exe, env, timeout: 60000 });
  const page2 = await app.firstWindow();
  currentPage = page2;
  await page2.waitForSelector(".tab", { timeout: 30000 });
  await waitFor(async () => (await page2.locator(".tab").count()) === 3, "tab được mở lại", 15000);
  check(true, "Các tab bài báo được mở lại như lần trước");
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  check(bounds.width === 1100 && bounds.height === 760, "Cửa sổ mở lại đúng kích thước lần trước", bounds);
  const after = await (await fetch(`${base}api/library`)).json();
  check(after.papers.length === 2 && after.papers.some((p) => p.id === idA && p.folder === folderName), "Thư viện còn nguyên: bài, thư mục", after.papers.map((p) => [p.fileName, p.folder]));
  const remoteAgain = await (await fetch(`${base}api/remote`)).json();
  check(remoteAgain.enabled && remoteAgain.listening, "Mở lại app: cổng cho iPad tự mở lại (đã bật từ lần trước)", { enabled: remoteAgain.enabled, listening: remoteAgain.listening });
  check((await viaRemote("library")).status === 200, "iPad đã ghép nối vẫn vào được, không phải nhập mã lại");
  const offStatus = await page2.evaluate(
    async () => (await fetch("/api/remote", { method: "PUT", headers: { "x-paper-reader": "1", "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) })).status,
  );
  check(offStatus === 200 && (await fetch(`${remoteBase}/api/ping`).then(() => false, () => true)), "Tắt “Dùng trên iPad”: cổng cho iPad đóng");
  await app.close();
  app = null;

  // ---------- 11. Bản chạy bằng trình duyệt đang mở: dùng chung máy chủ ----------
  console.log("11. Cổng đang có Paper Reader (bản trình duyệt) hoặc chương trình khác");
  const sharedPort = await freePort();
  dummies.push(await startDummyServer(sharedPort, { paperReader: true }));
  app = await electron.launch({ executablePath: exe, env: appEnv({ PAPER_READER_PORT: String(sharedPort) }), timeout: 60000 });
  const page3 = await app.firstWindow();
  await page3.waitForLoadState("domcontentloaded");
  await waitFor(async () => (await page3.title()) === "Máy chủ có sẵn", "mở máy chủ có sẵn");
  const shared = await app.evaluate(() => globalThis.__paperReaderTest.backend);
  check(shared?.own === false && shared.url === `http://127.0.0.1:${sharedPort}/`, "Bản trình duyệt đang chạy: dùng chung máy chủ đó, không chạy máy chủ thứ hai", shared);
  await app.close();
  app = null;

  const busyPort = await freePort();
  dummies.push(await startDummyServer(busyPort, { paperReader: false }));
  app = await electron.launch({ executablePath: exe, env: appEnv({ PAPER_READER_PORT: String(busyPort) }), timeout: 60000 });
  const page4 = await app.firstWindow();
  await page4.waitForSelector(".tab.is-home", { timeout: 30000 });
  const own = await app.evaluate(() => globalThis.__paperReaderTest.backend);
  check(own?.own === true && !own.url.includes(`:${busyPort}/`), "Cổng bị chương trình khác dùng: tự chọn cổng khác", own);
  await app.close();
  app = null;
} catch (error) {
  failures++;
  console.error("LỖI:", error);
  await currentPage?.screenshot({ path: join(shotsDir, "desktop-failure.png") }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  for (const d of dummies) d.close();
  await sleep(500);
  if (!process.env.E2E_KEEP) await rm(workDir, { recursive: true, force: true }).catch(() => {});
}

console.log(failures ? `\n${failures} kiểm tra KHÔNG đạt.` : "\nTất cả kiểm tra đều đạt.");
if (process.env.E2E_SHOTS) console.log(`Ảnh chụp màn hình: ${shotsDir}`);
if (process.env.E2E_KEEP) console.log(`Thư mục tạm: ${workDir}`);
process.exit(failures ? 1 : 0);

// Kiểm thử toàn bộ ứng dụng trong trình duyệt Edge thật (playwright-core, channel "msedge").
// Dùng Claude Code giả (test/fixtures/fake-claude.mjs) và Codex giả (test/fixtures/fake-codex.mjs) nên không tốn
// hạn mức gói Claude hay gói ChatGPT, và không đụng tới ~/.claude, ~/.codex thật.
// Mọi thứ nằm trong một thư mục tạm: dữ liệu app, thư mục thư viện, Thùng rác giả (PAPER_READER_TRASH_DIR),
// hộp thoại chọn file giả (PAPER_READER_PICK_FILE); không mở File Explorer hay trình duyệt khác (PAPER_READER_NO_EXTERNAL).
//
// Chạy: pnpm -F paper-reader-app build && pnpm -F paper-reader-app e2e
// Biến môi trường: E2E_SHOTS=<thư mục lưu ảnh chụp màn hình>, E2E_HEADED=1 để xem trình duyệt, E2E_KEEP=1 giữ thư mục tạm.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..");
const toyPdf = join(here, "fixtures", "toy-paper.pdf");
const fakeClaude = join(appDir, "test", "fixtures", "fake-claude.mjs");
const fakeCodex = join(appDir, "test", "fixtures", "fake-codex.mjs");
const port = 5300 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const TOY_TITLE = "Sparse Gated Widgets for Toy Classification";
/** Phần trang đang hiện (tab đang mở); các tab khác vẫn nằm trong trang nhưng bị ẩn. */
const V = ".view:not(.is-hidden)";

let failures = 0;
function check(condition, label, detail) {
  console.log(`${condition ? "  ✓" : "  ✗"} ${label}${!condition && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!condition) failures++;
}

/** Một cổng trống do hệ điều hành chọn (dải cổng tạm, không trùng các cổng trình duyệt chặn như 6667). */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`Chờ quá lâu: ${label}`);
}

/** Bản sao của bài mẫu với một dòng tên to ở đầu trang 1 (đoán tên ra khác nhau); `fillerMB` làm file nặng lên. */
async function variant(path, title, fillerMB = 0) {
  const doc = await PDFDocument.load(await readFile(toyPdf));
  doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.getPage(0).drawText(title, { x: 60, y: 806, size: 20, font });
  if (fillerMB) {
    const filler = doc.context.register(doc.context.stream(new Uint8Array(fillerMB * 1024 * 1024).fill(32), {}));
    doc.getPage(0).node.set(PDFName.of("PieceInfo"), filler);
  }
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

/** Mã các chú thích Paper Reader (NM bắt đầu bằng paper-reader:) trong một file PDF, theo trang. */
async function ourAnnotations(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => {
    const annots = p.node.lookup(PDFName.of("Annots"));
    if (!annots) return [];
    return annots
      .asArray()
      .map((ref) => doc.context.lookup(ref))
      .filter((dict) => dict.lookup(PDFName.of("NM"))?.decodeText?.().startsWith("paper-reader:"))
      .map((dict) => ({ subtype: String(dict.get(PDFName.of("Subtype"))), hasAppearance: !!dict.get(PDFName.of("AP")) }));
  });
}
const sameStart = (bytes, prefix) => bytes.length >= prefix.length && Buffer.from(bytes.subarray(0, prefix.length)).equals(Buffer.from(prefix));

// ---------- Thư mục tạm ----------
const workDir = await mkdtemp(join(tmpdir(), "paper-reader-e2e-"));
const shotsDir = process.env.E2E_SHOTS || join(workDir, "shots");
await mkdir(shotsDir, { recursive: true });
const appData = join(workDir, "app-data");
const libraryDir = join(workDir, "Thư viện bài báo");
const trashDir = join(workDir, "Thùng rác giả");
const sourceDir = join(workDir, "Bài tải về");
await mkdir(sourceDir, { recursive: true });
await mkdir(trashDir, { recursive: true });
const sourceA = join(sourceDir, "Bài A.pdf");
const sourceB = join(sourceDir, "Bài B.pdf");
const sourceD = join(sourceDir, "Bài D kéo thả.pdf");
await copyFile(toyPdf, sourceA);
await variant(sourceB, "Widget Variant B");
await variant(sourceD, "Widget Variant D");
const toyBytes = await readFile(toyPdf);
// Thư mục Codex giả (CODEX_HOME): danh sách model như Codex thật tải về ~/.codex, phiên của Codex giả.
const codexHome = join(workDir, "codex-home");
await mkdir(codexHome, { recursive: true });
await writeFile(
  join(codexHome, "models_cache.json"),
  JSON.stringify({
    fetched_at: "2026-12-20T00:00:00Z",
    models: [
      {
        slug: "gpt-fake-mini",
        display_name: "GPT-Fake-Mini",
        description: "Fast and affordable.",
        default_reasoning_level: "low",
        supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
        visibility: "list",
        priority: 1,
      },
      { slug: "gpt-fake-pro", display_name: "GPT-Fake-Pro", description: "Best.", supported_reasoning_levels: [{ effort: "medium" }], visibility: "list", priority: 2 },
    ],
  }),
);
const codexLog = join(workDir, "fake-codex.log");
const codexCalls = async () =>
  existsSync(codexLog)
    ? (await readFile(codexLog, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const folderName = "Digital Twin";
const folderDir = join(libraryDir, folderName);
const subName = "Mô phỏng";
const subDir = join(folderDir, subName);

// Không để lọt API key của OpenAI vào máy chủ thử (Codex giả không cần, Codex thật thì sẽ bị tính tiền theo API).
const { OPENAI_API_KEY: _openai, CODEX_API_KEY: _codexKey, ...baseEnv } = process.env;
const server = spawn(process.execPath, [join(appDir, "server", "main.ts"), "--no-open", "--port", String(port)], {
  cwd: appDir,
  env: {
    ...baseEnv,
    PAPER_READER_DATA_DIR: appData,
    PAPER_READER_LIBRARY_DIR: libraryDir,
    PAPER_READER_TRASH_DIR: trashDir,
    PAPER_READER_CLAUDE: fakeClaude,
    PAPER_READER_NO_OPEN: "1",
    PAPER_READER_NO_EXTERNAL: "1",
    PAPER_READER_PICK_FILE: `${sourceA}|${sourceB}`,
    // Cấu hình Claude Code giả: không đụng tới ~/.claude thật.
    CLAUDE_CONFIG_DIR: join(workDir, "claude-config"),
    // Codex giả và thư mục Codex tạm: không bao giờ chạy Codex thật hay đọc ~/.codex.
    PAPER_READER_CODEX: fakeCodex,
    CODEX_HOME: codexHome,
    FAKE_CODEX_LOG: codexLog,
    APPDATA: join(workDir, "fake-appdata"),
    // Cổng cho iPad (mục 18) chỉ nghe ở 127.0.0.1: không mở ra mạng, Windows không hỏi tường lửa.
    PAPER_READER_REMOTE_HOST: "127.0.0.1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));

let browser;
let page;
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    try {
      up = (await fetch(`${base}/api/ping`)).ok;
    } catch {
      await sleep(100);
    }
  }
  if (!up) throw new Error("Máy chủ không khởi động được.");

  browser = await chromium.launch({ channel: "msedge", headless: !process.env.E2E_HEADED });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: "vi-VN" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const dialogs = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  const failedRequests = [];
  page.on("response", (r) => r.status() >= 400 && failedRequests.push(`${r.status()} ${r.request().method()} ${r.url().replace(base, "")}`));
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });

  const shot = (name) => page.screenshot({ path: join(shotsDir, `${name}.png`) });
  const api = async (path) => (await fetch(`${base}/api/${path}`)).json();
  const post = async (path, body) =>
    (await fetch(`${base}/api/${path}`, { method: "POST", headers: { "x-paper-reader": "1", "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) })).json();
  const put = async (path, body) =>
    (await fetch(`${base}/api/${path}`, { method: "PUT", headers: { "x-paper-reader": "1", "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) })).json();
  /** Chờ một điều kiện trên trang; thử lại cả khi trang đang tải lại (đổi ngôn ngữ thì trang tải lại). */
  const until = (target, fn, label, timeoutMs = 20000) => waitFor(() => target.evaluate(fn), label, timeoutMs);
  const blur = () => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const rowOf = (id) => `.table-body .tr[data-id="${id}"]`;
  const tabOf = (id) => `.tab[data-id="${id}"]`;
  const tree = (name) => page.locator(`${V} .tree-item`, { hasText: name }).first();
  const menuItem = (name) => page.locator(".menu [role=menuitem]", { hasText: name }).first();
  const doneTurns = () => page.locator(`${V} .pr-chat .pr-turn.is-done`).count();
  const annCount = async () => Number(/(\d+)/.exec(await page.locator(`${V} .sidebar-tabs button`).nth(1).innerText())?.[1] ?? -1);
  const saveState = () => page.locator(`${V} .save-state`).innerText();
  const waitText = () => page.waitForSelector(`${V} .page[data-page-number="1"] .textLayer span`, { timeout: 30000 });
  /** Số dòng mà các nút trên thanh công cụ của tab đang mở chiếm. */
  const toolbarRows = () =>
    page.evaluate(() => {
      const visible = [...document.querySelectorAll(".view:not(.is-hidden) .toolbar > *")].filter((el) => el.getBoundingClientRect().width > 0);
      return new Set(visible.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2))).size;
    });
  async function embedSettled(id) {
    for (let i = 0; i < 200; i++) {
      const status = await api(`papers/${id}/embed`);
      if (status.state !== "pending") return status;
      await sleep(100);
    }
    throw new Error("Ghi chú thích vào file PDF quá lâu.");
  }
  /** Bôi đen một dòng chữ trên trang bằng chuột thật (thử lại nếu lớp chữ đang được vẽ lại). */
  async function selectText(pageNumber, needle) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const span = page.locator(`${V} .page[data-page-number="${pageNumber}"] .textLayer span`, { hasText: needle }).first();
      await span.waitFor({ timeout: 15000 });
      await span.scrollIntoViewIfNeeded();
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
          // Thử lại.
        }
      }
      await sleep(600);
    }
    throw new Error(`Bôi đen “${needle}” không hiện khung chọn màu`);
  }
  /** Một điểm nhìn thấy được trên trang (fx: 0..1 theo chiều ngang; offsetY: px tính từ mép trên phần nhìn thấy). */
  async function visiblePoint(pageNumber, fx, offsetY) {
    const pageBox = await page.locator(`${V} .page[data-page-number="${pageNumber}"]`).boundingBox();
    const viewerBox = await page.locator(`${V} .viewer-container`).boundingBox();
    const top = Math.max(pageBox.y, viewerBox.y);
    return { x: pageBox.x + pageBox.width * fx, y: top + offsetY };
  }
  async function exportMenu(item) {
    await page.locator(`${V} .toolbar [aria-label="Xuất và tùy chọn file"]`).click();
    await menuItem(item).click();
  }

  // ---------- 1. Lần đầu mở app ----------
  console.log("1. Lần đầu mở: chọn nơi cất thư viện");
  await page.goto(`${base}/`);
  await page.waitForSelector(".setup-card", { timeout: 15000 });
  check((await page.locator(".setup-path code").innerText()).trim() === libraryDir, "Đề xuất thư mục thư viện", await page.locator(".setup-path code").innerText());
  check(!existsSync(libraryDir), "Chưa tạo thư mục nào trước khi bấm nút");
  const railLabels = await page.locator(".rail .rail-btn").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  check(railLabels.join("|") === "Đọc báo|Đồ thị|Cài đặt", "Cột icon sát trái: Đọc báo, Đồ thị (Cài đặt ở chân cột)", railLabels);
  await shot("01-setup");
  await page.locator(".setup-actions .btn.is-primary").click();
  await page.waitForSelector(`${V} .lib .list .empty`, { timeout: 15000 });
  check(isDir(libraryDir), "Bấm “Tạo thư viện ở đây”: thư mục thư viện có trên đĩa");

  // ---------- 2. Thư mục ----------
  console.log("2. Thư mục: tạo, thư mục con, tạo trong File Explorer, đổi tên, xóa");
  await page.locator(".tree-new").click();
  await page.locator(".tree-input input").fill("CON");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".tree-input-error", { timeout: 5000 });
  check(!existsSync(join(libraryDir, "CON")), "Tên dành riêng của Windows (CON): báo lỗi ngay, không tạo", await page.locator(".tree-input-error").innerText());
  await page.locator(".tree-input input").fill(folderName);
  await page.keyboard.press("Enter");
  await tree(folderName).waitFor({ timeout: 10000 });
  check(isDir(folderDir), "Tạo thư mục trong app: thư mục có trên đĩa");
  await tree(folderName).click({ button: "right" });
  await menuItem("Thư mục con mới").click();
  await page.locator(".tree-input input").fill(subName);
  await page.keyboard.press("Enter");
  await waitFor(async () => isDir(subDir) && (await tree(subName).isVisible()), "thư mục con");
  check(true, "Tạo thư mục con: có trên đĩa và hiện trong cây");
  await mkdir(join(libraryDir, "Học máy"));
  await tree("Học máy").waitFor({ timeout: 20000 });
  check(true, "Thư mục tạo trong File Explorer tự hiện trong app");
  await tree("Học máy").click({ button: "right" });
  await menuItem("Đổi tên").click();
  await page.locator(".tree-input input").fill("Machine Learning");
  await page.keyboard.press("Enter");
  await waitFor(async () => isDir(join(libraryDir, "Machine Learning")) && !existsSync(join(libraryDir, "Học máy")), "đổi tên thư mục trên đĩa");
  check(true, "Đổi tên thư mục trong app: thư mục trên đĩa đổi theo");
  await tree("Machine Learning").click({ button: "right" });
  await menuItem("Xóa thư mục").click();
  await page.locator(".tree-confirm .confirm").getByRole("button", { name: "Xóa", exact: true }).click();
  await waitFor(async () => !existsSync(join(libraryDir, "Machine Learning")) && !(await tree("Machine Learning").isVisible()), "xóa thư mục trống");
  check(true, "Xóa thư mục trống (xác nhận ngay tại chỗ): thư mục trên đĩa bị xóa");

  // ---------- 3. Thêm PDF ----------
  console.log("3. Thêm PDF: hộp thoại chọn file (giả lập) và kéo thả");
  await tree(folderName).click();
  check((await page.locator(`${V} .list-head h1`).innerText()).includes(folderName), "Chọn thư mục: danh sách bên phải là của thư mục đó");
  await page.locator(`${V} .lib .btn.is-primary`, { hasText: "Thêm PDF" }).click();
  await waitFor(async () => (await page.locator(".table-body .tr").count()) === 2, "hai bài trong thư mục");
  check(existsSync(join(folderDir, "Bài A.pdf")) && existsSync(join(folderDir, "Bài B.pdf")), "Thêm PDF: chép vào đúng thư mục trên đĩa");
  check(existsSync(sourceA) && existsSync(sourceB), "File gốc vẫn ở chỗ cũ (chép, không chuyển)");
  await page.evaluate(
    ({ bytes, name }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
      const target = document.querySelector(".view:not(.is-hidden) .lib .list");
      for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    { bytes: [...(await readFile(sourceD))], name: "Bài D kéo thả.pdf" },
  );
  await waitFor(async () => existsSync(join(folderDir, "Bài D kéo thả.pdf")) && (await page.locator(".table-body .tr").count()) === 3, "file kéo thả");
  check(true, "Kéo thả file PDF vào danh sách: chép vào thư mục đang xem");

  // ---------- 4. Lưu file thẳng vào thư mục trên đĩa ----------
  console.log("4. Lưu PDF thẳng vào thư mục trên đĩa (như khi tải báo về)");
  await variant(join(folderDir, "Bài C tải về.pdf"), "Widget Variant C");
  await writeFile(join(folderDir, "Đang tải.pdf.crdownload"), "%PDF-1.7 dở dang");
  await copyFile(toyPdf, join(libraryDir, "Bản sao Bài A.pdf"));
  await waitFor(async () => (await api("library")).papers.length === 5, "bài mới tự hiện", 20000);
  await waitFor(async () => (await page.locator(".table-body .tr").count()) === 4, "bài mới hiện trong danh sách", 10000);
  let lib = await api("library");
  const idOf = (name) => lib.papers.find((p) => p.fileName === name)?.id;
  const idA = idOf("Bài A.pdf");
  const idB = idOf("Bài B.pdf");
  const idC = idOf("Bài C tải về.pdf");
  const idD = idOf("Bài D kéo thả.pdf");
  const idDup = idOf("Bản sao Bài A.pdf");
  const ids = [idA, idB, idC, idD, idDup];
  check(!lib.papers.some((p) => p.fileName.includes("crdownload")), "File đang tải dở (.crdownload) không thành bài");
  check(new Set(ids).size === 5 && ids.every((id) => /^f-[a-z0-9]+$/.test(id ?? "")), "Mỗi file là một bài, kể cả bản sao trùng nội dung", ids);
  await tree("Chưa xếp thư mục").click();
  check((await page.locator(".table-body .tr").count()) === 1 && (await page.locator(rowOf(idDup)).count()) === 1, "File lưu ở thư mục gốc nằm trong “Chưa xếp thư mục”");
  await tree(folderName).click();
  await page.locator(rowOf(idA)).click();
  await page.waitForSelector(`${V} .preview .pv-title`);
  check((await page.locator(`${V} .preview .pv-file`).innerText()).includes("Bài A.pdf"), "Chọn bài: khung bên phải hiện thông tin bài");
  await shot("02-library");

  // ---------- 5. Đọc bài A trong tab, hỏi Claude ----------
  console.log("5. Bài A: mở trong tab, bôi màu, hỏi Claude, đồ thị nhỏ tự dựng");
  await page.locator(rowOf(idA)).dblclick();
  await waitText();
  check((await page.locator(".tab").count()) === 2 && page.url().endsWith(`#/paper/${idA}`), "Bài mở trong tab riêng (Thư viện + bài)", page.url());
  await waitFor(async () => (await page.locator(`${tabOf(idA)} .tab-title`).innerText()) === TOY_TITLE, "tên tab theo tên trong PDF", 5000);
  check(true, "Tên bài tự đoán từ dòng chữ lớn nhất ở trang đầu, tab đổi ngay");

  await selectText(1, "SGW reaches");
  await shot("03-selection-popup");
  await page.locator(".pr-selpop .pr-color-dot").nth(1).click();
  await page.waitForSelector(`${V} .page[data-page-number="1"] .pr-hl-rect`);
  check((await annCount()) === 1, "Bôi màu: thêm 1 chú thích", await annCount());

  await selectText(1, "Sparse Gated Widgets");
  await page.locator(".pr-selpop").getByRole("button", { name: "Giải thích", exact: true }).click();
  await page.waitForSelector(`${V} .pr-turn.is-done .pr-cite`, { timeout: 20000 });
  const chips = await page.locator(`${V} .pr-turn.is-done .pr-cite`).evaluateAll((els) => els.map((e) => e.dataset.page));
  check(chips.includes("2"), "Chip trích dẫn trang 2 (từ citation của Claude)", chips);
  check(chips.includes("3"), "Chip [tr. 3] viết trong câu trả lời", chips);
  check((await page.locator(`${V} .pr-turn.is-done .katex`).count()) > 0, "Công thức LaTeX hiển thị bằng KaTeX");
  check(await page.evaluate(() => window.__xss === undefined), "Mã độc <img onerror> trong câu trả lời không chạy");
  check((await page.locator(`${V} .pr-answer img`).count()) === 0, "Không chèn thẻ <img> lạ vào câu trả lời");
  const badge = await page.locator(`${V} .pr-chat-status`).innerText();
  check(badge.includes("42%"), "Hiện mức dùng hạn mức 5 giờ", badge);
  await shot("04-explain");

  await page.locator(`${V} .pr-turn.is-done .pr-cite[data-page="2"]`).first().click();
  await page.waitForSelector(`${V} .page[data-page-number="2"] .pr-flash`, { timeout: 8000 });
  check((await page.locator(`${V} .page-input`).inputValue()) === "2", "Bấm chip nhảy tới trang 2");
  await page.waitForSelector(`${V} .pr-flash`, { state: "detached", timeout: 8000 });
  check(true, "Vùng nhấp nháy tự tắt sau vài giây");
  await page.locator(`${V} .pr-turn-footer .link`, { hasText: "Lưu vào ghi chú" }).first().click();
  await waitFor(async () => (await annCount()) === 2, "lưu câu trả lời thành chú thích");
  check(true, "Lưu câu trả lời thành chú thích (bôi màu + ghi chú)");

  await waitFor(async () => Boolean((await api(`papers/${idA}/graph`)).graph), "đồ thị nhỏ tự dựng", 30000);
  const graphA = (await api(`papers/${idA}/graph`)).graph;
  check(graphA.source === "pdf" && graphA.model === "claude-haiku-5-5", "Đồ thị nhỏ tự dựng sau câu trả lời đầu tiên, bằng Haiku 5.5", { source: graphA.source, model: graphA.model });
  await waitFor(async () => /\d/.test(await page.locator(`${V} .sidebar-tabs button`).nth(2).innerText()), "số khái niệm trên tab Đồ thị");
  const recA = (await api("library")).papers.find((p) => p.id === idA);
  check(recA.title === TOY_TITLE && recA.authors === "Toy, A. · Widget, B." && recA.year === "2026", "Tác giả, năm lấy từ lượt dựng đồ thị", recA);

  await page.locator(`${V} .pr-chat-toolbar .btn.is-primary`).click();
  await waitFor(async () => (await doneTurns()) >= 2, "tóm tắt", 20000);
  await page.locator(`${V} .pr-input`).fill("Hằng số hiệu chỉnh là bao nhiêu?");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 3, "câu hỏi tiếp", 20000);
  const lastAnswer = await page.locator(`${V} .pr-chat .pr-turn`).last().innerText();
  check(lastAnswer.includes("lượt 3"), "Lượt hỏi thứ 3 nối tiếp cùng phiên Claude (--resume)", lastAnswer.slice(0, 120));
  check(lastAnswer.includes("tài liệu: base64"), "Bài báo được gửi dạng PDF (Claude đọc cả hình, bảng)");

  await page.locator(`${V} .sidebar-tabs button`).nth(2).click();
  await page.waitForSelector(`${V} .gp-mini svg circle`, { timeout: 10000 });
  check((await page.locator(`${V} .gp-concept`).count()) === graphA.concepts.length, "Tab Đồ thị: đồ thị nhỏ và danh sách khái niệm", await page.locator(`${V} .gp-concept`).count());
  await page.locator(`${V} .gp-topic-input`).fill("Digital Twin");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await api(`papers/${idA}/graph`)).graph.userTopics?.includes("Digital Twin"), "lưu chủ đề");
  check(true, "Thêm chủ đề bằng tay được lưu");
  await shot("05-paper-graph");
  await page.locator(`${V} .sidebar-tabs button`).nth(0).click();

  // ---------- 6. Ghi chú, ô chữ, vẽ tay, tẩy ----------
  console.log("6. Ghi chú dán, ô chữ, vẽ tay, tẩy");
  await page.locator(`${V} .page[data-page-number="2"]`).scrollIntoViewIfNeeded();
  await blur();
  await page.keyboard.press("n");
  check((await page.locator(`${V} .reader.tool-note`).count()) === 1, "Phím N chọn công cụ ghi chú");
  let pt = await visiblePoint(2, 0.82, 50);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector(".pr-annpop textarea");
  await page.keyboard.type("Ghi chú thử: kiểm tra lại hằng số 42");
  await page.keyboard.press("Escape");
  await page.waitForSelector(`${V} .page[data-page-number="2"] .pr-note`);
  check((await annCount()) === 3, "Thêm ghi chú dán", await annCount());
  const annotationsFile = join(appData, "papers", idA, "annotations.json");
  await waitFor(async () => JSON.parse(await readFile(annotationsFile, "utf8")).items.some((a) => a.type === "note" && a.note === "Ghi chú thử: kiểm tra lại hằng số 42"), "lưu ghi chú");
  check(true, "Nội dung ghi chú được lưu đủ, không mất ký tự");

  await blur();
  await page.keyboard.press("t");
  pt = await visiblePoint(2, 0.5, 140);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector(`${V} .pr-textbox.is-editing .pr-tb-text`);
  await page.keyboard.type("Ô chữ tiếng Việt: ý chính");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => [...document.querySelectorAll(".view:not(.is-hidden) .pr-textbox")].some((e) => e.textContent.includes("ý chính")));
  check((await annCount()) === 4, "Thêm ô chữ có dấu tiếng Việt", await annCount());

  await blur();
  await page.locator(`${V} .toolbar .color-dot[aria-label="Màu xanh dương"]`).click();
  await page.keyboard.press("d");
  pt = await visiblePoint(2, 0.15, 240);
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pt.x + i * 14, pt.y + Math.sin(i) * 12, { steps: 2 });
  await page.mouse.up();
  await page.waitForSelector(`${V} .page[data-page-number="2"] .pr-ink-path:not(.is-drawing)`);
  check((await annCount()) === 5, "Thêm nét vẽ tay", await annCount());
  await shot("06-tools");
  await page.keyboard.press("e");
  await page.mouse.click(pt.x + 5 * 14, pt.y + Math.sin(5) * 12);
  await page.waitForFunction(() => !document.querySelector('.view:not(.is-hidden) .page[data-page-number="2"] .pr-ink-path'));
  check((await annCount()) === 4, "Tẩy xóa nét vẽ", await annCount());
  await page.keyboard.press("Control+z");
  await page.waitForSelector(`${V} .page[data-page-number="2"] .pr-ink-path`);
  check((await annCount()) === 5, "Ctrl+Z khôi phục nét vẽ", await annCount());
  await page.keyboard.press("v");

  // ---------- 7. Danh sách chú thích ----------
  console.log("7. Danh sách chú thích");
  await page.locator(`${V} .sidebar-tabs button`).nth(1).click();
  check((await page.locator(`${V} .pr-ann`).count()) === 5, "Danh sách có 5 chú thích");
  await page.locator(`${V} .pr-color-filter [aria-label="Lọc màu xanh dương"]`).click();
  check((await page.locator(`${V} .pr-ann`).count()) === 1, "Lọc theo màu", await page.locator(`${V} .pr-ann`).count());
  await page.locator(`${V} .pr-color-filter .link`).click();
  await page.locator(`${V} .pr-anns .pr-search`).fill("42");
  check((await page.locator(`${V} .pr-ann`).count()) === 2, "Tìm trong chú thích", await page.locator(`${V} .pr-ann`).count());
  await shot("07-annotations");
  await page.locator(`${V} .pr-ask-ai`).click();
  await page.waitForSelector(`${V} .pr-chat .pr-draft`);
  await page.locator(`${V} .pr-send`).click();
  await waitFor(async () => (await doneTurns()) >= 4, "hỏi về các chú thích", 20000);
  check((await page.locator(`${V} .pr-chat .pr-turn`).last().innerText()).includes("2 chú thích"), "Hỏi AI về các chú thích đã lọc");
  await page.locator(`${V} .sidebar-tabs button`).nth(1).click();
  await page.locator(`${V} .pr-anns .pr-search`).fill("");
  await page.locator(`${V} .sidebar-tabs button`).nth(0).click();

  // ---------- 8. Xuất file, chú thích nằm trong chính file PDF ----------
  console.log("8. Xuất file; chú thích ghi vào chính file PDF trong thư viện");
  const [pdfDownload] = await Promise.all([page.waitForEvent("download"), exportMenu("Bản sao PDF kèm chú thích")]);
  const exportedPath = join(workDir, "exported.pdf");
  await pdfDownload.saveAs(exportedPath);
  const exported = await PDFDocument.load(await readFile(exportedPath));
  const subtypes = exported.getPages().map((p) => {
    const annots = p.node.Annots();
    if (!annots) return [];
    return annots.asArray().map((ref) => String(exported.context.lookup(ref).get(PDFName.of("Subtype"))));
  });
  check(subtypes[0]?.filter((s) => s === "/Highlight").length === 2, "PDF xuất ra: 2 vùng bôi màu ở trang 1", subtypes);
  check(["/Text", "/FreeText", "/Ink"].every((s) => subtypes[1]?.includes(s)), "PDF xuất ra: ghi chú, ô chữ, nét vẽ ở trang 2", subtypes);

  const fileA = join(folderDir, "Bài A.pdf");
  const embedA = await embedSettled(idA);
  check(embedA.state === "synced" && embedA.count === 5, "Ghi 5 chú thích vào file PDF trong thư viện", embedA);
  const bytesA = await readFile(fileA);
  const oursA = await ourAnnotations(bytesA);
  check(sameStart(bytesA, toyBytes), "Phần đầu file giữ nguyên từng byte (chỉ nối thêm phần cập nhật)");
  check(oursA.flat().length === 5, "File PDF chứa đủ 5 chú thích Paper Reader", oursA);
  check(oursA[1]?.some((a) => a.subtype === "/FreeText" && a.hasAppearance), "Ô chữ trong file có ảnh vẽ sẵn (hiện đúng tiếng Việt ở trình đọc khác)", oursA);
  check(sha256(await readFile(join(appData, "papers", idA, "original.pdf"))) === sha256(toyBytes), "Có bản sao lưu file gốc trước lần ghi đầu");
  check(sha256(Buffer.from(await (await fetch(`${base}/api/papers/${idA}/pdf`)).arrayBuffer())) === sha256(toyBytes), "Giao diện nhận bản PDF không có chú thích Paper Reader (không vẽ trùng)");
  await waitFor(async () => (await saveState()).includes("Đã lưu vào PDF"), "thanh công cụ báo đã lưu vào PDF");
  check(true, "Thanh công cụ báo đã lưu vào file PDF");

  const [mdDownload] = await Promise.all([page.waitForEvent("download"), exportMenu("Markdown: kèm toàn bộ hỏi đáp")]);
  const mdPath = join(workDir, "exported.md");
  await mdDownload.saveAs(mdPath);
  const md = await readFile(mdPath, "utf8");
  check(md.includes("SGW reaches") && md.includes("Ô chữ tiếng Việt") && md.includes("Hằng số hiệu chỉnh"), "Markdown có chú thích và hỏi đáp");

  await exportMenu("Gỡ chú thích khỏi file PDF");
  await page.locator(`${V} .reader-confirm .confirm`).getByRole("button", { name: "Gỡ khỏi file" }).click();
  await waitFor(async () => sha256(await readFile(fileA)) === sha256(toyBytes), "gỡ chú thích khỏi file", 15000);
  check(true, "Gỡ chú thích: file trong thư viện trở về đúng từng byte như gốc");
  check((await annCount()) === 5, "Chú thích vẫn còn trong Paper Reader sau khi gỡ khỏi file");
  await exportMenu("Ghi chú thích vào file PDF này");
  await waitFor(async () => (await ourAnnotations(await readFile(fileA))).flat().length === 5, "ghi lại chú thích vào file", 15000);
  check(true, "Bật lại: chú thích được ghi lại vào file");

  // ---------- 9. Tab thứ hai ----------
  console.log("9. Tab thứ hai: mỗi tab một phiên hỏi riêng");
  await page.locator(".tab.is-home").click();
  await page.locator(rowOf(idB)).dblclick();
  await waitText();
  check((await page.locator(".tab").count()) === 3, "Thanh tab: Thư viện + hai bài");
  check((await page.locator(`${V} .pr-chat .pr-turn`).count()) === 0, "Tab B không có lịch sử hỏi của tab A");
  await waitFor(async () => (await page.locator(`${tabOf(idB)} .tab-title`).innerText()) === "Widget Variant B", "tên tab B", 5000);
  check(true, "Mỗi bài một tên đoán riêng (bài B: “Widget Variant B”)");
  await page.locator(`${V} .pr-input`).fill("Câu đang gõ dở ở tab B");
  await page.locator(`${tabOf(idA)} .tab-main`).click();
  await waitFor(async () => (await doneTurns()) === 4, "lịch sử tab A", 5000);
  check(page.url().endsWith(`#/paper/${idA}`), "Chuyển về tab A: lịch sử của A còn nguyên");
  await page.locator(`${tabOf(idB)} .tab-main`).click();
  check((await page.locator(`${V} .pr-input`).inputValue()) === "Câu đang gõ dở ở tab B", "Chuyển tab không mất câu đang gõ");
  const chatA = (await api(`papers/${idA}/chat`)).state;
  const chatB = (await api(`papers/${idB}/chat`)).state;
  check(chatA.turns.length === 4 && chatB.turns.length === 0 && chatA.sessionId !== chatB.sessionId, "Máy chủ lưu riêng cuộc trò chuyện của từng bài", { a: chatA.turns.length, b: chatB.turns.length });
  await page.locator(tabOf(idB)).click({ button: "middle" });
  await waitFor(async () => (await page.locator(".tab").count()) === 2, "đóng tab bằng chuột giữa");
  check(page.url().endsWith(`#/paper/${idA}`), "Bấm chuột giữa để đóng tab; tab bên cạnh được mở");

  // ---------- 10. Tải lại trang ----------
  console.log("10. Tải lại trang: tab, chú thích, hỏi đáp còn nguyên");
  await page.reload();
  await waitText();
  check((await page.locator(".tab").count()) === 2 && page.url().endsWith(`#/paper/${idA}`), "Tab đang mở được mở lại");
  await waitFor(async () => (await annCount()) === 5, "chú thích sau khi tải lại", 10000);
  check(true, "Chú thích còn nguyên");
  await waitFor(async () => (await doneTurns()) === 4, "lịch sử hỏi đáp sau khi tải lại", 10000);
  check(true, "Lịch sử hỏi đáp còn nguyên");

  // ---------- 11. Cài đặt ----------
  console.log("11. Cài đặt");
  await page.locator(".rail-btn[aria-label='Cài đặt']").click();
  await page.waitForSelector(".settings .claude-status.is-ok");
  check((await page.locator(".settings .claude-status").innerText()).includes("9.9.9"), "Tìm thấy Claude Code (giả lập) và hiện phiên bản");
  await page.waitForSelector(".settings .codex-status.is-ok");
  const codexBox = await page.locator(".settings .codex-status").innerText();
  check(codexBox.includes("0.0.0-fake") && codexBox.includes("tài khoản ChatGPT"), "Tìm thấy Codex (giả lập): phiên bản, đăng nhập bằng ChatGPT", codexBox);
  const codexOptions = await page.locator("#set-model optgroup[label='Codex · gói ChatGPT'] option").evaluateAll((els) => els.map((e) => e.value));
  check(codexOptions.join() === "codex:gpt-fake-mini,codex:gpt-fake-pro,codex:", "Ô chọn model có nhóm Codex · gói ChatGPT, model lấy từ Codex trên máy", codexOptions);
  check((await page.locator("#set-graph-model option[value='']").count()) === 1, "Ô model dựng đồ thị không lặp lựa chọn mặc định");
  await shot("08a-settings-programs");
  check(!(await page.locator("body").innerText()).includes("test@example.com"), "Không hiện email tài khoản");
  check((await page.locator(".settings .set-path code").innerText()).trim() === libraryDir, "Hiện thư mục thư viện đang dùng");
  check(await page.locator("#set-autograph").isChecked(), "Mặc định bật tự dựng đồ thị nhỏ");
  check((await page.locator("#set-graph-model").inputValue()) === "claude-haiku-5-5", "Model dựng đồ thị mặc định là Haiku 5.5");
  check(await page.locator("#set-embed").isChecked(), "Mặc định bật ghi chú thích vào chính file PDF");
  await page.locator("#set-model").selectOption("claude-haiku-5-5");
  await page.locator("#set-summary").selectOption("detailed");
  await page.locator("label.toggle[for='set-autograph']").click();
  const settingsFile = join(appData, "settings.json");
  await waitFor(async () => {
    const s = JSON.parse(await readFile(settingsFile, "utf8"));
    return s.model === "claude-haiku-5-5" && s.summaryDetail === "detailed" && s.autoGraph === false;
  }, "lưu cài đặt");
  check(true, "Đổi model, độ dài bản tóm tắt, tắt tự dựng đồ thị: tự lưu ngay");
  await shot("08-settings");

  // ---------- 12. Báo lỗi hạn mức, đổi model ở khung hỏi ----------
  console.log("12. Bài C: báo lỗi hết hạn mức, đổi model ngay ở khung hỏi");
  await page.locator(".rail-btn[aria-label='Đọc báo']").click();
  await page.locator(".tab.is-home").click();
  await page.locator(rowOf(idC)).dblclick();
  await waitText();
  await page.locator(`${V} .pr-input`).fill("FAIL_LIMIT");
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${V} .pr-turn.is-error .pr-error`, { timeout: 20000 });
  const errText = await page.locator(`${V} .pr-turn.is-error .pr-error`).innerText();
  check(/hạn mức/i.test(errText), "Báo lỗi hết hạn mức bằng tiếng Việt", errText);
  check((await page.locator(`${V} .pr-turn.is-error`).getByRole("button", { name: "Mở cài đặt" }).count()) === 1, "Có nút mở cài đặt khi lỗi hạn mức");
  await page.locator(`${V} .pr-input`).fill("Câu hỏi bình thường");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 1, "câu trả lời", 20000);
  check(/haiku/i.test(await page.locator(`${V} .pr-turn.is-done .pr-meta`).last().innerText()), "Lượt hỏi dùng model đã chọn trong Cài đặt", await page.locator(`${V} .pr-turn.is-done .pr-meta`).last().innerText());
  check((await toolbarRows()) === 1, "Thanh công cụ nằm gọn trên một dòng");
  const picker = page.locator(`${V} .pr-model-select`);
  check((await picker.inputValue()) === "claude-haiku-5-5", "Ô chọn model ở khung hỏi theo Cài đặt", await picker.inputValue());
  await picker.selectOption("claude-sonnet-5-5");
  await page.waitForSelector(`${V} .pr-model-note`);
  check(/Sonnet 5\.5.*đọc lại cả bài/.test(await page.locator(`${V} .pr-model-note`).innerText()), "Đổi model giữa chừng: báo lượt tới phải đọc lại bài", await page.locator(`${V} .pr-model-note`).innerText());
  await page.locator(`${V} .pr-input`).fill("Câu hỏi bằng Sonnet");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 2, "câu trả lời bằng Sonnet", 20000);
  check(/sonnet/i.test(await page.locator(`${V} .pr-turn.is-done .pr-meta`).last().innerText()), "Lượt hỏi dùng model vừa chọn ở khung hỏi");
  check(JSON.parse(await readFile(settingsFile, "utf8")).model === "claude-sonnet-5-5", "Model chọn nhanh được nhớ cho lần sau");
  check((await page.locator(`${V} .pr-model-note`).count()) === 0, "Hết báo đọc lại bài sau khi đã hỏi bằng model mới");
  await shot("09-error-model");
  await page.locator(`${V} .pr-chat-toolbar .btn`, { hasText: "Cuộc trò chuyện mới" }).click();
  await page.locator(`${V} .pr-chat-confirm .confirm`).getByRole("button", { name: "Bắt đầu lại" }).click();
  await waitFor(async () => (await page.locator(`${V} .pr-chat .pr-turn`).count()) === 0, "cuộc trò chuyện mới");
  await page.locator(`${V} .pr-input`).fill("Câu hỏi sau khi bắt đầu lại");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) === 1, "câu trả lời mới", 20000);
  check((await page.locator(`${V} .pr-chat .pr-turn`).last().innerText()).includes("lượt 1"), "Cuộc trò chuyện mới (xác nhận tại chỗ): phiên Claude mới");
  await sleep(1500);
  check(!(await api(`papers/${idC}/graph`)).graph, "Tắt tự dựng đồ thị: hỏi xong không tự dựng");

  // ---------- 12b. Hỏi bằng Codex (gói ChatGPT), đổi qua lại với Claude ----------
  console.log("12b. Bài C: hỏi bằng Codex giả, đổi qua lại với Claude");
  await picker.selectOption("codex:gpt-fake-mini");
  await page.waitForSelector(`${V} .pr-model-note`);
  const toCodexNote = await page.locator(`${V} .pr-model-note`).innerText();
  check(/GPT-Fake-Mini.*đọc lại cả bài kèm lịch sử hỏi đáp.*Claude và Codex/.test(toCodexNote), "Đổi sang Codex: báo bên mới đọc lại bài kèm lịch sử hỏi đáp", toCodexNote);
  const codexNotice = await page.locator(`${V} .pr-notice`).innerText();
  check(/Codex không đọc thẳng file PDF/.test(codexNotice) && /ảnh chụp\s+các trang/.test(codexNotice), "Báo trước Codex đọc chữ kèm ảnh chụp các trang", codexNotice);
  const codexBadge = await page.locator(`${V} .pr-chat-status`).innerText();
  check(codexBadge.includes("Codex · gói ChatGPT"), "Dòng gói theo model đang chọn: Codex · gói ChatGPT", codexBadge);
  await page.locator(`${V} .pr-input`).fill("Hằng số hiệu chỉnh là bao nhiêu?");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 2, "câu trả lời của Codex", 30000);
  const codexTurn = page.locator(`${V} .pr-chat .pr-turn`).last();
  const codexAnswer = await codexTurn.innerText();
  check(codexAnswer.includes("Codex trả lời (lượt 1") && codexAnswer.includes("ảnh trang: 3"), "Codex mở phiên mới, nhận chữ kèm ảnh chụp 3 trang", codexAnswer.slice(0, 160));
  check(codexAnswer.includes("Có lời dặn") && codexAnswer.includes("Có lịch sử hỏi đáp"), "Phiên Codex mới nhận lời dặn và lịch sử hỏi đáp với Claude", codexAnswer.slice(0, 300));
  const codexChips = await codexTurn.locator(".pr-cite").evaluateAll((els) => els.map((e) => e.dataset.page));
  check(codexChips.includes("2") && codexChips.includes("3"), "Chip [tr. 2] và (tr. 3) trong câu trả lời của Codex", codexChips);
  const codexMeta = await codexTurn.locator(".pr-meta").innerText();
  check(codexMeta.includes("GPT-Fake-Mini") && codexMeta.includes("chữ + ảnh trang"), "Ghi model Codex và cách gửi bài", codexMeta);
  check((await page.locator(`${V} .pr-model-note`).count()) === 0, "Hết báo đọc lại bài sau lượt Codex đầu tiên");
  check((await page.locator(`${V} .pr-notice`).count()) === 0, "Phiên Codex đã có bài: không còn thông báo gửi chữ + ảnh");
  await page.locator(`${V} .pr-input`).fill("Hỏi tiếp bằng Codex");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 3, "câu hỏi tiếp bằng Codex", 30000);
  check((await page.locator(`${V} .pr-chat .pr-turn`).last().innerText()).includes("lượt 2"), "Câu hỏi tiếp nối tiếp phiên Codex (exec resume)");
  const execs = await codexCalls();
  const [firstExec, nextExec] = [execs.at(-2), execs.at(-1)];
  check(firstExec?.sub === "new" && firstExec.images.length === 3 && firstExec.model === "gpt-fake-mini", "Lượt mở phiên Codex gửi kèm ảnh 3 trang", firstExec && { sub: firstExec.sub, images: firstExec.images.length });
  check(nextExec?.sub === "resume" && nextExec.images.length === 0, "Lượt nối tiếp không gửi lại ảnh", nextExec && { sub: nextExec.sub, images: nextExec.images.length });
  check(
    execs.every((e) => e.args.includes("--ignore-user-config") && e.args.includes("read-only") && e.disabled.includes("shell_tool")),
    "Codex chạy chỉ đọc, bỏ cấu hình riêng của bạn, tắt công cụ chạy lệnh",
    execs.map((e) => e.args.join(" ")),
  );
  await shot("09b-codex");
  await picker.selectOption("claude-sonnet-5-5");
  await page.waitForSelector(`${V} .pr-model-note`);
  const toClaudeNote = await page.locator(`${V} .pr-model-note`).innerText();
  check(/Sonnet 5\.5.*đọc lại cả bài kèm lịch sử hỏi đáp.*Codex và Claude/.test(toClaudeNote), "Đổi về Claude: báo đọc lại bài kèm lịch sử hỏi đáp", toClaudeNote);
  await page.locator(`${V} .pr-input`).fill("Quay lại Claude");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 4, "câu trả lời của Claude sau Codex", 20000);
  const backAnswer = await page.locator(`${V} .pr-chat .pr-turn`).last().innerText();
  check(backAnswer.includes("lượt 1") && backAnswer.includes("tài liệu: base64"), "Claude mở phiên mới và đọc thẳng file PDF", backAnswer.slice(0, 160));
  const chatC = JSON.parse(await readFile(join(appData, "papers", idC, "chat.json"), "utf8"));
  const claudeBack = JSON.parse(await readFile(join(appData, "claude-workdir", "fake-sessions", `${chatC.sessionId}.json`), "utf8"));
  check(chatC.provider === "claude" && claudeBack.history === true, "Phiên Claude mới nhận lịch sử hỏi đáp (cả các lượt của Codex)", { provider: chatC.provider, history: claudeBack.history });
  check(!existsSync(join(codexHome, "fake-threads", `${firstExec?.id}.json`)), "Phiên Codex cũ được xóa sau khi chuyển hẳn sang Claude");

  // ---------- 13. PDF quá lớn ----------
  console.log("13. PDF quá lớn: chữ kèm ảnh chụp các trang");
  const bigName = "Big et al. - 2026 - Huge figures paper.pdf";
  // Như trình duyệt tải về: ghi ra chỗ khác rồi đổi tên vào thư mục.
  await variant(join(workDir, bigName), "Huge Figures Widget Paper", 18);
  await rename(join(workDir, bigName), join(folderDir, bigName));
  await waitFor(async () => (await api("library")).papers.some((p) => p.fileName === bigName), "bài lớn tự hiện", 30000);
  lib = await api("library");
  const idBig = idOf(bigName);
  await page.locator(".tab.is-home").click();
  await page.locator(rowOf(idBig)).dblclick();
  await waitText();
  await page.waitForSelector(`${V} .pr-notice`, { timeout: 10000 });
  const notice = await page.locator(`${V} .pr-notice`).innerText();
  check(/MB/.test(notice) && /ảnh chụp\s+các trang/.test(notice), "Báo bài quá lớn, Claude sẽ đọc phần chữ kèm ảnh các trang", notice);
  await page.locator(`${V} .pr-chat-toolbar .btn.is-primary`).click();
  await page.waitForSelector(`${V} .pr-turn.is-done`, { timeout: 60000 });
  const bigAnswer = await page.locator(`${V} .pr-turn.is-done`).last().innerText();
  check(bigAnswer.includes("tài liệu: content, ảnh trang: 3"), "Bài quá lớn được gửi bằng chữ + ảnh 3 trang, không bị bỏ mất", bigAnswer.slice(0, 160));
  check((await page.locator(`${V} .pr-turn.is-done .pr-meta`).last().innerText()).includes("chữ + ảnh trang"), "Ghi rõ lượt dùng chữ + ảnh trang");
  const images = await api(`papers/${idBig}/page-images`);
  check(images.longEdge === 1200 && images.pages.join() === "1,2,3", "Ảnh các trang được lưu lại để dùng tiếp", images);
  const bigChat = JSON.parse(await readFile(join(appData, "papers", idBig, "chat.json"), "utf8"));
  const fakeSession = JSON.parse(await readFile(join(appData, "claude-workdir", "fake-sessions", `${bigChat.sessionId}.json`), "utf8"));
  check(/900–1400 từ/.test(fakeSession.lastPrompt), "Bản tóm tắt theo cài đặt “Chi tiết”", fakeSession.lastPrompt.slice(0, 200));
  await page.locator(`${V} .pr-input`).fill("Hỏi tiếp về bài lớn");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 2, "câu hỏi tiếp về bài lớn", 20000);
  check((await page.locator(`${V} .pr-chat .pr-turn`).last().innerText()).includes("lượt 2"), "Câu hỏi tiếp nối tiếp phiên chữ + ảnh trang");
  check((await saveState()).trim() === "Đã lưu", "Bài chưa có chú thích: không báo đang ghi vào file", await saveState());
  check((await api(`papers/${idBig}/embed`)).state === "synced", "Máy chủ không có việc ghi nào treo");
  await shot("10-big-pdf");

  // ---------- 14. Màn hình Đồ thị ----------
  console.log("14. Màn hình Đồ thị");
  await page.locator(".rail-btn[aria-label='Đồ thị']").click();
  await page.waitForSelector(".graph-canvas", { timeout: 10000 });
  await page.locator(".graph-screen .tree-item", { hasText: folderName }).first().click();
  await waitFor(async () => (await page.locator(".graph-main h1").innerText()) === folderName, "đồ thị thư mục");
  const buildButton = page.locator(".graph-side .detail-build .btn");
  await buildButton.waitFor({ timeout: 10000 });
  check((await buildButton.innerText()).includes("Dựng cho 2 bài"), "Thư mục có 2 bài đã hỏi đáp nhưng chưa có đồ thị", await buildButton.innerText());
  await buildButton.click();
  await waitFor(async () => Boolean((await api(`papers/${idC}/graph`)).graph && (await api(`papers/${idBig}/graph`)).graph), "dựng đồ thị hàng loạt", 40000);
  const graphC = (await api(`papers/${idC}/graph`)).graph;
  check(graphC.source === "notes" && graphC.model === "claude-haiku-5-5", "Dựng hàng loạt từ ghi chú đã lưu (không gửi lại PDF), bằng model dựng đồ thị", { source: graphC.source, model: graphC.model });
  const folderView = await api(`graph/view?scope=folder&path=${encodeURIComponent(folderName)}`);
  check(folderView.papers === 5 && folderView.papersWithGraph === 3 && folderView.nodes.length > 5, "Đồ thị lớn của thư mục: bài và khái niệm", { papers: folderView.papers, withGraph: folderView.papersWithGraph, nodes: folderView.nodes?.length });
  await waitFor(async () => /5 bài · 3 có đồ thị/.test(await page.locator(".graph-main .meta").innerText()), "số liệu đồ thị thư mục", 10000);
  check(true, "Thanh tiêu đề đồ thị: số bài, số bài có đồ thị, số khái niệm");
  check((await page.locator(".graph-stage .legend").count()) === 1, "Có chú giải màu");
  await sleep(2500);
  await shot("11-graph-folder");
  await page.locator(`.scope-paper[data-id="${idA}"]`).click();
  await waitFor(async () => (await page.locator(".graph-main h1").innerText()) === TOY_TITLE, "đồ thị một bài");
  check((await page.locator(".graph-side .detail-title").innerText()) === TOY_TITLE, "Đồ thị một bài: khung Chi tiết hiện bài đó");
  await page.locator(".graph-tools input[type=search]").fill("ToyBench");
  check(Number(await page.locator(".graph-tools .search-count").innerText()) >= 1, "Tìm khái niệm trong đồ thị");
  await sleep(2000);
  await shot("12-graph-paper");
  await page.locator(".graph-tools input[type=search]").fill("");
  await page.locator(".graph-bar [aria-label='Về đồ thị thư mục']").click();
  await waitFor(async () => (await page.locator(".graph-main h1").innerText()) === folderName, "về đồ thị thư mục");

  // ---------- 15. Hỏi các bài trong thư mục ----------
  console.log("15. Hỏi các bài trong thư mục (không gửi lại PDF)");
  const question = "SGW đạt kết quả gì trên ToyBench?";
  await page.locator(".graph-side .seg button", { hasText: "Hỏi" }).click();
  await page.waitForSelector(".ask .ask-scope-name");
  check((await page.locator(".ask-scope-name").innerText()).includes(folderName), "Khung Hỏi theo thư mục đang xem");
  const askStats = await page.locator(".ask-stats").innerText();
  check(/\d+\/5 bài có ghi chú · 3 có đồ thị/.test(askStats), "Hiện số bài có ghi chú, có đồ thị", askStats);
  await page.locator(".ask .pr-input").fill(question);
  await waitFor(async () => (await page.locator(".ask-preview").innerText()).includes("Sẽ gửi kèm ghi chú của"), "xem trước ghi chú sẽ gửi", 5000);
  check((await page.locator(".ask-preview").innerText()).includes("token"), "Xem trước ghi chú của bài nào sẽ được gửi (tìm ngay trên máy)", await page.locator(".ask-preview").innerText());
  await page.keyboard.press("Enter");
  await page.waitForSelector(".ask .pr-turn.is-done", { timeout: 20000 });
  const libTurn = page.locator(".ask .pr-turn.is-done").last();
  const contextLine = await libTurn.locator(".ask-context").innerText();
  const contextCount = Number(/Gửi kèm ghi chú của (\d+) bài/.exec(contextLine)?.[1] ?? 0);
  check(contextCount >= 2 && contextLine.includes("không gửi PDF"), "Gửi kèm ghi chú của các bài liên quan, không gửi PDF", contextLine);
  const refChips = libTurn.locator(".pr-answer .pr-paper-ref");
  check((await refChips.count()) === Math.min(3, contextCount), "Mã bài trong câu trả lời thành nút mở bài", await refChips.count());
  check((await refChips.first().innerText()).includes(", tr. 2"), "Nút mở bài kèm số trang", await refChips.first().innerText());
  check((await libTurn.locator(".pr-answer").innerText()).includes("[bài f-zzzz999999]"), "Mã bài lạ (Claude ghi nhầm) giữ nguyên là chữ");
  check((await libTurn.locator(".ask-related-row").count()) === contextCount && (await libTurn.locator(".ask-related-ask").count()) === contextCount, "Danh sách bài liên quan, mỗi bài có nút “Hỏi sâu trong bài này”");
  check((await libTurn.locator(".ask-related-row", { hasText: "được nhắc tới" }).count()) === Math.min(3, contextCount), "Đánh dấu bài được nhắc tới trong câu trả lời");
  await shot("13-ask");
  await page.locator(".ask .pr-input").fill(question);
  await waitFor(async () => (await page.locator(".ask-preview").innerText()).includes("không gửi lại"), "xem trước: ghi chú đã gửi", 5000);
  check(true, "Hỏi lại cùng ý: xem trước báo ghi chú đã có trong cuộc trò chuyện");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await page.locator(".ask .pr-turn.is-done").count()) === 2, "câu hỏi thứ hai", 20000);
  check((await page.locator(".ask .pr-turn.is-done").last().locator(".ask-context").innerText()).includes("Dùng lại ghi chú đã gửi"), "Hỏi tiếp: dùng lại ghi chú đã gửi, không gửi lại");

  const chipPaper = await refChips.first().getAttribute("data-paper");
  await refChips.first().click();
  await waitFor(async () => page.url().endsWith(`#/paper/${chipPaper}`), "mở bài từ câu trả lời", 10000);
  await waitFor(async () => (await page.locator(`${V} .page-input`).inputValue()) === "2", "tới trang 2", 15000);
  check(true, "Bấm nút trong câu trả lời: mở bài trong tab, tới đúng trang");
  await page.locator(".rail-btn[aria-label='Đồ thị']").click();
  await page.waitForSelector(".ask .pr-turn.is-done");
  check((await page.locator(".ask .pr-turn").count()) === 2, "Về màn hình Đồ thị: lịch sử hỏi thư mục còn nguyên");
  const deepRow = page.locator(".ask .pr-turn.is-done").first().locator(".ask-related-row").first();
  const deepTitle = (await deepRow.locator(".ask-related-open").innerText()).trim();
  await deepRow.locator(".ask-related-ask").click();
  await waitFor(async () => (await page.locator(`${V} .pr-chat .pr-input`).inputValue()) === question, "điền sẵn câu hỏi", 15000);
  check((await page.locator(".tab.is-active .tab-title").innerText()).trim() === deepTitle, "“Hỏi sâu trong bài này”: mở bài và điền sẵn câu hỏi", deepTitle);
  check(/#\/paper\/[^?]+$/.test(page.url()), "Địa chỉ trang được dọn (tải lại không điền lại câu hỏi)", page.url());
  await page.goto(`${base}/#/ask`);
  await page.waitForSelector(".ask .pr-turn.is-done");
  check(page.url().endsWith("#/graph"), "Đường dẫn cũ #/ask mở màn hình Đồ thị, khung Hỏi", page.url());
  await page.locator(".ask-head [aria-label='Cuộc trò chuyện mới']").click();
  await page.locator(".ask .confirm").getByRole("button", { name: "Bắt đầu lại" }).click();
  await waitFor(async () => (await page.locator(".ask .pr-turn").count()) === 0, "xóa lịch sử hỏi thư mục");
  check(true, "Cuộc trò chuyện mới: xóa lịch sử hỏi thư mục");

  // ---------- 16. Chuyển, đổi tên, đưa vào Thùng rác ----------
  console.log("16. Chuyển bài, đổi tên, đưa vào Thùng rác");
  await page.locator(".rail-btn[aria-label='Đọc báo']").click();
  await page.locator(".tab.is-home").click();
  check((await page.locator(`${V} .plan-foot`).innerText()).includes("42%"), "Chân cây thư mục hiện hạn mức 5 giờ", await page.locator(`${V} .plan-foot`).innerText());
  await tree("Chưa xếp thư mục").click();
  await page.locator(rowOf(idDup)).waitFor();
  check(await tree(subName).isVisible(), "Thư mục cha của thư mục con vừa tạo vẫn mở (kể cả sau khi tải lại trang)");
  await page.locator(rowOf(idDup)).dragTo(tree(subName));
  await waitFor(async () => existsSync(join(subDir, "Bản sao Bài A.pdf")) && !existsSync(join(libraryDir, "Bản sao Bài A.pdf")), "chuyển file theo bài", 10000);
  check((await api("library")).papers.find((p) => p.id === idDup)?.folder === `${folderName}/${subName}`, "Kéo bài vào thư mục khác: file trên đĩa chuyển theo, giữ mã bài");

  await tree(folderName).click();
  await page.locator(rowOf(idD)).click();
  await page.keyboard.press("Shift+F10");
  await waitFor(async () => (await page.locator(".menu [role=menuitem]").count()) > 0, "menu bằng Shift+F10", 3000);
  check(await menuItem("Chuyển tới thư mục").isVisible(), "Shift+F10 mở menu chuột phải của bài đang chọn");
  await page.keyboard.press("Escape");
  await waitFor(async () => (await page.locator(".menu").count()) === 0, "đóng menu bằng Esc", 3000);
  await page.locator(rowOf(idD)).click({ button: "right" });
  await menuItem("Chuyển tới thư mục").click();
  await menuItem("Chưa xếp thư mục").click();
  await waitFor(async () => existsSync(join(libraryDir, "Bài D kéo thả.pdf")) && !existsSync(join(folderDir, "Bài D kéo thả.pdf")), "chuyển bài bằng menu", 10000);
  check(true, "Chuột phải › Chuyển tới thư mục: file trên đĩa chuyển theo");

  await page.locator(rowOf(idB)).click();
  await page.locator(`${V} .preview .pv-rename`).click();
  await page.locator(`${V} .pv-title-edit textarea`).fill("Bài B do tôi đặt tên");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await api("library")).papers.find((p) => p.id === idB)?.titleSource === "user", "đổi tên bài");
  await post(`papers/${idB}/graph`, { source: "pdf", model: "claude-haiku-5-5" });
  await waitFor(async () => Boolean((await api(`papers/${idB}/graph`)).graph), "đồ thị bài B", 20000);
  await sleep(300);
  const recB = (await api("library")).papers.find((p) => p.id === idB);
  check(recB.title === "Bài B do tôi đặt tên" && recB.authors === "Toy, A. · Widget, B.", "Tên bạn tự đặt được giữ (Claude chỉ bổ sung tác giả, năm)", recB);

  await page.locator(rowOf(idC)).click();
  await page.locator(`${V} .preview [aria-label='Thao tác khác với bài']`).click();
  await menuItem("Đưa vào Thùng rác").click();
  await page.locator(`${V} .preview .confirm`).getByRole("button", { name: "Đưa vào Thùng rác" }).click();
  await waitFor(async () => !existsSync(join(folderDir, "Bài C tải về.pdf")), "đưa bài C vào Thùng rác", 10000);
  check((await readdir(trashDir)).some((n) => n.startsWith("Bài C tải về")), "Xóa bài: file vào Thùng rác (giả), không mất hẳn", await readdir(trashDir));
  await waitFor(async () => (await page.locator(tabOf(idC)).count()) === 0, "đóng tab của bài vừa xóa", 5000);
  check(true, "Tab của bài vừa xóa được đóng");
  check(existsSync(join(appData, "papers", idC, "chat.json")) && (await api("library")).missing === 1, "Dữ liệu của bài vừa xóa vẫn giữ (lấy file từ Thùng rác về là bài trở lại)");
  await tree(folderName).click({ button: "right" });
  check(await menuItem("Xóa thư mục").isDisabled(), "Thư mục còn bài: không cho xóa");
  await page.keyboard.press("Escape");

  // ---------- 17. Thay đổi trong File Explorer ----------
  console.log("17. Đổi tên, chuyển, xóa file ngay trong File Explorer");
  await embedSettled(idA);
  await sleep(1200);
  await rename(fileA, join(subDir, "Bài A (đổi tên).pdf"));
  await waitFor(async () => (await api("library")).papers.find((p) => p.id === idA)?.fileName === "Bài A (đổi tên).pdf", "nhận lại bài A sau khi chuyển file", 20000);
  const movedA = (await api("library")).papers.find((p) => p.id === idA);
  check(movedA.folder === `${folderName}/${subName}` && !movedA.missing, "Chuyển, đổi tên file: app nhận lại đúng bài (dấu vân tay phần đầu file)", movedA);
  check((await api(`papers/${idA}/chat`)).state.turns.length === 4 && movedA.annotations === 5, "Hỏi đáp và chú thích của bài vẫn còn", { turns: (await api(`papers/${idA}/chat`)).state.turns.length, annotations: movedA.annotations });
  await rename(subDir, join(folderDir, "Simulation"));
  await waitFor(async () => {
    const l = await api("library");
    return [idA, idDup].every((id) => l.papers.find((p) => p.id === id)?.folder === `${folderName}/Simulation`);
  }, "bài theo thư mục đổi tên", 20000);
  check(true, "Đổi tên thư mục trong File Explorer: các bài đi theo, giữ mã bài");
  await rename(join(libraryDir, "Bài D kéo thả.pdf"), join(workDir, "Bài D (chuyển ra ngoài).pdf"));
  await waitFor(async () => (await api("library")).missing === 2, "bài mất file", 20000);
  await tree("Tất cả bài").click();
  await waitFor(async () => (await page.locator(`${V} .lib .banner`).innerText()).includes("2 bài không còn file"), "thông báo bài mất file");
  check(true, "File bị xóa, chuyển ra ngoài: bài ẩn đi, dữ liệu giữ lại, có nút dọn");
  await shot("14-library-final");
  await page.locator(`${V} .lib .banner .btn`, { hasText: "Dọn dữ liệu" }).click();
  await page.locator(`${V} .lib .banner .confirm`).getByRole("button", { name: "Dọn dữ liệu" }).click();
  await waitFor(async () => (await api("library")).missing === 0, "dọn dữ liệu bài mất file", 10000);
  check(!existsSync(join(appData, "papers", idD)) && !existsSync(join(appData, "papers", idC)), "“Dọn dữ liệu”: xóa hẳn dữ liệu của các bài không còn file");
  check((await api("library")).papers.length === 4, "Thư viện còn 4 bài (A, B, bài lớn, bản sao)", (await api("library")).papers.map((p) => p.fileName));

  // ---------- 18. Dùng trên iPad ----------
  // iPad giả lập bằng Edge (màn cảm ứng, User-Agent Safari trên iPad) mở cổng riêng cho iPad; cổng này chỉ nghe ở
  // 127.0.0.1 (PAPER_READER_REMOTE_HOST) nên không mở ra mạng.
  console.log("18. Dùng trên iPad: ghép nối bằng mã, cảm ứng, màn dọc, mạng chậm, mất kết nối, thu hồi");
  const remotePort = await freePort();
  const remoteBase = `http://127.0.0.1:${remotePort}`;
  await page.locator(".rail-btn[aria-label='Cài đặt']").click();
  await page.waitForSelector("#set-remote-section");
  check(!(await page.locator("#set-remote").isChecked()) && !(await api("remote")).listening, "“Dùng trên iPad” mặc định tắt, chưa mở cổng nào");
  await fetch(`${base}/api/remote`, { method: "PUT", headers: { "x-paper-reader": "1", "Content-Type": "application/json" }, body: JSON.stringify({ port: remotePort }) });
  await page.locator("label[for=set-remote]").click();
  await page.waitForSelector(".pair-code", { timeout: 10000 });
  const pairCode = (await page.locator(".pair-code").innerText()).replace(/\D/g, "");
  const remoteInfo = await api("remote");
  check(remoteInfo.listening && remoteInfo.code === pairCode && /^\d{6}$/.test(pairCode), "Bật “Dùng trên iPad”: cổng mở, có mã ghép nối 6 số", { listening: remoteInfo.listening, same: remoteInfo.code === pairCode });
  check(
    (await page.locator(".pair-card svg.qr").count()) === 1 && (await page.locator(".pair-url").innerText()).includes(`127.0.0.1:${remotePort}`),
    "Có mã QR và địa chỉ để mở trên iPad",
    await page.locator(".pair-url").innerText(),
  );
  await page.locator(".pair-card").scrollIntoViewIfNeeded();
  await shot("15-remote-settings");

  const ipadUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const ipadContext = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, userAgent: ipadUA, locale: "vi-VN", deviceScaleFactor: 2 });
  const ipad = await ipadContext.newPage();
  const cdp = await ipadContext.newCDPSession(ipad);
  const ipadErrors = [];
  ipad.on("pageerror", (e) => ipadErrors.push(String(e)));
  const ipadShot = (name) => ipad.screenshot({ path: join(shotsDir, `${name}.png`) });
  const padText = (pageNo = 1) => ipad.waitForSelector(`${V} .page[data-page-number="${pageNo}"] .textLayer span`, { timeout: 30000 });
  const padInk = () => ipad.locator(`${V} .pr-ink-path:not(.is-drawing)`).count();
  const padScroll = () => ipad.evaluate(() => document.querySelector(".view:not(.is-hidden) .viewer-container").scrollTop);
  /** Chờ trang hết trôi theo quán tính sau một cú vuốt (chạm lúc trang đang trôi chỉ dừng trang lại). */
  const padSettle = async () => {
    let last = -1;
    for (let i = 0; i < 50; i++) {
      const now = await padScroll();
      if (now === last) return;
      last = now;
      await sleep(150);
    }
  };
  const padSwipe = async (x, y, dy) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - (dy * i) / 10, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(200);
    await padSettle();
  };
  const padRows = () =>
    ipad.evaluate(() => {
      const visible = [...document.querySelectorAll(".view:not(.is-hidden) .toolbar > *")].filter((el) => el.getBoundingClientRect().width > 0);
      return new Set(visible.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2))).size;
    });

  // Ghép nối.
  await ipad.goto(remoteBase);
  await ipad.waitForSelector("#code");
  check((await ipad.locator(".lib").count()) === 0, "iPad chưa ghép nối: chỉ thấy trang nhập mã");
  check((await fetch(`${remoteBase}/api/library`)).status === 401, "Chưa ghép nối: API của cổng iPad trả 401");
  await ipad.locator("#code").fill(pairCode === "000000" ? "111111" : "000000");
  await ipad.waitForSelector("#err:not([hidden])", { timeout: 5000 });
  check(true, "Nhập sai mã: báo lỗi ngay trên trang", await ipad.locator("#err").innerText());
  await ipad.locator("#code").fill(pairCode);
  await ipad.waitForURL(`${remoteBase}/`);
  await ipad.waitForSelector(`${V} .lib`, { timeout: 15000 });
  const deviceCookie = (await ipadContext.cookies(remoteBase)).find((c) => c.name === "pr_device");
  check(
    deviceCookie?.httpOnly === true && deviceCookie.sameSite === "Lax" && !(await ipad.evaluate(() => document.cookie)).includes("pr_device"),
    "Nhập đúng mã: iPad nhận cookie thiết bị (HttpOnly; SameSite=Lax để mở từ mã QR vẫn nhận ra máy), vào thẳng thư viện",
    deviceCookie && { httpOnly: deviceCookie.httpOnly, sameSite: deviceCookie.sameSite },
  );
  const remoteFile = await readFile(join(appData, "remote.json"), "utf8");
  check(!remoteFile.includes(deviceCookie.value) && /"tokenHash":\s*"[0-9a-f]{64}"/.test(remoteFile), "remote.json chỉ lưu mã băm của cookie, không lưu cookie");
  await page.waitForFunction(() => document.querySelector(".device-list")?.textContent.includes("iPad · Safari"), null, { timeout: 10000 });
  check(true, "Máy tính thấy ngay “iPad · Safari” trong danh sách máy đã ghép nối");

  // Thư viện trên iPad: ẩn việc chỉ làm được trên máy tính, nút "⋯" thay chuột phải.
  const padStatus = await ipad.evaluate(async () => (await fetch("/api/status")).json());
  check(
    padStatus.remote === true && padStatus.filePicker === false && padStatus.dataDir === "" && padStatus.settings.claudePath === "",
    "iPad nhận trạng thái rút gọn: không có hộp thoại chọn file, không thấy đường dẫn trên máy tính",
    { remote: padStatus.remote, filePicker: padStatus.filePicker, dataDir: padStatus.dataDir },
  );
  check((await ipad.locator(`${V} .lib .btn`, { hasText: "Mở thư mục" }).count()) === 0, "iPad: không có nút mở File Explorer");
  const padCrumbs = await ipad.locator(`${V} .crumbs`).innerText();
  check(!padCrumbs.includes(basename(workDir)), "iPad: đường dẫn chỉ có tên thư viện, không lộ thư mục trên máy tính", padCrumbs);
  await ipad.locator(`${rowOf(idA)} .row-more`).tap();
  const padMenu = await ipad.locator(".menu").first().innerText();
  check(
    padMenu.includes("Chuyển tới thư mục") && !padMenu.includes("Mở thư mục chứa file") && !/\bF2\b|\bDelete\b/.test(padMenu),
    "Nút ⋯ cuối dòng mở menu của bài (có Chuyển tới thư mục, không có mục mở File Explorer, không hiện phím tắt)",
    padMenu.replace(/\s+/g, " "),
  );
  await ipad.keyboard.press("Escape");

  // Thêm PDF từ iPad (chọn file), mở bằng hai lần chạm.
  const padPdfName = "Bài từ iPad.pdf";
  await variant(join(workDir, padPdfName), "Widget Paper From iPad");
  await ipad.locator(`${V} .lib input[type=file]`).setInputFiles(join(workDir, padPdfName));
  await waitFor(async () => existsSync(join(libraryDir, padPdfName)), "tải bài từ iPad lên", 20000);
  lib = await api("library");
  const idPad = idOf(padPdfName);
  await ipad.waitForSelector(rowOf(idPad), { timeout: 10000 });
  check(true, "Thêm PDF từ iPad: file chép vào thư viện trên máy tính");
  const padRow = ipad.locator(rowOf(idPad));
  await padRow.tap();
  await padRow.tap();
  await padText();
  check(true, "Chạm hai lần vào dòng: mở bài trong tab mới");
  check((await ipad.locator(`${V} .pr-input`).getAttribute("placeholder")) === "Hỏi về bài báo…", "Ô hỏi trên iPad không nhắc phím Shift+Enter");
  check(!(await ipad.locator(`${V} .toolbar .zoom-step`).first().isVisible()), "Thay nút +/− bằng chụm hai ngón");

  // Chọn chữ bằng cảm ứng: khung bôi màu hiện khi vùng chọn đứng yên, ngay dưới vùng chọn.
  await ipad.locator(`${V} .page[data-page-number="1"] .textLayer span`).first().tap();
  await ipad.evaluate(() => {
    const spans = [...document.querySelectorAll(".view:not(.is-hidden) .page[data-page-number='1'] .textLayer span")].filter((s) => s.textContent.trim());
    const range = document.createRange();
    range.setStart(spans[0].firstChild, 0);
    const last = spans[Math.min(2, spans.length - 1)];
    range.setEnd(last.firstChild, last.firstChild.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await sleep(150);
  check((await ipad.locator(".pr-selpop").count()) === 0, "Vùng chọn còn đang đổi (kéo tay cầm): chưa hiện khung");
  await ipad.waitForSelector(".pr-selpop", { timeout: 5000 });
  const selPlace = await ipad.evaluate(() => ({
    pop: document.querySelector(".pr-selpop").getBoundingClientRect().top,
    sel: getSelection().getRangeAt(0).getBoundingClientRect().bottom,
  }));
  check(selPlace.pop > selPlace.sel, "Khung bôi màu nằm dưới vùng chọn (menu Sao chép của iPad ở phía trên)", selPlace);
  await ipadShot("16-ipad-selection");
  await ipad.locator(".pr-selpop .pr-color-dot").first().tap();
  await waitFor(async () => (await api(`papers/${idPad}/annotations`)).items.some((a) => a.type === "highlight"), "bôi màu từ iPad", 10000);
  check(true, "Bấm màu trên khung: bôi màu, lưu trên máy tính");

  // Hỏi Claude (giả) từ iPad.
  await ipad.locator(`${V} .pr-input`).fill("Hỏi từ iPad");
  await ipad.keyboard.press("Enter");
  await ipad.waitForSelector(`${V} .pr-chat .pr-turn.is-done`, { timeout: 30000 });
  const padAnswer = await ipad.locator(`${V} .pr-chat .pr-turn.is-done`).last().innerText();
  check(padAnswer.includes("lượt 1"), "Hỏi Claude từ iPad: nhận câu trả lời", padAnswer.slice(0, 120));

  // Apple Pencil vẽ, ngón tay cuộn trang; bật "Ngón tay" thì ngón tay vẽ; tẩy rồi hoàn tác bằng nút.
  await ipad.locator(`${V} .tool[aria-label='Vẽ tay']`).tap();
  check(await ipad.locator(`${V} .finger-toggle`).isVisible(), "Chọn Vẽ tay trên iPad: có nút “Ngón tay”");
  const padPage = await ipad.locator(`${V} .page[data-page-number="1"]`).boundingBox();
  const penX = padPage.x + padPage.width * 0.3;
  const penY = padPage.y + 300;
  const inkBefore = await padInk();
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: penX, y: penY, pointerType: "pen" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: penX, y: penY, button: "left", buttons: 1, clickCount: 1, pointerType: "pen" });
  for (let i = 1; i <= 12; i++) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: penX + i * 12, y: penY + i * 4, button: "left", buttons: 1, pointerType: "pen" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: penX + 144, y: penY + 48, button: "left", buttons: 0, clickCount: 1, pointerType: "pen" });
  await waitFor(async () => (await padInk()) === inkBefore + 1, "nét vẽ bằng bút", 5000);
  const penDone = Date.now();
  check(true, "Apple Pencil (bút) vẽ được nét");
  const scrollBefore = await padScroll();
  await padSwipe(penX, penY + 200, 250);
  check((await padInk()) === inkBefore + 1 && (await padScroll()) > scrollBefore, "Ngón tay vuốt: cuộn trang, không vẽ", { scrollBefore, scrollAfter: await padScroll() });
  await ipad.locator(`${V} .finger-toggle`).tap();
  // Các nét vẽ liên tiếp (cách nhau dưới 2,5 giây, cùng trang, cùng màu) gộp thành một chú thích như Zotero,
  // và Tẩy xóa cả chú thích: chờ cho nét ngón tay thành chú thích riêng.
  await sleep(Math.max(0, 2700 - (Date.now() - penDone)));
  const viewer = await ipad.locator(`${V} .viewer-container`).boundingBox();
  await padSwipe(viewer.x + viewer.width * 0.4, viewer.y + viewer.height * 0.45, 150);
  await waitFor(async () => (await padInk()) === inkBefore + 2, "nét vẽ bằng ngón tay", 5000);
  check(true, "Bật “Ngón tay”: ngón tay vẽ, không cuộn trang");
  await ipad.locator(`${V} .finger-toggle`).tap();
  await ipad.locator(`${V} .tool[aria-label^='Tẩy']`).tap();
  const padUndo = ipad.locator(`${V} .reader button[aria-label='Hoàn tác lần xóa']`);
  check(await padUndo.isDisabled(), "Công cụ Tẩy trên iPad: có nút hoàn tác (mờ khi chưa xóa gì)");
  const lastStroke = await ipad.locator(`${V} .pr-ink-path:not(.is-drawing)`).last().boundingBox();
  await ipad.touchscreen.tap(lastStroke.x + lastStroke.width / 2, lastStroke.y + lastStroke.height / 2);
  await waitFor(async () => (await padInk()) === inkBefore + 1, "tẩy nét bằng một cú chạm", 5000);
  await padUndo.tap();
  await waitFor(async () => (await padInk()) === inkBefore + 2, "hoàn tác lần tẩy", 5000);
  check(true, "Chạm vào nét bằng công cụ Tẩy: xóa nét; nút hoàn tác lấy lại (iPad không có Ctrl+Z)");
  await waitFor(async () => (await api(`papers/${idPad}/annotations`)).items.filter((a) => a.type === "ink").length === 2, "lưu nét vẽ trên máy tính", 10000);
  check(true, "Nét vẽ trên iPad được lưu trên máy tính");
  await ipad.locator(`${V} .tool[aria-label='Chọn chữ']`).tap();

  // Chụm hai ngón để phóng to.
  const scaleOf = () => ipad.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".view:not(.is-hidden) .pdfViewer")).getPropertyValue("--scale-factor")));
  const scaleBefore = await scaleOf();
  const pinchX = viewer.x + viewer.width / 2;
  const pinchY = viewer.y + viewer.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pinchX - 40, y: pinchY, id: 1 }, { x: pinchX + 40, y: pinchY, id: 2 }] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: pinchX - 40 - i * 6, y: pinchY, id: 1 }, { x: pinchX + 40 + i * 6, y: pinchY, id: 2 }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await waitFor(async () => (await scaleOf()) > scaleBefore * 1.5, "phóng to bằng hai ngón", 5000);
  check(true, "Chụm hai ngón: phóng to trang PDF", { scaleBefore, scaleAfter: await scaleOf() });
  await ipad.locator(`${V} .zoom-select`).selectOption("page-width");
  // Nằm ngang 1180px: nút Xuất chỉ còn biểu tượng, nút Cài đặt nằm ở cột trái, nên thanh công cụ không tràn sang hàng hai.
  check((await padRows()) === 1, "iPad nằm ngang: thanh công cụ của tab đọc vừa một hàng", { rows: await padRows() });

  // Codex trên iPad: ảnh trang nhỏ hơn để gửi lên máy tính nhanh hơn.
  await ipad.locator(`${V} .pr-model-select`).selectOption("codex:gpt-fake-mini");
  // Dòng nhắc đổi sang Codex dài, xuống dòng: ô chọn model vẫn đủ rộng, không nằm đè lên chữ.
  await ipad.waitForSelector(`${V} .pr-model-note`, { timeout: 5000 });
  const modelRow = await ipad.evaluate(() => {
    const row = document.querySelector(".view:not(.is-hidden) .pr-model-row");
    const select = row.querySelector(".pr-model-select").getBoundingClientRect();
    const note = row.querySelector(".pr-model-note").getBoundingClientRect();
    return { selectRight: Math.round(select.right), noteLeft: Math.round(note.left), selectWidth: Math.round(select.width), noteLines: Math.round(note.height / 16) };
  });
  check(modelRow.selectWidth > 80 && modelRow.selectRight <= modelRow.noteLeft, "Dòng nhắc đổi model không đè lên ô chọn model", modelRow);
  await ipad.locator(`${V} .pr-input`).fill("Hỏi Codex từ iPad");
  await ipad.keyboard.press("Enter");
  await waitFor(async () => (await ipad.locator(`${V} .pr-chat .pr-turn.is-done`).count()) >= 2, "Codex trả lời trên iPad", 40000);
  const padImages = await api(`papers/${idPad}/page-images`);
  const padExec = (await codexCalls()).at(-1);
  check(
    padImages.longEdge === 1000 && padImages.pages.join() === "1,2,3" && padExec?.images.length === 3,
    "Hỏi Codex từ iPad: ảnh 3 trang cỡ 1000px (máy tính dùng 1200px)",
    { longEdge: padImages.longEdge, images: padExec?.images.length },
  );

  // Màn dọc: các cột bên thành ngăn kéo.
  await ipad.setViewportSize({ width: 820, height: 1180 });
  await waitFor(async () => (await ipad.locator(`${V} .reader .sidebar`).count()) === 0, "màn dọc: thanh bên tự đóng", 5000);
  check((await padRows()) <= 2, "Màn dọc: thanh công cụ gọn trong hai hàng", await padRows());
  await ipad.locator(`${V} .reader button[aria-label='Hiện thanh bên']`).tap();
  const drawer = await ipad.locator(`${V} .reader .sidebar`).evaluate((el) => ({ position: getComputedStyle(el).position, width: el.getBoundingClientRect().width }));
  check(drawer.position === "absolute" && drawer.width < 820, "Màn dọc: thanh bên (hỏi đáp, chú thích) là ngăn kéo phủ lên PDF", drawer);
  await ipadShot("17-ipad-reader-portrait");
  await ipad.locator(`${V} .reader button[aria-label='Ẩn thanh bên']`).tap();
  await ipad.locator(".tab.is-home").tap();
  await ipad.waitForSelector(`${V} .lib`);
  check(!(await ipad.locator(`${V} .lib > .tree`).isVisible()), "Màn dọc: cây thư mục ẩn, mở bằng nút");
  await ipad.locator(`${V} .lib .drawer-toggle`).tap();
  await ipad.locator(`${V} .lib > .tree`).waitFor({ state: "visible", timeout: 5000 });
  await ipad.locator(`${V} .lib .tree-item`, { hasText: folderName }).first().tap();
  await ipad.locator(`${V} .lib > .tree`).waitFor({ state: "hidden", timeout: 5000 });
  check((await ipad.locator(`${V} .lib h1`).innerText()).includes(folderName), "Chọn thư mục trong ngăn kéo: mở thư mục đó, ngăn kéo tự đóng");
  await ipadShot("18-ipad-library-portrait");
  await ipad.locator(".rail-btn[aria-label='Đồ thị']").tap();
  await ipad.waitForSelector(".graph-screen", { timeout: 15000 });
  check(!(await ipad.locator(".graph-screen > .graph-side").isVisible()), "Màn dọc: khung chi tiết của đồ thị ẩn");
  await ipad.locator(".graph-screen .graph-tools .drawer-toggle").tap();
  await ipad.locator(".graph-screen > .graph-side").waitFor({ state: "visible", timeout: 5000 });
  check((await ipad.locator(".graph-side .detail-hint").innerText()).includes("Chụm hai ngón"), "Đồ thị: hướng dẫn dành cho cảm ứng");
  await ipad.locator(".graph-screen .drawer-close").tap();
  await ipad.locator(".graph-screen > .graph-side").waitFor({ state: "hidden", timeout: 5000 });
  check(true, "Đồ thị: ngăn kéo chi tiết mở, đóng được");
  await ipad.locator(".rail-btn[aria-label='Cài đặt']").tap();
  await ipad.waitForSelector(".settings");
  check(
    (await ipad.locator("#set-remote-section").count()) === 0 && (await ipad.locator(".settings input[type=text], .settings input:not([type])").evaluateAll((els) => els.filter((e) => /claude|codex|path/i.test(e.id)).length)) === 0,
    "Cài đặt trên iPad: không có mục Dùng trên iPad, không có ô đường dẫn chương trình",
  );

  // Mạng chậm (giả lập 3G, ~250 KB/s): trang đầu của bài 18 MB hiện trước khi tải xong cả file.
  await ipad.setViewportSize({ width: 1180, height: 820 });
  await ipad.locator(".rail-btn[aria-label='Đọc báo']").tap();
  await ipad.locator(".tab.is-home").tap();
  await ipad.locator(`${V} .lib .tree-item`, { hasText: "Tất cả bài" }).first().tap();
  const bigRec = (await api("library")).papers.find((p) => p.id === idBig);
  const bigSize = statSync(join(libraryDir, bigRec.folder, bigRec.fileName)).size;
  const pdfStatuses = [];
  ipad.on("response", (r) => r.url().includes(`/api/papers/${idBig}/pdf`) && pdfStatuses.push(r.status()));
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 250 * 1024, uploadThroughput: 64 * 1024 });
  const bigRow = ipad.locator(rowOf(idBig));
  const openedAt = Date.now();
  await bigRow.tap();
  await bigRow.tap();
  await ipad.waitForSelector(`${V} .page[data-page-number="1"] .textLayer span`, { timeout: 60000 });
  const firstPageMs = Date.now() - openedAt;
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const fullMs = (bigSize / (250 * 1024)) * 1000;
  check(
    pdfStatuses.includes(206) && firstPageMs < fullMs / 3,
    "Mạng chậm: trang 1 của bài 18 MB hiện trước khi tải xong cả file (PDF tải từng phần)",
    { firstPageS: Math.round(firstPageMs / 1000), fullDownloadS: Math.round(fullMs / 1000), statuses: [...new Set(pdfStatuses)] },
  );

  // Máy tính tắt "Dùng trên iPad" (như khi tắt máy): iPad báo mất kết nối; bật lại thì tự nối lại.
  await page.locator("label[for=set-remote]").click();
  await waitFor(async () => !(await api("remote")).listening, "đóng cổng iPad", 10000);
  check(await fetch(`${remoteBase}/api/ping`).then(() => false, () => true), "Tắt “Dùng trên iPad”: cổng cho iPad đóng hẳn");
  await ipad.waitForSelector(".conn-banner", { timeout: 15000 });
  check((await ipad.locator(".conn-banner").innerText()).includes("Mất kết nối với máy tính"), "iPad hiện dải báo mất kết nối với máy tính");
  await ipadShot("19-ipad-connection-lost");
  await page.locator("label[for=set-remote]").click();
  await ipad.waitForSelector(".conn-banner", { state: "detached", timeout: 20000 });
  check((await ipad.locator("#code").count()) === 0 && (await ipad.locator(`${V} .lib, ${V} .reader`).count()) > 0, "Bật lại: iPad tự nối lại, không phải nhập mã lại");

  // Cài đặt giao diện lưu chung trên máy tính: đổi theme, ngôn ngữ ở máy tính thì iPad đổi theo ngay.
  await put("settings", { theme: "dark" });
  await until(ipad, () => document.documentElement.dataset.theme === "dark", "iPad đổi sang theme Tối", 10000);
  const padBar = await ipad.evaluate(() => ({
    color: document.querySelector('meta[name="theme-color"]').getAttribute("content"),
    style: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute("content"),
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }));
  check(padBar.color === "#23221f" && padBar.style === "black" && padBar.scheme === "dark", "Đổi theme Tối trên máy tính: iPad đổi theo ngay, thanh trạng thái tối", padBar);
  await sleep(400);
  await ipadShot("20-ipad-dark");
  await put("settings", { pdfPageTone: true });
  await until(ipad, () => document.documentElement.dataset.pageTone === "dark", "iPad làm tối trang PDF", 10000);
  await sleep(400);
  await ipadShot("21-ipad-dark-pages");
  await put("settings", { uiLanguage: "en" });
  await until(
    ipad,
    () => document.documentElement.lang === "en" && document.documentElement.dataset.theme === "dark" && !!document.querySelector(".rail-btn[aria-label='Reading']"),
    "iPad tải lại bằng tiếng Anh",
    30000,
  );
  check(true, "Đổi sang English trên máy tính: iPad tự tải lại bằng tiếng Anh, vẫn theme Tối");
  await put("settings", { uiLanguage: "vi", theme: "light", pdfPageTone: false });
  await until(
    ipad,
    () => document.documentElement.lang === "vi" && document.documentElement.dataset.theme === "light" && !!document.querySelector(".rail-btn[aria-label='Đọc báo']"),
    "iPad về tiếng Việt, theme Sáng",
    30000,
  );
  await until(page, () => document.documentElement.lang === "vi" && !!document.querySelector(".settings .device-list"), "máy tính về tiếng Việt", 30000);
  check(true, "Đổi lại trên máy tính: iPad về tiếng Việt, theme Sáng");

  // Thu hồi trên máy tính: iPad quay về trang nhập mã.
  await page.locator(".device-list li", { hasText: "iPad · Safari" }).getByRole("button", { name: "Thu hồi" }).click();
  await ipad.waitForSelector("#code", { timeout: 15000 });
  check(true, "Thu hồi trên máy tính: iPad quay về trang nhập mã");
  check((await ipad.evaluate(async () => (await fetch("/api/library")).status)) === 401, "Cookie đã thu hồi không dùng được nữa (401)");
  check((await api("remote")).devices.length === 0, "Danh sách máy đã ghép nối trống");
  await page.locator("label[for=set-remote]").click();
  await waitFor(async () => !(await api("remote")).enabled, "tắt Dùng trên iPad", 10000);
  check(ipadErrors.length === 0, "iPad: không có lỗi JavaScript", ipadErrors);
  await ipadContext.close();

  // ---------- 19. Giao diện và ngôn ngữ ----------
  console.log("19. Giao diện: theme, màu nhấn, làm tối trang PDF; giao diện tiếng Anh");
  const look = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      return {
        theme: root.dataset.theme ?? null,
        accent: root.dataset.accent ?? null,
        tone: root.dataset.pageTone ?? null,
        lang: root.lang,
        scheme: getComputedStyle(root).colorScheme,
        rail: getComputedStyle(document.querySelector(".rail")).backgroundColor,
        canvas: getComputedStyle(document.body).backgroundColor,
      };
    });
  /** Độ sáng (0..1) của màu "rgb(r, g, b)". */
  const brightness = (rgb) => {
    const [r, g, b] = rgb.match(/[\d.]+/g).map(Number);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  };
  const VIETNAMESE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
  /** Các dòng còn chữ tiếng Việt sau khi bỏ dữ liệu của người dùng (tên bài, tên file, tên thư mục, đường dẫn). */
  async function vietnameseLines(selector) {
    const lib = await api("library");
    const data = [libraryDir, libraryDir.split(/[\\/]/).pop(), "Tiếng Việt", ...lib.papers.flatMap((p) => [p.title, p.fileName, p.folder]), ...lib.folders]
      .filter(Boolean)
      .flatMap((d) => [d, ...String(d).split("/")])
      .sort((a, b) => b.length - a.length);
    const texts = await page.locator(selector).evaluateAll((els) => els.map((el) => el.innerText));
    return texts
      .join("\n")
      .split("\n")
      .map((line) => data.reduce((rest, d) => rest.split(d).join(""), line))
      .filter((line) => VIETNAMESE.test(line));
  }
  const themeCard = (theme) => page.locator(".settings .theme-card", { has: page.locator(`input[value="${theme}"]`) });
  const savedSettings = async () => JSON.parse(await readFile(join(appData, "settings.json"), "utf8"));
  async function openPaper(id) {
    await page.locator(".rail-btn[aria-label='Đọc báo'], .rail-btn[aria-label='Reading']").click();
    if (await page.locator(tabOf(id)).count()) await page.locator(tabOf(id)).click();
    else {
      await page.locator(".tab.is-home").click();
      await page.locator(`${V} .tree-item`).first().click();
      await page.locator(rowOf(id)).dblclick();
    }
    await waitText();
  }
  /** Ảnh thư viện, tab đọc, đồ thị, cài đặt ở theme đang chọn. */
  async function shootScreens(name) {
    await page.locator(".rail-btn[aria-label='Đọc báo']").click();
    await page.locator(".tab.is-home").click();
    await tree("Tất cả bài").click();
    await page.locator(rowOf(idA)).click();
    await sleep(300);
    await shot(`22-${name}-library`);
    await openPaper(idA);
    await sleep(300);
    await shot(`22-${name}-reader`);
    await page.locator(".rail-btn[aria-label='Đồ thị']").click();
    await page.waitForSelector(".graph-screen canvas");
    await sleep(900);
    await shot(`22-${name}-graph`);
    await page.locator(".rail-btn[aria-label='Cài đặt']").click();
    await page.waitForSelector(".settings #set-appearance");
    await shot(`22-${name}-settings`);
  }

  await page.locator(".rail-btn[aria-label='Cài đặt']").click();
  await page.waitForSelector(".settings #set-appearance");
  check((await page.locator(".settings .set-section").first().getAttribute("aria-labelledby")) === "set-appearance", "Cài đặt: mục Giao diện nằm đầu trang");
  const initialLook = await look();
  check(
    initialLook.theme === "light" && initialLook.accent === "yellow" && initialLook.tone === null && initialLook.scheme === "light" && initialLook.rail === "rgb(255, 210, 63)" && initialLook.canvas === "rgb(255, 255, 255)",
    "Mặc định: theme Sáng, màu nhấn vàng, y như trước",
    initialLook,
  );
  check(
    (await page.locator(".settings input[name=pr-theme]:checked").getAttribute("value")) === "light" &&
      (await page.locator(".settings input[name=pr-accent]:checked").getAttribute("value")) === "yellow" &&
      (await page.locator("#set-page-tone").count()) === 0,
    "Theme Sáng: đánh dấu đúng theme và màu nhấn đang dùng; không có công tắc trang PDF",
  );

  for (const [theme, label] of [["dark", "Tối"], ["sepia", "Giấy ngà"], ["contrast", "Tương phản cao"]]) {
    await themeCard(theme).click();
    await waitFor(async () => (await look()).theme === theme && (await savedSettings()).theme === theme, `đổi sang theme ${label}`, 5000);
    const now = await look();
    const dark = theme === "dark";
    check(
      now.scheme === (dark ? "dark" : "light") && (dark ? brightness(now.canvas) < 0.15 : brightness(now.canvas) > 0.9),
      `Theme ${label}: đổi ngay, lưu vào cài đặt, color-scheme ${dark ? "dark" : "light"}`,
      now,
    );
    await shootScreens(theme);
  }

  // Màu nhấn: cột icon đổi theo (theme Tối dùng bản đậm của màu nhấn cho đỡ chói).
  await themeCard("light").click();
  await page.locator(".settings .accent-swatch[data-accent=pink]").click();
  await waitFor(async () => (await look()).accent === "pink" && (await savedSettings()).accent === "pink", "đổi màu nhấn hồng", 5000);
  check((await look()).rail === "rgb(255, 143, 184)", "Màu nhấn hồng: cột icon đổi màu ngay", await look());
  await themeCard("dark").click();
  await waitFor(async () => (await look()).theme === "dark", "theme Tối với màu hồng", 5000);
  check((await look()).rail === "rgb(224, 122, 159)", "Theme Tối + màu hồng: cột icon dùng bản đậm", await look());
  await page.locator(".settings .accent-swatch[data-accent=yellow]").click();
  await waitFor(async () => (await look()).accent === "yellow", "trả lại màu vàng", 5000);

  // Làm tối trang PDF (theme Tối): chỉ đổi cách hiển thị; ảnh trang gửi cho AI vẫn là trang giấy trắng.
  check((await page.locator("#set-page-tone").count()) === 1 && !(await page.locator("#set-page-tone").isChecked()), "Theme Tối: có công tắc Làm tối trang PDF, mặc định tắt");
  await page.locator("label.toggle[for='set-page-tone']").click();
  await waitFor(async () => (await look()).tone === "dark" && (await savedSettings()).pdfPageTone === true, "bật làm tối trang PDF", 5000);
  await openPaper(idDup);
  const pageFilter = await page.locator(`${V} .page[data-page-number="1"]`).evaluate((el) => getComputedStyle(el).filter);
  check(pageFilter.includes("invert"), "Làm tối trang PDF: trang trên màn hình được đảo sáng tối", pageFilter);
  await page.locator(`${V} .pr-model-select`).selectOption("codex:gpt-fake-mini");
  await page.locator(`${V} .pr-input`).fill("Hỏi Codex khi đang làm tối trang");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await doneTurns()) >= 1, "Codex trả lời khi đang làm tối trang", 40000);
  await sleep(300);
  await shot("22-dark-pages-reader");
  const dupImages = await api(`papers/${idDup}/page-images`);
  const imageBrightness = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    return sum / (data.length / 4) / 255;
  }, (await readFile(join(appData, "papers", idDup, "page-images", "p0001.jpg"))).toString("base64"));
  check(
    dupImages.longEdge === 1200 && dupImages.pages.join() === "1,2,3" && imageBrightness > 0.85,
    "Ảnh trang gửi cho Codex vẫn là trang giấy trắng (không dính bộ lọc làm tối)",
    { longEdge: dupImages.longEdge, pages: dupImages.pages, brightness: Math.round(imageBrightness * 100) / 100 },
  );

  // Mở lại app ở theme Tối: <html> đã mang theme Tối trước khi mã của app chạy (không nháy trắng).
  await page.addInitScript(() => {
    new MutationObserver((_records, observer) => {
      if (!document.body) return;
      window.__themeAtBody = document.documentElement.dataset.theme ?? null;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await waitText();
  check((await page.evaluate(() => window.__themeAtBody)) === "dark", "Tải lại trang: theme Tối có ngay từ đầu, trước khi mã của app chạy (không nháy trắng)");

  // Giấy ngà: trang PDF màu giấy ngà.
  await page.locator(".rail-btn[aria-label='Cài đặt']").click();
  await themeCard("sepia").click();
  await waitFor(async () => (await look()).theme === "sepia", "theme Giấy ngà", 5000);
  check((await look()).tone === "sepia" && (await page.locator("#set-page-tone").isChecked()), "Giấy ngà: công tắc trang PDF dùng chung, trang có tông giấy ngà");
  await openPaper(idA);
  const sepiaLayer = await page.locator(`${V} .page[data-page-number="1"]`).evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
  check(sepiaLayer === "rgb(244, 232, 207)", "Giấy ngà: lớp tông màu giấy phủ lên trang", sepiaLayer);
  await sleep(300);
  await shot("22-sepia-pages-reader");
  await page.locator(".rail-btn[aria-label='Cài đặt']").click();
  await page.locator("label.toggle[for='set-page-tone']").click();
  await themeCard("light").click();
  await waitFor(async () => {
    const s = await savedSettings();
    return (await look()).theme === "light" && s.theme === "light" && s.pdfPageTone === false;
  }, "về theme Sáng", 5000);

  // Tiếng Anh: chọn English, trang tải lại; giao diện, thông báo của máy chủ, trang ghép nối, file Markdown đều tiếng Anh.
  await page.locator("#set-ui-language").selectOption("en");
  await until(page, () => document.documentElement.lang === "en" && !!document.querySelector(".settings #set-appearance"), "tải lại bằng tiếng Anh", 30000);
  check((await savedSettings()).uiLanguage === "en" && (await savedSettings()).language === "vi", "Chọn English: lưu ngôn ngữ giao diện, ngôn ngữ trả lời của AI giữ nguyên");
  check(
    (await page.locator(".settings #set-appearance").innerText()).trim() === "Appearance" &&
      (await page.locator(".rail-btn[aria-label='Reading']").count()) === 1 &&
      (await page.locator(".rail-btn[aria-label='Graph']").count()) === 1 &&
      (await page.locator(".rail-btn[aria-label='Settings']").count()) === 1,
    "Giao diện tiếng Anh: cột icon, tiêu đề mục Cài đặt",
  );
  const settingsLeft = await vietnameseLines(".settings");
  check(settingsLeft.length === 0, "Trang Cài đặt không còn chữ tiếng Việt (trừ dữ liệu của bạn)", settingsLeft);
  await shot("23-en-settings");

  await page.locator(".rail-btn[aria-label='Reading']").click();
  await page.locator(".tab.is-home").click();
  await page.waitForSelector(`${V} .lib`);
  await page.locator(`${V} .tree-item`).first().click();
  check((await page.locator(`${V} .lib button`, { hasText: "Add PDF" }).count()) === 1, "Thư viện: nút “Add PDF”");
  const libraryLeft = await vietnameseLines(`${V} .lib`);
  check(libraryLeft.length === 0, "Thư viện không còn chữ tiếng Việt (trừ dữ liệu của bạn)", libraryLeft);
  await page.locator(rowOf(idA)).click();
  await sleep(300);
  await shot("23-en-library");

  await openPaper(idA);
  check(
    (await page.locator(`${V} .toolbar .tool[aria-label='Select text']`).count()) === 1 &&
      (await page.locator(`${V} .pr-input`).getAttribute("placeholder")) === "Ask about the paper… (Enter to send, Shift+Enter for a new line)",
    "Tab đọc: công cụ trên thanh đọc và ô hỏi bằng tiếng Anh",
  );
  const readerLeft = await vietnameseLines(`${V} .toolbar, ${V} .sidebar-tabs, ${V} .pr-chat-input`);
  check(readerLeft.length === 0, "Thanh công cụ, các tab bên, khung hỏi không còn chữ tiếng Việt", readerLeft);
  await shot("23-en-reader");
  await page.locator(`${V} .toolbar [aria-label="Export and file options"]`).click();
  const [enDownload] = await Promise.all([page.waitForEvent("download"), menuItem("Markdown: summary + annotations").click()]);
  const enMdPath = join(workDir, "exported-en.md");
  await enDownload.saveAs(enMdPath);
  const enMd = await readFile(enMdPath, "utf8");
  check(
    enDownload.suggestedFilename().endsWith(" - notes.md") && enMd.includes("Exported from Paper Reader on") && enMd.includes("## Annotations (") && enMd.includes("### Page ") && !enMd.includes("### Trang "),
    "File Markdown xuất ra bằng tiếng Anh (tên file, tiêu đề các phần)",
    { file: enDownload.suggestedFilename(), head: enMd.slice(0, 300) },
  );

  await page.locator(".rail-btn[aria-label='Graph']").click();
  await page.waitForSelector(".graph-screen canvas");
  const graphLeft = await vietnameseLines(".graph-screen .graph-tools");
  check(graphLeft.length === 0, "Màn hình Đồ thị: thanh công cụ không còn chữ tiếng Việt", graphLeft);
  await sleep(600);
  await shot("23-en-graph");

  const enError = (await (await fetch(`${base}/api/papers/bad!id/pdf`)).json()).error;
  check(enError === "Invalid paper ID.", "Thông báo lỗi của máy chủ bằng tiếng Anh", enError);
  await page.locator(".rail-btn[aria-label='Settings']").click();
  await page.locator("label[for=set-remote]").click();
  await waitFor(async () => (await api("remote")).listening, "mở cổng iPad", 10000);
  const pairHtml = await (await fetch(`${remoteBase}/`)).text();
  check(
    pairHtml.includes('<html lang="en"') && pairHtml.includes("Pair this device with your computer") && !VIETNAMESE.test(pairHtml),
    "Trang ghép nối iPad bằng tiếng Anh",
  );
  await page.waitForSelector(".settings .pair-meta", { timeout: 10000 });
  const remoteLeft = await vietnameseLines(".settings");
  check(remoteLeft.length === 0, "Mục Use on iPad (đang bật) không còn chữ tiếng Việt", remoteLeft);
  await page.locator(".settings .pair-card").scrollIntoViewIfNeeded();
  await sleep(300);
  await shot("23-en-settings-remote");
  await page.locator("label[for=set-remote]").click();
  await waitFor(async () => !(await api("remote")).enabled, "tắt Dùng trên iPad", 10000);

  // Đổi lại Tiếng Việt.
  await page.locator("#set-ui-language").selectOption("vi");
  await until(page, () => document.documentElement.lang === "vi" && !!document.querySelector(".settings #set-appearance"), "tải lại bằng tiếng Việt", 30000);
  check(
    (await page.locator(".settings #set-appearance").innerText()).trim() === "Giao diện" &&
      (await page.locator(".rail-btn[aria-label='Đọc báo']").count()) === 1 &&
      (await (await fetch(`${base}/api/papers/bad!id/pdf`)).json()).error === "Mã bài báo không hợp lệ.",
    "Đổi lại Tiếng Việt: giao diện và thông báo của máy chủ về tiếng Việt",
  );

  check(pageErrors.length === 0, "Không có lỗi JavaScript trên trang", pageErrors);
  check(consoleErrors.length === 0, "Không có lỗi trong console", consoleErrors);
  check(failedRequests.length === 0, "Không có yêu cầu nào tới máy chủ bị lỗi", failedRequests);
  check(dialogs.length === 0, "Không có hộp thoại confirm()/alert() của trình duyệt", dialogs);
} catch (error) {
  failures++;
  console.error("LỖI:", error);
  await page?.screenshot({ path: join(shotsDir, "failure.png") }).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await sleep(300);
  if (failures) console.log(`\n--- Nhật ký máy chủ ---\n${serverLog.join("").slice(-6000)}`);
  if (!process.env.E2E_KEEP) await rm(workDir, { recursive: true, force: true }).catch(() => {});
}

console.log(failures ? `\n${failures} kiểm tra KHÔNG đạt.` : "\nTất cả kiểm tra đều đạt.");
if (process.env.E2E_SHOTS) console.log(`Ảnh chụp màn hình: ${shotsDir}`);
process.exit(failures ? 1 : 0);

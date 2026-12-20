// Kiểm thử toàn bộ ứng dụng trong trình duyệt Edge thật (playwright-core, channel "msedge").
// Dùng Claude Code giả (test/fixtures/fake-claude.mjs) nên không tốn hạn mức gói Claude.
// Mọi thứ nằm trong một thư mục tạm: dữ liệu app, thư mục thư viện, Thùng rác giả (PAPER_READER_TRASH_DIR),
// hộp thoại chọn file giả (PAPER_READER_PICK_FILE); không mở File Explorer hay trình duyệt khác (PAPER_READER_NO_EXTERNAL).
//
// Chạy: pnpm -F paper-reader-app build && pnpm -F paper-reader-app e2e
// Biến môi trường: E2E_SHOTS=<thư mục lưu ảnh chụp màn hình>, E2E_HEADED=1 để xem trình duyệt, E2E_KEEP=1 giữ thư mục tạm.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..");
const toyPdf = join(here, "fixtures", "toy-paper.pdf");
const fakeClaude = join(appDir, "test", "fixtures", "fake-claude.mjs");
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
const folderName = "Digital Twin";
const folderDir = join(libraryDir, folderName);
const subName = "Mô phỏng";
const subDir = join(folderDir, subName);

const server = spawn(process.execPath, [join(appDir, "server", "main.ts"), "--no-open", "--port", String(port)], {
  cwd: appDir,
  env: {
    ...process.env,
    PAPER_READER_DATA_DIR: appData,
    PAPER_READER_LIBRARY_DIR: libraryDir,
    PAPER_READER_TRASH_DIR: trashDir,
    PAPER_READER_CLAUDE: fakeClaude,
    PAPER_READER_NO_OPEN: "1",
    PAPER_READER_NO_EXTERNAL: "1",
    PAPER_READER_PICK_FILE: `${sourceA}|${sourceB}`,
    // Cấu hình Claude Code giả: không đụng tới ~/.claude thật.
    CLAUDE_CONFIG_DIR: join(workDir, "claude-config"),
    APPDATA: join(workDir, "fake-appdata"),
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
  await page.waitForSelector(".settings .status-box.is-ok");
  check((await page.locator(".settings .status-box").innerText()).includes("9.9.9"), "Tìm thấy Claude Code (giả lập) và hiện phiên bản");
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

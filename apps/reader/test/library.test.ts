/*
 * Thư viện theo thư mục: tên thư mục hợp lệ, quét, theo dõi, thêm/chuyển/xóa bài, nhận lại bài khi file
 * bị đổi tên hay chuyển chỗ bằng File Explorer. Chỉ dùng thư mục tạm và Thùng rác giả.
 */
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inScope } from "../shared/types.ts";
import { Library } from "../server/library.ts";
import {
  isIgnoredEntry,
  isReservedName,
  parseRel,
  resolveInside,
  sanitizePdfFileName,
  scanLibrary,
  trashDefault,
  uniqueNames,
  validateFolderName,
} from "../server/libraryFs.ts";
import { SettingsStore } from "../server/settings.ts";
import { tempLibrary } from "./helpers.ts";

const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-folders-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Bản PDF khác nội dung (mỗi bài một file riêng). */
async function pdf(tag: string): Promise<Buffer> {
  return Buffer.concat([await readFile(FIXTURE_PDF), Buffer.from(`\n% ${tag}\n`)]);
}

async function waitFor<T>(check: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 8000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("Quá thời gian chờ.");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("Tên thư mục, tên file và đường dẫn", () => {
  it("chặn tên Windows không cho phép, chuẩn hóa khoảng trắng", () => {
    expect(validateFolderName("  Digital   Twin ")).toBe("Digital Twin");
    expect(validateFolderName("Song sinh số")).toBe("Song sinh số");
    expect(validateFolderName("Song sinh số".normalize("NFD"))).toBe("Song sinh số");
    for (const bad of ["", "   ", ".", "..", "a/b", "a\\b", "x:y", "why?", "a*", "<b>", "tab\u0001", ".git", "draft.", "CON", "con.txt", "LPT1", "nul"]) {
      expect(() => validateFolderName(bad), bad).toThrow();
    }
    expect(() => validateFolderName("x".repeat(101))).toThrow(/dài quá/);
    expect(() => validateFolderName(42)).toThrow();
    expect(isReservedName("Console")).toBe(false);
    expect(isReservedName("COM1.log")).toBe(true);
  });

  it("tên file kéo thả vào luôn an toàn và có đuôi .pdf", () => {
    expect(sanitizePdfFileName("C:\\Users\\x\\Downloads\\paper.PDF")).toBe("paper.pdf");
    expect(sanitizePdfFileName("../../etc/passwd")).toBe("passwd.pdf");
    expect(sanitizePdfFileName("a:b?c.pdf")).toBe("a_b_c.pdf");
    expect(sanitizePdfFileName("CON.pdf")).toBe("paper-CON.pdf");
    expect(sanitizePdfFileName(".hidden.pdf")).toBe("paper-hidden.pdf");
    expect(sanitizePdfFileName("")).toBe("paper.pdf");
    expect(sanitizePdfFileName("name. . ")).toBe("name.pdf");
    expect([...uniqueNames("bài.pdf", 3)]).toEqual(["bài.pdf", "bài (2).pdf", "bài (3).pdf"]);
  });

  it("đường dẫn tương đối: không cho ra ngoài, không quá sâu", () => {
    expect(parseRel("")).toEqual([]);
    expect(parseRel("Digital Twin/Sản xuất")).toEqual(["Digital Twin", "Sản xuất"]);
    expect(parseRel("a\\b//c")).toEqual(["a", "b", "c"]);
    for (const bad of ["../x", "a/../../b", "a/./b", "C:x", 5, "a|b"]) expect(() => parseRel(bad), String(bad)).toThrow();
    expect(() => parseRel("1/2/3/4/5/6/7")).toThrow(/sâu/);
    expect(isIgnoredEntry(".obsidian")).toBe(true);
    expect(isIgnoredEntry("~$draft.pdf")).toBe(true);
    expect(isIgnoredEntry("desktop.ini")).toBe(true);
    expect(isIgnoredEntry("$RECYCLE.BIN")).toBe(true);
    expect(isIgnoredEntry("Paper.pdf")).toBe(false);
  });

  it("phạm vi: thư mục gồm cả thư mục con, không phân biệt hoa thường", () => {
    expect(inScope("Digital Twin/Sản xuất", { kind: "folder", path: "digital twin" })).toBe(true);
    expect(inScope("Digital Twins", { kind: "folder", path: "Digital Twin" })).toBe(false);
    expect(inScope("", { kind: "unfiled" })).toBe(true);
    expect(inScope("a", { kind: "unfiled" })).toBe(false);
    expect(inScope("a/b", { kind: "all" })).toBe(true);
  });
});

describe("Quét thư mục thư viện", () => {
  it("chỉ lấy file .pdf, bỏ thư mục ẩn/hệ thống, không đi theo junction, tối đa 6 cấp", async () => {
    const root = join(tmp, "scan");
    const outside = join(tmp, "outside");
    await mkdir(join(root, "A", "B"), { recursive: true });
    await mkdir(join(root, ".hidden"), { recursive: true });
    await mkdir(join(root, "$RECYCLE.BIN"), { recursive: true });
    await mkdir(join(root, "1", "2", "3", "4", "5", "6", "7"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(root, "top.pdf"), "%PDF-1.4");
    await writeFile(join(root, "A", "B", "deep.PDF"), "%PDF-1.4");
    await writeFile(join(root, "A", "notes.txt"), "x");
    await writeFile(join(root, ".hidden", "secret.pdf"), "%PDF-1.4");
    await writeFile(join(root, "$RECYCLE.BIN", "gone.pdf"), "%PDF-1.4");
    await writeFile(join(root, "~$lock.pdf"), "x");
    await writeFile(join(root, "1", "2", "3", "4", "5", "6", "six.pdf"), "%PDF-1.4");
    await writeFile(join(root, "1", "2", "3", "4", "5", "6", "7", "seven.pdf"), "%PDF-1.4");
    await writeFile(join(outside, "escape.pdf"), "%PDF-1.4");
    await symlink(outside, join(root, "link"), "junction");

    const { folders, files } = await scanLibrary(root);
    expect(files.map((f) => `${f.folder}|${f.name}`).sort()).toEqual(["1/2/3/4/5/6|six.pdf", "A/B|deep.PDF", "|top.pdf"]);
    expect(folders).toContain("A/B");
    expect(folders).toContain("1/2/3/4/5/6");
    expect(folders).not.toContain("1/2/3/4/5/6/7");
    expect(folders.some((f) => f.startsWith(".") || f.startsWith("$") || f === "link")).toBe(false);

    // Đường dẫn đi qua junction ra ngoài thư viện bị chặn.
    await expect(resolveInside(root, "link")).rejects.toMatchObject({ status: 403 });
    await expect(resolveInside(root, "../outside")).rejects.toThrow();
    await expect(resolveInside(root, "Không có")).rejects.toMatchObject({ status: 404 });
    expect(await resolveInside(root, "A/B")).toEqual({ abs: join(root, "A", "B"), rel: "A/B" });
    expect(await resolveInside(root, "")).toEqual({ abs: root, rel: "" });
  });
});

describe("Thư viện: thư mục và bài báo", () => {
  let dataDir: string;
  let settings: SettingsStore;
  let library: Library;
  let root: string;
  let trashDir: string;

  beforeAll(async () => {
    dataDir = join(tmp, "data");
    settings = new SettingsStore(dataDir);
    ({ library, root, trashDir } = await tempLibrary(dataDir, settings));
  });
  afterAll(() => library.close());

  it("lần đầu: chưa có thư mục thì chưa tạo gì cho tới khi bạn xác nhận", async () => {
    const dir = join(tmp, "first-run", "Paper Reader Library");
    const store = new SettingsStore(join(tmp, "first-run-data"));
    const lib = new Library({ dataDir: join(tmp, "first-run-data"), settings: store, defaultRoot: async () => dir, trash: async () => {}, watch: false });
    try {
      await lib.ready;
      expect(await lib.info()).toMatchObject({ root: dir, exists: false, folders: [], papers: [] });
      expect(existsSync(dir)).toBe(false);
      await expect(lib.createFolder("", "X")).rejects.toMatchObject({ status: 409 });
      await expect(lib.setup("relative\\path")).rejects.toThrow(/đầy đủ/);
      expect((await lib.setup()).exists).toBe(true);
      expect(existsSync(dir)).toBe(true);
      expect((await store.get()).libraryDir).toBe(dir);
    } finally {
      lib.close();
    }
  });

  it("tạo, đổi tên, xóa thư mục; thư mục trên đĩa đổi theo", async () => {
    expect(await library.createFolder("", "Digital Twin")).toBe("Digital Twin");
    expect(await library.createFolder("Digital Twin", " Sản xuất ")).toBe("Digital Twin/Sản xuất");
    expect(existsSync(join(root, "Digital Twin", "Sản xuất"))).toBe(true);
    await expect(library.createFolder("", "digital twin")).rejects.toMatchObject({ status: 409 });
    await expect(library.createFolder("Không có", "X")).rejects.toMatchObject({ status: 404 });
    await expect(library.createFolder("", "CON")).rejects.toThrow(/dành riêng/);
    let parent = "";
    for (let i = 1; i <= 6; i++) parent = await library.createFolder(parent, `L${i}`);
    await expect(library.createFolder(parent, "L7")).rejects.toThrow(/sâu/);
    await library.deleteFolder("L1");
    expect(existsSync(join(root, "L1"))).toBe(false);

    expect(await library.renameFolder("Digital Twin/Sản xuất", "Sản xuất thông minh")).toBe("Digital Twin/Sản xuất thông minh");
    expect(existsSync(join(root, "Digital Twin", "Sản xuất thông minh"))).toBe(true);
    // Chỉ đổi hoa/thường.
    expect(await library.renameFolder("Digital Twin", "digital twin")).toBe("digital twin");
    expect(await readdir(root)).toContain("digital twin");
    expect(await library.renameFolder("digital twin", "Digital Twin")).toBe("Digital Twin");
    await expect(library.renameFolder("", "X")).rejects.toThrow(/Cài đặt/);
    expect((await library.info()).folders).toEqual(["Digital Twin", "Digital Twin/Sản xuất thông minh"]);
  });

  it("thêm bài: chép file (file gốc giữ nguyên), trùng tên thêm (2), file không phải PDF bị bỏ qua", async () => {
    const outside = join(tmp, "Downloads");
    await mkdir(outside, { recursive: true });
    const src = join(outside, "Tran - 2024 - Digital twin for CNC.pdf");
    await writeFile(src, await pdf("cnc"));
    await writeFile(join(outside, "fake.pdf"), "not a pdf");
    const result = await library.addFiles([src, join(outside, "fake.pdf"), join(outside, "missing.pdf")], "Digital Twin");
    expect(result.skipped).toEqual(["fake.pdf", "missing.pdf"]);
    expect(result.added).toHaveLength(1);
    expect(result.added[0]).toMatchObject({ title: "Digital twin for CNC", authors: "Tran", year: "2024", folder: "Digital Twin", titleSource: "file" });
    expect(existsSync(src)).toBe(true);
    expect(existsSync(join(root, "Digital Twin", "Tran - 2024 - Digital twin for CNC.pdf"))).toBe(true);

    const again = await library.addFiles([src], "Digital Twin");
    expect(again.added[0]).toMatchObject({ fileName: "Tran - 2024 - Digital twin for CNC (2).pdf" });
    expect(again.added[0]!.id).not.toBe(result.added[0]!.id);
    // File đã nằm trong thư viện: không chép thêm.
    const inside = await library.addFiles([join(root, "Digital Twin", "Tran - 2024 - Digital twin for CNC.pdf")], "");
    expect(inside.existing.map((p) => p.id)).toEqual([result.added[0]!.id]);
    expect(inside.added).toEqual([]);

    const uploaded = await library.addUpload(await pdf("up"), "..\\evil:name.pdf", "");
    expect(uploaded).toMatchObject({ fileName: "evil_name.pdf", folder: "" });
    await expect(library.addUpload(Buffer.from("hello"), "x.pdf", "")).rejects.toThrow(/không phải PDF/);
    await expect(library.addUpload(await pdf("x"), "x.pdf", "../..")).rejects.toThrow();
    expect(library.list().map((p) => p.id)).toEqual(expect.arrayContaining([uploaded.id, result.added[0]!.id, again.added[0]!.id]));
  });

  it("chuyển bài sang thư mục khác: file chuyển theo, trùng tên thêm (2); thư mục còn bài thì không xóa", async () => {
    const paper = library.list().find((p) => p.fileName === "Tran - 2024 - Digital twin for CNC (2).pdf")!;
    const moved = await library.move(paper.id, "Digital Twin/Sản xuất thông minh");
    expect(moved).toMatchObject({ folder: "Digital Twin/Sản xuất thông minh", fileName: "Tran - 2024 - Digital twin for CNC (2).pdf" });
    expect(existsSync(join(root, "Digital Twin", "Sản xuất thông minh", "Tran - 2024 - Digital twin for CNC (2).pdf"))).toBe(true);
    expect(existsSync(join(root, "Digital Twin", "Tran - 2024 - Digital twin for CNC (2).pdf"))).toBe(false);
    await expect(library.move(paper.id, "../outside")).rejects.toThrow();

    // Đổi tên thư mục cha: đường dẫn bài cập nhật theo, mã bài giữ nguyên.
    await library.renameFolder("Digital Twin/Sản xuất thông minh", "CNC");
    expect((await library.get(paper.id))!).toMatchObject({ folder: "Digital Twin/CNC" });
    expect((await library.get(paper.id))!.missing).toBeUndefined();
    expect(await library.pdfPath(paper.id)).toBe(join(root, "Digital Twin", "CNC", "Tran - 2024 - Digital twin for CNC (2).pdf"));

    await expect(library.deleteFolder("Digital Twin/CNC")).rejects.toThrow(/còn 1 bài/);
    await writeFile(join(root, "Digital Twin", "CNC", "notes.docx"), "x");
    await library.move(paper.id, "");
    await expect(library.deleteFolder("Digital Twin/CNC")).rejects.toThrow(/notes\.docx/);
    await unlink(join(root, "Digital Twin", "CNC", "notes.docx"));
    await writeFile(join(root, "Digital Twin", "CNC", "desktop.ini"), "[.ShellClassInfo]");
    await library.deleteFolder("Digital Twin/CNC");
    expect(existsSync(join(root, "Digital Twin", "CNC"))).toBe(false);
  });

  it("xóa bài: file vào Thùng rác, dữ liệu giữ lại; khôi phục từ Thùng rác thì bài trở lại", async () => {
    const paper = library.list().find((p) => p.fileName === "evil_name.pdf")!;
    await library.updateStats(paper.id, { turns: 3 });
    await library.trash(paper.id);
    expect(existsSync(join(root, "evil_name.pdf"))).toBe(false);
    expect(await readdir(trashDir)).toContain("evil_name.pdf");
    expect(library.list().map((p) => p.id)).not.toContain(paper.id);
    expect(library.missingPapers().map((p) => p.id)).toContain(paper.id);
    expect((await library.info()).missing).toBe(1);

    await rename(join(trashDir, "evil_name.pdf"), join(root, "evil_name.pdf"));
    await library.refresh();
    expect(library.list().find((p) => p.id === paper.id)).toMatchObject({ turns: 3, fileName: "evil_name.pdf" });
    expect((await library.info()).missing).toBe(0);
  });

  it("đổi tên, chuyển file bằng File Explorer (kể cả sau khi đã ghi chú thích): vẫn là bài cũ; file chép thêm là bài mới", async () => {
    const paper = library.list().find((p) => p.fileName === "Tran - 2024 - Digital twin for CNC.pdf")!;
    await library.rename(paper.id, "CNC twin (tên tôi đặt)");
    const oldPath = join(root, "Digital Twin", "Tran - 2024 - Digital twin for CNC.pdf");
    // Ghi chú thích chỉ nối thêm vào cuối file.
    await appendFile(oldPath, "\n% incremental update\n");
    await mkdir(join(root, "Đã đọc"), { recursive: true });
    const newPath = join(root, "Đã đọc", "cnc-renamed.pdf");
    await rename(oldPath, newPath);
    await library.refresh();
    const after = (await library.get(paper.id))!;
    expect(after).toMatchObject({ folder: "Đã đọc", fileName: "cnc-renamed.pdf", title: "CNC twin (tên tôi đặt)", titleSource: "user" });
    expect(after.missing).toBeUndefined();

    // Bản chép thêm (file gốc vẫn còn): là bài mới.
    await copyFile(newPath, join(root, "copy of cnc.pdf"));
    await library.refresh();
    const copies = library.list().filter((p) => p.fileName === "copy of cnc.pdf");
    expect(copies).toHaveLength(1);
    expect(copies[0]!.id).not.toBe(paper.id);

    // File bị xóa bằng File Explorer: ẩn đi, dữ liệu giữ lại cho tới khi dọn.
    await unlink(join(root, "copy of cnc.pdf"));
    await library.refresh();
    expect(library.missingPapers().map((p) => p.id)).toContain(copies[0]!.id);
    await library.forget(copies[0]!.id);
    expect(library.missingPapers()).toEqual([]);
    expect(existsSync(library.paperDir(copies[0]!.id))).toBe(false);
  });

  it("file .pdf không phải PDF thật và file đang tải về bị bỏ qua", async () => {
    await writeFile(join(root, "fake.pdf"), "<html>not a pdf</html>");
    await writeFile(join(root, "download.pdf.crdownload"), "%PDF-1.4 partial");
    await library.refresh();
    expect(library.list().some((p) => p.fileName === "fake.pdf" || p.fileName.includes("crdownload"))).toBe(false);
  });

  it("tự nhận file lưu thẳng vào thư mục (theo dõi thư mục)", async () => {
    const watchedData = join(tmp, "watched");
    const store = new SettingsStore(watchedData);
    const { library: watched, root: watchedRoot } = await tempLibrary(watchedData, store, { watch: true });
    try {
      await mkdir(join(watchedRoot, "Mới tải về"), { recursive: true });
      await writeFile(join(watchedRoot, "Mới tải về", "Nguyen - 2026 - Fresh download.pdf"), await pdf("fresh"));
      const found = await waitFor(() => watched.list().find((p) => p.title === "Fresh download"));
      expect(found).toMatchObject({ folder: "Mới tải về", authors: "Nguyen", year: "2026" });
      expect((await watched.info()).folders).toContain("Mới tải về");
    } finally {
      watched.close();
    }
  });
});

describe("Thùng rác", () => {
  it("biến PAPER_READER_TRASH_DIR (dùng trong test) chuyển file vào thư mục đó, không ghi đè", async () => {
    const dir = join(tmp, "fake-trash");
    const file = join(tmp, "to-trash.pdf");
    const saved = process.env.PAPER_READER_TRASH_DIR;
    process.env.PAPER_READER_TRASH_DIR = dir;
    try {
      await writeFile(file, "%PDF-1.4 one");
      await trashDefault(file);
      await writeFile(file, "%PDF-1.4 two");
      await trashDefault(file);
      expect(existsSync(file)).toBe(false);
      expect((await readdir(dir)).sort()).toEqual(["to-trash (2).pdf", "to-trash.pdf"]);
    } finally {
      if (saved === undefined) delete process.env.PAPER_READER_TRASH_DIR;
      else process.env.PAPER_READER_TRASH_DIR = saved;
    }
  });
});

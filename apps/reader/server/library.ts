/*
 * Thư viện bài báo = một thư mục trên máy (mặc định Documents\Paper Reader Library).
 * Mỗi file PDF trong thư mục (và các thư mục con, tối đa 6 cấp) là một bài. Thư mục trên đĩa là nguồn gốc:
 * tạo/đổi tên thư mục, thêm/chuyển/xóa bài trong phần mềm thì đĩa đổi theo; đổi bằng File Explorer
 * (kể cả lưu PDF tải về thẳng vào thư mục) thì phần mềm tự cập nhật.
 *
 * Dữ liệu riêng của từng bài (hỏi đáp, chú thích, đồ thị) nằm trong thư mục dữ liệu của phần mềm:
 * papers/<id>/. Bài được nhận ra theo đường dẫn file; file bị đổi tên hay chuyển chỗ bằng File Explorer
 * thì nhận lại theo dấu vân tay phần đầu file (ghi chú thích vào PDF chỉ nối thêm vào cuối file).
 *
 * An toàn: không bao giờ ghi đè file có sẵn (trùng tên thì thêm " (2)"); thêm bài là chép file;
 * xóa bài là đưa file vào Thùng rác; xóa thư mục chỉ khi thư mục không còn file nào.
 */
import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { t } from "../shared/i18n.ts";
import { type LibraryInfo, type PaperRecord, TITLE_PRIORITY, type TitleSource } from "../shared/types.ts";
import { RequestError } from "./errors.ts";
import {
  copyUnique,
  FINGERPRINT_BYTES,
  fingerprint,
  isInside,
  looksLikePdf,
  MAX_FOLDER_DEPTH,
  moveUnique,
  parseRel,
  pathKey,
  readHead,
  resolveInside,
  sanitizePdfFileName,
  type ScannedPdf,
  scanLibrary,
  toRel,
  validateFolderName,
  writeUnique,
} from "./libraryFs.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, writeJson } from "./storage.ts";

/** Bản ghi đầy đủ lưu ở papers/<id>/meta.json (có đường dẫn file, không gửi nguyên cho giao diện). */
export interface StoredPaper extends PaperRecord {
  /** Đường dẫn tuyệt đối của file PDF. */
  path: string;
  /** sha256 của `fpLen` byte đầu file (để nhận lại bài khi file bị đổi tên hoặc chuyển chỗ). */
  fp: string;
  fpLen: number;
  mtimeMs: number;
  /** File không còn trong thư viện (bị xóa hoặc chuyển ra ngoài). Dữ liệu của bài vẫn giữ. */
  missing?: boolean;
  /** Paper Reader đã đưa file vào Thùng rác lúc này. */
  trashedAt?: string;
}

const ID_RE = /^f-[a-z0-9]{6,32}$/;
const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export function isValidPaperId(id: string): boolean {
  return ID_RE.test(id);
}

function newPaperId(): string {
  let out = "";
  for (const byte of randomBytes(10)) out += ID_ALPHABET[byte % 36];
  return `f-${out}`;
}

export function toPublic(paper: StoredPaper): PaperRecord {
  const { path: _path, fp: _fp, fpLen: _fpLen, mtimeMs: _mtime, missing: _missing, trashedAt: _trashed, ...rest } = paper;
  return rest;
}

/**
 * Tên file thành tên bài. Nhận dạng mẫu "Tác giả - Năm - Tiêu đề.pdf" (Zotero, Mendeley hay đặt như vậy);
 * tên khác thì dùng nguyên tên (dấu gạch dưới thành khoảng trắng).
 */
export function parseFileName(fileName: string): { title: string; authors?: string; year?: string } {
  const stem = fileName.replace(/\.pdf$/i, "").trim();
  const match = /^(.+?) - ((?:1[5-9]|2\d)\d\d|n\.d\.) - (.+)$/.exec(stem);
  if (match) return { authors: match[1]!.trim(), year: match[2], title: match[3]!.trim() };
  const title = (stem.includes(" ") ? stem : stem.replace(/_+/g, " ")).replace(/\s+/g, " ").trim();
  return { title: title || stem || fileName };
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Lỗi file đang bị ứng dụng khác giữ → thông báo dễ hiểu. */
function busyError(error: unknown, what: "file" | "folder"): Error {
  const code = errnoCode(error);
  if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
    return new RequestError(
      what === "file"
        ? t("File đang được mở trong ứng dụng khác (ví dụ Foxit, Acrobat). Hãy đóng file rồi thử lại.")
        : t("Có file trong thư mục đang được mở ở ứng dụng khác. Hãy đóng file rồi thử lại."),
      409,
    );
  }
  if (code === "ENOENT") {
    return new RequestError(
      what === "file" ? t("Không tìm thấy file (có thể vừa bị đổi tên hoặc xóa).") : t("Không tìm thấy thư mục (có thể vừa bị đổi tên hoặc xóa)."),
      404,
    );
  }
  return error as Error;
}

/**
 * Đổi tên thư mục của người dùng, thử lại khi Windows báo bận (phần mềm diệt virus đang quét).
 * Khác renameWithRetry (dùng cho file tạm): không bao giờ xóa gì khi lỗi.
 */
async function renameUserFolder(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = errnoCode(error);
      if (attempt < 5 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await new Promise((done) => setTimeout(done, 100 * (attempt + 1)));
        continue;
      }
      throw busyError(error, "folder");
    }
  }
}

/** Số file thật trong thư mục (bỏ qua desktop.ini, Thumbs.db); symlink cũng tính là file để không xóa nhầm. */
async function countFiles(dir: string): Promise<{ count: number; sample?: string }> {
  let count = 0;
  let sample: string | undefined;
  const walk = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        await walk(join(path, entry.name));
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (lower === "desktop.ini" || lower === "thumbs.db") continue;
      count++;
      sample ??= entry.name;
    }
  };
  await walk(dir);
  return { count, sample };
}

export interface LibraryDeps {
  dataDir: string;
  settings: SettingsStore;
  /** Thư mục thư viện mặc định (khi Cài đặt để trống và không có biến PAPER_READER_LIBRARY_DIR). */
  defaultRoot: () => Promise<string>;
  /** Đưa file vào Thùng rác. */
  trash: (path: string) => Promise<void>;
  /** Chờ việc ghi chú thích vào file của bài xong (trước khi chuyển hay xóa file). */
  settleFile?: (id: string) => Promise<void>;
  /** Thư viện vừa thay đổi (để báo giao diện). */
  onChange?: (rev: number) => void;
  /** Theo dõi thư mục bằng fs.watch (mặc định: có). */
  watch?: boolean;
  /** Quét lại định kỳ (ms), phòng khi fs.watch bỏ sót. */
  rescanMs?: number;
}

export interface AddResult {
  added: PaperRecord[];
  /** File đã có sẵn trong thư viện (không chép thêm). */
  existing: PaperRecord[];
  /** Tên các file bỏ qua (không phải PDF hoặc không đọc được). */
  skipped: string[];
}

export class Library {
  readonly papersDir: string;
  /** Xong khi đã nạp dữ liệu và quét thư mục lần đầu. */
  readonly ready: Promise<void>;
  readonly #deps: LibraryDeps;
  readonly #papers = new Map<string, StoredPaper>();
  readonly #byPath = new Map<string, string>();
  /** File .pdf không phải PDF thật (khóa đường dẫn → kích thước|thời điểm sửa), để khỏi đọc lại mỗi lần quét. */
  readonly #rejected = new Map<string, string>();
  #root = "";
  #rootExists = false;
  #folders: string[] = [];
  #rev = 0;
  #chain: Promise<unknown> = Promise.resolve();
  #pendingScan: Promise<void> | null = null;
  #watcher: FSWatcher | null = null;
  #watchTimer: ReturnType<typeof setTimeout> | null = null;
  #interval: ReturnType<typeof setInterval> | null = null;
  #closed = false;

  constructor(deps: LibraryDeps) {
    this.#deps = deps;
    this.papersDir = join(deps.dataDir, "papers");
    this.ready = this.#init();
    this.ready.catch((error) => console.error(error));
  }

  async #init(): Promise<void> {
    await this.#loadMetas();
    await this.#resolveRoot();
    await this.refresh();
    this.#startWatching();
  }

  async #loadMetas(): Promise<void> {
    let ids: string[] = [];
    try {
      ids = (await readdir(this.papersDir)).filter(isValidPaperId);
    } catch {
      return;
    }
    const metas = await Promise.all(ids.map((id) => readJson<StoredPaper | null>(join(this.papersDir, id, "meta.json"), null).catch(() => null)));
    for (const meta of metas) {
      if (!meta || !isValidPaperId(meta.id) || typeof meta.path !== "string" || !isAbsolute(meta.path)) continue;
      meta.titleSource ??= "file";
      meta.folder ??= "";
      this.#papers.set(meta.id, meta);
      this.#byPath.set(pathKey(meta.path), meta.id);
    }
  }

  async #resolveRoot(): Promise<void> {
    const configured = (await this.#deps.settings.get()).libraryDir;
    const root = configured || process.env.PAPER_READER_LIBRARY_DIR || (await this.#deps.defaultRoot());
    this.#root = resolve(root);
    this.#rootExists = await isDirectory(this.#root);
  }

  // ---------- Đường dẫn dữ liệu của bài ----------

  paperDir(id: string): string {
    if (!isValidPaperId(id)) throw new Error(t("Mã bài báo không hợp lệ: {id}", { id }));
    return join(this.papersDir, id);
  }

  #metaPath(id: string): string {
    return join(this.paperDir(id), "meta.json");
  }

  annotationsPath(id: string): string {
    return join(this.paperDir(id), "annotations.json");
  }

  chatPath(id: string): string {
    return join(this.paperDir(id), "chat.json");
  }

  // ---------- Đọc ----------

  get root(): string {
    return this.#root;
  }

  async info(): Promise<LibraryInfo> {
    await this.ready;
    return {
      root: this.#root,
      exists: this.#rootExists,
      folders: [...this.#folders],
      papers: this.list(),
      missing: this.missingPapers().length,
      rev: this.#rev,
    };
  }

  #visible(paper: StoredPaper): boolean {
    return !paper.missing && this.#rootExists && isInside(this.#root, paper.path);
  }

  /** Các bài đang có trong thư viện, bài thêm gần đây trước. */
  list(): PaperRecord[] {
    return [...this.#papers.values()]
      .filter((p) => this.#visible(p))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
      .map(toPublic);
  }

  /** Bài còn dữ liệu nhưng file đã không còn trong thư viện (chỉ tính bài từng nằm trong thư mục thư viện hiện tại). */
  missingPapers(): StoredPaper[] {
    return [...this.#papers.values()].filter((p) => p.missing && this.#rootExists && isInside(this.#root, p.path));
  }

  /** Bản ghi của bài (kể cả bài có file đã bị xóa: dữ liệu vẫn còn). */
  async get(id: string): Promise<StoredPaper | null> {
    await this.ready;
    return this.#papers.get(id) ?? null;
  }

  /** Đường dẫn file PDF để đọc; null nếu file không còn. */
  async pdfPath(id: string): Promise<string | null> {
    const paper = await this.get(id);
    if (!paper || paper.missing) return null;
    if ((await stat(paper.path).catch(() => null))?.isFile()) return paper.path;
    // File vừa bị đổi tên/chuyển chỗ: quét lại để nhận lại bài.
    await this.refresh();
    const again = this.#papers.get(id);
    if (!again || again.missing) return null;
    return (await stat(again.path).catch(() => null))?.isFile() ? again.path : null;
  }

  async readPdf(id: string): Promise<Buffer | null> {
    const path = await this.pdfPath(id);
    if (!path) return null;
    try {
      return await readFile(path);
    } catch {
      return null;
    }
  }

  // ---------- Cập nhật thông tin bài ----------

  #write(paper: StoredPaper): Promise<void> {
    return writeJson(this.#metaPath(paper.id), paper);
  }

  #bump(): void {
    this.#rev++;
    try {
      this.#deps.onChange?.(this.#rev);
    } catch {
      // Bỏ qua lỗi của bên nghe.
    }
  }

  async touch(id: string): Promise<StoredPaper | null> {
    const paper = await this.get(id);
    if (!paper) return null;
    paper.lastOpenedAt = new Date().toISOString();
    await this.#write(paper);
    this.#bump();
    return paper;
  }

  /** Bạn tự đặt tên bài: luôn được giữ, không bị tên đoán tự động ghi đè. */
  async rename(id: string, title: string): Promise<StoredPaper | null> {
    const paper = await this.get(id);
    if (!paper) return null;
    const clean = title.replace(/\s+/g, " ").trim().slice(0, 300);
    if (clean) {
      paper.title = clean;
      paper.titleSource = "user";
    }
    await this.#write(paper);
    this.#bump();
    return paper;
  }

  /**
   * Tên, tác giả, năm đoán được (từ trang đầu PDF, hoặc Claude đọc khi dựng đồ thị).
   * Chỉ thay tên khi nguồn mới đáng tin bằng hoặc hơn nguồn hiện tại; tên bạn tự sửa luôn được giữ.
   */
  async setMetadata(id: string, meta: { title?: string; authors?: string; year?: string }, source: Exclude<TitleSource, "user">): Promise<StoredPaper | null> {
    const paper = await this.get(id);
    if (!paper) return null;
    let changed = false;
    const title = meta.title?.replace(/\s+/g, " ").trim().slice(0, 300);
    if (title && title.length >= 4 && TITLE_PRIORITY[source] >= TITLE_PRIORITY[paper.titleSource] && title !== paper.title) {
      paper.title = title;
      paper.titleSource = source;
      changed = true;
    }
    const authors = meta.authors?.replace(/\s+/g, " ").trim().slice(0, 300);
    if (authors && (source === "ai" || !paper.authors) && authors !== paper.authors) {
      paper.authors = authors;
      changed = true;
    }
    const year = meta.year?.trim();
    if (year && /^(1[5-9]|2\d)\d\d$/.test(year) && (source === "ai" || !paper.year) && year !== paper.year) {
      paper.year = year;
      changed = true;
    }
    if (changed) {
      await this.#write(paper);
      this.#bump();
    }
    return paper;
  }

  /** Số liệu hiển thị trong danh sách (số khái niệm, số lượt hỏi đáp, số chú thích...). */
  async updateStats(id: string, patch: Partial<Pick<PaperRecord, "concepts" | "oneLiner" | "turns" | "annotations">>): Promise<void> {
    const paper = await this.get(id);
    if (!paper) return;
    const record = paper as unknown as Record<string, unknown>;
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === 0 || value === "") {
        if (record[key] !== undefined) {
          delete record[key];
          changed = true;
        }
      } else if (record[key] !== value) {
        record[key] = value;
        changed = true;
      }
    }
    if (!changed) return;
    await this.#write(paper);
    this.#bump();
  }

  // ---------- Quét thư mục ----------

  /** Chạy lần lượt: các lần quét và các thao tác trên file không chen vào nhau. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#chain.catch(() => {}).then(task);
    this.#chain = run.catch(() => {});
    return run;
  }

  /** Quét lại thư mục thư viện (gộp các yêu cầu liên tiếp thành một lần quét). */
  refresh(): Promise<void> {
    if (this.#pendingScan) return this.#pendingScan;
    const scan = this.#exclusive(async () => {
      this.#pendingScan = null;
      await this.#scan();
    });
    this.#pendingScan = scan;
    return scan;
  }

  async #scan(): Promise<void> {
    const root = this.#root;
    if (!(await isDirectory(root))) {
      if (this.#rootExists || this.#folders.length) {
        this.#rootExists = false;
        this.#folders = [];
        this.#bump();
      }
      return;
    }
    const { folders, files } = await scanLibrary(root);
    let changed = !this.#rootExists || folders.length !== this.#folders.length || folders.some((f, i) => f !== this.#folders[i]);
    this.#rootExists = true;
    this.#folders = folders;

    const writes = new Set<StoredPaper>();
    const matched = new Set<string>();
    const unmatched: ScannedPdf[] = [];
    for (const file of files) {
      const id = this.#byPath.get(pathKey(file.abs));
      const paper = id ? this.#papers.get(id) : undefined;
      if (!paper) {
        unmatched.push(file);
        continue;
      }
      matched.add(paper.id);
      if (paper.missing) {
        delete paper.missing;
        delete paper.trashedAt;
        writes.add(paper);
      }
      if (paper.folder !== file.folder || paper.fileName !== file.name || paper.path !== file.abs) {
        paper.folder = file.folder;
        paper.fileName = file.name;
        paper.path = file.abs;
        if (paper.titleSource === "file") paper.title = parseFileName(file.name).title;
        writes.add(paper);
      }
      if (paper.size !== file.size || paper.mtimeMs !== file.mtimeMs) {
        paper.size = file.size;
        paper.mtimeMs = file.mtimeMs;
        // Phần đầu file có thể đã đổi (ứng dụng khác lưu lại cả file): tính lại dấu vân tay.
        const head = await readHead(file.abs).catch(() => null);
        if (head) {
          paper.fp = fingerprint(head);
          paper.fpLen = Math.min(head.length, FINGERPRINT_BYTES);
        }
        writes.add(paper);
      }
    }

    // Bài có file vừa biến mất khỏi chỗ cũ (và bài đã mất từ trước): có thể được nhận lại theo dấu vân tay.
    const candidates = [...this.#papers.values()].filter((p) => !matched.has(p.id) && isInside(root, p.path));
    for (const file of unmatched) {
      const key = pathKey(file.abs);
      const stamp = `${file.size}|${file.mtimeMs}`;
      if (this.#rejected.get(key) === stamp) continue;
      // File đang bị ứng dụng khác ghi (đang tải về) có thể chưa đọc được: lần quét sau thử lại.
      const head = await readHead(file.abs).catch(() => null);
      if (!head) continue;
      if (!looksLikePdf(head)) {
        this.#rejected.set(key, stamp);
        continue;
      }
      this.#rejected.delete(key);
      const moved = this.#findMoved(candidates, file, head);
      if (moved) {
        candidates.splice(candidates.indexOf(moved), 1);
        this.#relink(moved, file, head);
        matched.add(moved.id);
        writes.add(moved);
        continue;
      }
      writes.add(this.#create(file, head));
    }
    for (const paper of candidates) {
      if (paper.missing) continue;
      paper.missing = true;
      writes.add(paper);
    }
    if (writes.size) {
      await Promise.all([...writes].map((p) => this.#write(p)));
      changed = true;
    }
    if (changed) this.#bump();
  }

  /** Bài có file bị đổi tên/chuyển chỗ: cùng dấu vân tay phần đầu file. Ưu tiên bài vừa mất (chưa đánh dấu) và cùng tên file. */
  #findMoved(candidates: StoredPaper[], file: ScannedPdf, head: Buffer): StoredPaper | undefined {
    const hashes = new Map<number, string>();
    let best: StoredPaper | undefined;
    let bestScore = -1;
    for (const paper of candidates) {
      if (!paper.fp || !paper.fpLen || paper.fpLen > head.length) continue;
      let hash = hashes.get(paper.fpLen);
      if (!hash) {
        hash = fingerprint(head, paper.fpLen);
        hashes.set(paper.fpLen, hash);
      }
      if (hash !== paper.fp) continue;
      const score = (paper.missing ? 0 : 2) + (paper.fileName.toLowerCase() === file.name.toLowerCase() ? 1 : 0);
      if (score > bestScore) {
        best = paper;
        bestScore = score;
      }
    }
    return best;
  }

  #setPath(paper: StoredPaper, path: string): void {
    const oldKey = pathKey(paper.path);
    if (this.#byPath.get(oldKey) === paper.id) this.#byPath.delete(oldKey);
    paper.path = path;
    paper.fileName = basename(path).normalize("NFC");
    paper.folder = toRel(this.#root, dirname(path));
    if (paper.titleSource === "file") paper.title = parseFileName(paper.fileName).title;
    this.#byPath.set(pathKey(path), paper.id);
  }

  #relink(paper: StoredPaper, file: ScannedPdf, head: Buffer): void {
    this.#setPath(paper, file.abs);
    paper.size = file.size;
    paper.mtimeMs = file.mtimeMs;
    paper.fp = fingerprint(head);
    paper.fpLen = Math.min(head.length, FINGERPRINT_BYTES);
    delete paper.missing;
    delete paper.trashedAt;
  }

  #create(file: ScannedPdf, head: Uint8Array): StoredPaper {
    let id = newPaperId();
    while (this.#papers.has(id)) id = newPaperId();
    const parsed = parseFileName(file.name);
    const paper: StoredPaper = {
      id,
      title: parsed.title,
      titleSource: "file",
      ...(parsed.authors ? { authors: parsed.authors } : {}),
      ...(parsed.year && parsed.year !== "n.d." ? { year: parsed.year } : {}),
      fileName: file.name,
      folder: file.folder,
      size: file.size,
      addedAt: new Date().toISOString(),
      path: file.abs,
      fp: fingerprint(head),
      fpLen: Math.min(head.length, FINGERPRINT_BYTES),
      mtimeMs: file.mtimeMs,
    };
    this.#papers.set(id, paper);
    this.#byPath.set(pathKey(file.abs), id);
    return paper;
  }

  // ---------- Theo dõi thư mục ----------

  #startWatching(): void {
    this.#stopWatching();
    if (this.#closed) return;
    if (this.#deps.watch !== false && this.#rootExists) {
      try {
        const watcher = watch(this.#root, { recursive: true }, (_event, filename) => {
          // File tạm khi trình duyệt đang tải về: chưa cần quét (lúc đổi tên thành .pdf sẽ có sự kiện khác).
          if (typeof filename === "string" && /\.(crdownload|part|partial|download|tmp)$/i.test(filename)) return;
          this.#scheduleScan(400);
        });
        watcher.on("error", () => {
          watcher.close();
          if (this.#watcher === watcher) this.#watcher = null;
          this.#scheduleScan(400);
        });
        this.#watcher = watcher;
      } catch {
        this.#watcher = null;
      }
    }
    this.#interval = setInterval(() => {
      void this.refresh().then(() => {
        if (!this.#watcher && this.#rootExists && this.#deps.watch !== false && !this.#closed) this.#startWatching();
      });
    }, this.#deps.rescanMs ?? 60_000);
    this.#interval.unref?.();
  }

  #stopWatching(): void {
    this.#watcher?.close();
    this.#watcher = null;
    if (this.#interval) clearInterval(this.#interval);
    this.#interval = null;
    if (this.#watchTimer) clearTimeout(this.#watchTimer);
    this.#watchTimer = null;
  }

  #scheduleScan(delay: number): void {
    if (this.#closed) return;
    if (this.#watchTimer) clearTimeout(this.#watchTimer);
    this.#watchTimer = setTimeout(() => {
      this.#watchTimer = null;
      void this.refresh();
    }, delay);
    this.#watchTimer.unref?.();
  }

  /** Dừng theo dõi thư mục (khi tắt phần mềm, trong test). */
  close(): void {
    this.#closed = true;
    this.#stopWatching();
  }

  // ---------- Thư mục thư viện ----------

  /** Tạo thư mục thư viện (lần đầu) hoặc chuyển sang thư mục khác; ghi vào Cài đặt. */
  async setup(dir?: string): Promise<LibraryInfo> {
    await this.ready;
    const raw = dir ?? this.#root;
    if (!isAbsolute(raw)) throw new RequestError(t("Đường dẫn thư mục phải là đường dẫn đầy đủ (ví dụ D:\\Bài báo)."));
    const target = resolve(raw);
    try {
      await mkdir(target, { recursive: true });
    } catch {
      throw new RequestError(t("Không tạo được thư mục thư viện ở đó (kiểm tra quyền ghi)."), 400);
    }
    if (!(await isDirectory(target))) throw new RequestError(t("Đường dẫn đó không phải thư mục."), 400);
    await this.#deps.settings.update({ libraryDir: target });
    await this.reload();
    return this.info();
  }

  /** Đọc lại thư mục thư viện từ Cài đặt (sau khi đổi), quét lại và theo dõi lại. */
  async reload(): Promise<void> {
    await this.ready;
    await this.#exclusive(async () => {
      await this.#resolveRoot();
      await this.#scan();
    });
    this.#bump();
    this.#startWatching();
  }

  #requireRoot(): string {
    if (!this.#rootExists) throw new RequestError(t("Chưa có thư mục thư viện. Hãy tạo thư viện trước."), 409);
    return this.#root;
  }

  #papersUnder(dir: string): StoredPaper[] {
    return [...this.#papers.values()].filter((p) => isInside(dir, p.path));
  }

  async createFolder(parent: unknown, name: unknown): Promise<string> {
    await this.ready;
    return this.#exclusive(async () => {
      const root = this.#requireRoot();
      const base = await resolveInside(root, parent);
      const clean = validateFolderName(name);
      if (parseRel(base.rel).length + 1 > MAX_FOLDER_DEPTH) throw new RequestError(t("Thư mục lồng nhau quá sâu (tối đa {max} cấp).", { max: MAX_FOLDER_DEPTH }));
      try {
        await mkdir(join(base.abs, clean));
      } catch (error) {
        if (errnoCode(error) === "EEXIST") throw new RequestError(t("Đã có thư mục tên này."), 409);
        throw error;
      }
      await this.#scan();
      return base.rel ? `${base.rel}/${clean}` : clean;
    });
  }

  async renameFolder(rel: unknown, name: unknown): Promise<string> {
    await this.ready;
    const root = this.#requireRoot();
    const dir = await resolveInside(root, rel);
    if (!dir.rel) throw new RequestError(t("Muốn đổi thư mục thư viện, hãy vào Cài đặt."));
    const clean = validateFolderName(name);
    const parentRel = dir.rel.split("/").slice(0, -1).join("/");
    const result = parentRel ? `${parentRel}/${clean}` : clean;
    const target = join(dirname(dir.abs), clean);
    if (basename(dir.abs) === clean) return dir.rel;
    // Ghi nốt chú thích của các bài trong thư mục trước khi đổi tên.
    await Promise.all(this.#papersUnder(dir.abs).map((p) => this.#deps.settleFile?.(p.id)));
    return this.#exclusive(async () => {
      // Chỉ đổi hoa/thường (Windows coi là cùng tên) thì không cần kiểm tra trùng.
      if (pathKey(target) !== pathKey(dir.abs) && (await lstat(target).then(() => true, () => false))) {
        throw new RequestError(t("Đã có thư mục tên này."), 409);
      }
      await renameUserFolder(dir.abs, target);
      const writes: Promise<void>[] = [];
      for (const paper of this.#papersUnder(dir.abs)) {
        this.#setPath(paper, join(target, relative(dir.abs, paper.path)));
        writes.push(this.#write(paper));
      }
      await Promise.all(writes);
      await this.#scan();
      this.#bump();
      return result;
    });
  }

  /** Xóa thư mục: chỉ khi không còn file nào bên trong (thư mục con rỗng thì được). */
  async deleteFolder(rel: unknown): Promise<void> {
    await this.ready;
    await this.#exclusive(async () => {
      const root = this.#requireRoot();
      const dir = await resolveInside(root, rel);
      if (!dir.rel) throw new RequestError(t("Không xóa thư mục thư viện ở đây."));
      const papers = this.#papersUnder(dir.abs).filter((p) => !p.missing).length;
      if (papers) throw new RequestError(t("Thư mục còn {n} bài. Hãy chuyển hoặc xóa các bài trước.", { n: papers }), 409);
      const { count, sample } = await countFiles(dir.abs);
      if (count) {
        throw new RequestError(t("Thư mục còn {n} file khác (ví dụ \"{sample}\"). Paper Reader chỉ xóa thư mục trống; bạn có thể tự xóa trong File Explorer.", { n: count, sample: sample ?? "" }), 409);
      }
      try {
        await rm(dir.abs, { recursive: true });
      } catch (error) {
        throw busyError(error, "folder");
      }
      await this.#scan();
    });
  }

  // ---------- Thêm, chuyển, xóa bài ----------

  /** Chép các file PDF vào thư mục (file gốc giữ nguyên). File đã nằm trong thư viện thì không chép thêm. */
  async addFiles(paths: readonly string[], folder: unknown): Promise<AddResult> {
    await this.ready;
    return this.#exclusive(async () => {
      const root = this.#requireRoot();
      const dir = await resolveInside(root, folder);
      const result: AddResult = { added: [], existing: [], skipped: [] };
      let rescanned = false;
      for (const raw of paths) {
        const src = resolve(raw);
        const name = basename(src);
        if (isInside(root, src)) {
          if (!rescanned && !this.#byPath.has(pathKey(src))) {
            await this.#scan();
            rescanned = true;
          }
          const id = this.#byPath.get(pathKey(src));
          const paper = id ? this.#papers.get(id) : undefined;
          if (paper && !paper.missing) result.existing.push(toPublic(paper));
          else result.skipped.push(name);
          continue;
        }
        const head = await readHead(src).catch(() => null);
        if (!head || !looksLikePdf(head)) {
          result.skipped.push(name);
          continue;
        }
        const dest = await copyUnique(src, dir.abs, sanitizePdfFileName(name));
        const info = await stat(dest);
        const paper = this.#create({ abs: dest, folder: dir.rel, name: basename(dest).normalize("NFC"), size: info.size, mtimeMs: info.mtimeMs }, head);
        await this.#write(paper);
        result.added.push(toPublic(paper));
      }
      if (result.added.length) this.#bump();
      return result;
    });
  }

  /** Lưu PDF kéo thả vào thư mục. */
  async addUpload(bytes: Uint8Array, fileName: string, folder: unknown): Promise<PaperRecord> {
    if (!looksLikePdf(bytes)) throw new RequestError(t("File tải lên không phải PDF."));
    await this.ready;
    return this.#exclusive(async () => {
      const root = this.#requireRoot();
      const dir = await resolveInside(root, folder);
      const dest = await writeUnique(dir.abs, sanitizePdfFileName(fileName), bytes);
      const info = await stat(dest);
      const paper = this.#create(
        { abs: dest, folder: dir.rel, name: basename(dest).normalize("NFC"), size: info.size, mtimeMs: info.mtimeMs },
        bytes.subarray(0, FINGERPRINT_BYTES),
      );
      await this.#write(paper);
      this.#bump();
      return toPublic(paper);
    });
  }

  /** Chuyển bài sang thư mục khác (file trên đĩa được chuyển theo, trùng tên thì thêm " (2)"). */
  async move(id: string, folder: unknown): Promise<PaperRecord> {
    const paper = await this.get(id);
    if (!paper || paper.missing) throw new RequestError(t("Không tìm thấy file của bài này."), 404);
    await this.#deps.settleFile?.(id);
    return this.#exclusive(async () => {
      const root = this.#requireRoot();
      const dir = await resolveInside(root, folder);
      if (pathKey(dirname(paper.path)) === pathKey(dir.abs)) return toPublic(paper);
      let dest: string;
      try {
        dest = await moveUnique(paper.path, dir.abs);
      } catch (error) {
        throw busyError(error, "file");
      }
      this.#setPath(paper, dest);
      await this.#write(paper);
      await this.#scan();
      this.#bump();
      return toPublic(paper);
    });
  }

  /**
   * Xóa bài: đưa file vào Thùng rác. Dữ liệu của bài (hỏi đáp, chú thích) vẫn giữ: khôi phục file
   * từ Thùng rác thì bài trở lại như cũ; "Dọn dữ liệu" mới xóa hẳn.
   */
  async trash(id: string): Promise<void> {
    const paper = await this.get(id);
    if (!paper) throw new RequestError(t("Không tìm thấy bài báo."), 404);
    await this.#deps.settleFile?.(id);
    await this.#exclusive(async () => {
      const present = await stat(paper.path).then((s) => s.isFile(), () => false);
      if (present) await this.#deps.trash(paper.path);
      paper.missing = true;
      paper.trashedAt = new Date().toISOString();
      await this.#write(paper);
      await this.#scan();
      this.#bump();
    });
  }

  /** Bỏ hẳn dữ liệu của một bài (sau khi các dịch vụ khác đã dọn phần của mình). */
  async forget(id: string): Promise<void> {
    const paper = await this.get(id);
    if (!paper) return;
    await this.#exclusive(async () => {
      // Xóa dữ liệu trên đĩa trước: xóa không được (file đang bị khóa) thì bài vẫn còn trong danh sách để dọn lại.
      await rm(this.paperDir(id), { recursive: true, force: true });
      this.#papers.delete(id);
      const key = pathKey(paper.path);
      if (this.#byPath.get(key) === id) this.#byPath.delete(key);
    });
    this.#bump();
  }
}

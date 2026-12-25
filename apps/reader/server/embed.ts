/*
 * Ghi chú thích vào chính file PDF để Foxit, Acrobat, Edge, Zotero... cũng xem được.
 *
 * Sau khi ghi, file = "phần sạch" (không có chú thích Paper Reader nào) + một phần cập nhật
 * (incremental update) chứa đúng các chú thích hiện tại. Mỗi lần sửa chú thích, phần cập nhật cũ
 * được thay bằng phần mới nên file không phình dần; phần đầu file giữ nguyên từng byte.
 *
 * An toàn dữ liệu:
 * - Trước lần ghi đầu tiên vào một file: sao lưu file gốc vào thư mục dữ liệu của bài (original.pdf).
 * - Ghi ra file tạm rồi đổi tên, nên file không bao giờ bị ghi dở dang.
 * - Chỉ gỡ chú thích Paper Reader mà phần mềm biết (đang có hoặc đã từng ghi, đã từng nhập);
 *   chú thích của ứng dụng khác luôn được giữ nguyên.
 * - File bị ứng dụng khác sửa (ví dụ Foxit lưu thêm chú thích): lấy nguyên file đó làm nền mới.
 * - Giao diện và trợ lý AI đọc bản "sạch" (đã gỡ chú thích Paper Reader, chỉ trong bộ nhớ) để
 *   chú thích không bị vẽ hai lần.
 * - Chú thích Paper Reader lạ trong file (ghi từ máy khác, hoặc sau khi cài lại) được nhập vào
 *   danh sách chú thích khi mở bài.
 */
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { t } from "../shared/i18n.ts";
import { buildAnnotationUpdate, loadPdfForAnnotations, readOurAnnotations, textBoxAppearanceKey } from "../shared/pdfAnnotations.ts";
import type { Annotation, AnnotationsFile, AnnotationsResponse, EmbedStatus } from "../shared/types.ts";
import { RequestError } from "./errors.ts";
import type { Library } from "./library.ts";
import type { SettingsStore } from "./settings.ts";
import { readJson, renameWithRetry, writeJson } from "./storage.ts";

/** Thông tin lần ghi gần nhất, lưu ở papers/<id>/embed.json. */
interface EmbedRecord {
  version: 1;
  /** Độ dài phần đầu file nằm dưới phần cập nhật của Paper Reader. */
  cleanLen: number;
  /** Phần đầu đó không còn chú thích Paper Reader nào. */
  prefixClean: boolean;
  /** sha256 và kích thước file ngay sau lần ghi gần nhất (để biết file có bị ứng dụng khác sửa không). */
  sha256: string;
  size: number;
  /** Khóa nội dung đã ghi, để bỏ qua lần ghi không thay đổi gì. */
  key: string;
  /** Chú thích Paper Reader mà phần mềm biết: đã từng ghi vào file hoặc nhập từ file. */
  knownIds: string[];
  /** Số chú thích Paper Reader đã ghi vào file ở lần gần nhất. */
  count: number;
  /** Bản sao file gốc (tên file trong thư mục của bài). */
  backup?: string;
  /** Người dùng tắt việc ghi cho riêng bài này. */
  disabled?: boolean;
  updatedAt?: string;
  error?: { state: "error" | "unsupported"; message: string };
}

interface Job {
  timer?: ReturnType<typeof setTimeout>;
  retryTimer?: ReturnType<typeof setTimeout>;
  chain: Promise<void>;
  queued: boolean;
  running: boolean;
  retries: number;
  removed: boolean;
}

export interface EmbedOptions {
  /** Chờ bao lâu sau lần sửa cuối rồi mới ghi (ms). */
  debounceMs?: number;
  /** Thử lại sau bao lâu khi file đang bị ứng dụng khác mở (ms). */
  retryMs?: number;
  maxRetries?: number;
}

const ANNOTATION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

class FileChangedError extends Error {}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export class EmbedService {
  readonly #library: Library;
  readonly #settings: SettingsStore;
  readonly #debounceMs: number;
  readonly #retryMs: number;
  readonly #maxRetries: number;
  readonly #jobs = new Map<string, Job>();
  readonly #locks = new Map<string, Promise<unknown>>();
  readonly #viewCache = new Map<string, { stamp: string; bytes: Buffer }>();

  constructor(library: Library, settings: SettingsStore, options: EmbedOptions = {}) {
    this.#library = library;
    this.#settings = settings;
    this.#debounceMs = options.debounceMs ?? 1200;
    this.#retryMs = options.retryMs ?? 15_000;
    this.#maxRetries = options.maxRetries ?? 8;
  }

  // ---------- Đường dẫn và bản ghi ----------

  #recordPath(id: string): string {
    return join(this.#library.paperDir(id), "embed.json");
  }

  #appearanceDir(id: string): string {
    return join(this.#library.paperDir(id), "appearances");
  }

  #appearanceIndexPath(id: string): string {
    return join(this.#library.paperDir(id), "appearances.json");
  }

  #record(id: string): Promise<EmbedRecord | null> {
    return readJson<EmbedRecord | null>(this.#recordPath(id), null);
  }

  /** Sửa bản ghi (tạo mới nếu chưa có). Bản ghi mới coi như chưa từng ghi gì vào file. */
  async #updateRecord(id: string, change: (record: EmbedRecord) => EmbedRecord): Promise<EmbedRecord> {
    return this.#lock(`record:${id}`, async () => {
      const current = (await this.#record(id)) ?? {
        version: 1 as const,
        cleanLen: 0,
        prefixClean: false,
        sha256: "",
        size: -1,
        key: "",
        knownIds: [],
        count: 0,
      };
      const next = change(current);
      if (await this.#library.get(id)) await writeJson(this.#recordPath(id), next);
      return next;
    });
  }

  /** Chạy lần lượt các thao tác cùng khóa (đọc-sửa-ghi cùng một file JSON). */
  #lock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    this.#locks.set(key, run);
    void run.finally(() => {
      if (this.#locks.get(key) === run) this.#locks.delete(key);
    }).catch(() => {});
    return run;
  }

  #job(id: string): Job {
    let job = this.#jobs.get(id);
    if (!job) {
      job = { chain: Promise.resolve(), queued: false, running: false, retries: 0, removed: false };
      this.#jobs.set(id, job);
    }
    return job;
  }

  // ---------- Chú thích (annotations.json) ----------

  /** Đọc chú thích của bài; nhập chú thích Paper Reader lạ có trong file PDF. */
  async loadAnnotations(id: string): Promise<AnnotationsResponse> {
    const path = this.#library.annotationsPath(id);
    let imported = 0;
    const store = await this.#lock(`annotations:${id}`, async () => {
      const current = await readJson<AnnotationsFile>(path, { version: 1, items: [] });
      try {
        const found = await this.#findUnknownInFile(id, current.items);
        if (found.length) {
          current.items.push(...found);
          current.rev = (current.rev ?? 0) + 1;
          current.importedIds = found.map((a) => a.id);
          await writeJson(path, current);
          await this.#updateRecord(id, (r) => ({ ...r, knownIds: [...new Set([...r.knownIds, ...current.importedIds!])] }));
          imported = found.length;
        }
      } catch {
        // Không đọc được file PDF: vẫn trả về chú thích đã lưu.
      }
      return current;
    });
    const appearanceKeys = await this.#pruneAppearances(id, store.items);
    // File có thể chưa khớp với chú thích (ví dụ phần mềm bị tắt trước khi kịp ghi). Bài chưa từng có
    // chú thích nào thì không có gì để ghi.
    const record = await this.#record(id);
    if (store.items.length || record?.count || record?.error) this.schedule(id);
    return { ...store, appearanceKeys, ...(imported ? { imported } : {}) };
  }

  /**
   * Lưu danh sách chú thích từ giao diện. `clientRev` là rev giao diện đã tải: nếu nhỏ hơn rev hiện tại
   * thì giao diện chưa biết các chú thích vừa nhập từ file, nên chúng được giữ lại thay vì bị coi là đã xóa.
   */
  async saveAnnotations(id: string, items: Annotation[], clientRev = 0): Promise<{ count: number; rev: number; reload: boolean }> {
    const path = this.#library.annotationsPath(id);
    const result = await this.#lock(`annotations:${id}`, async () => {
      const current = await readJson<AnnotationsFile>(path, { version: 1, items: [] });
      const rev = current.rev ?? 0;
      let next = items;
      let reload = false;
      if (clientRev < rev && current.importedIds?.length) {
        const imported = new Set(current.importedIds);
        const have = new Set(items.map((a) => a.id));
        const keep = current.items.filter((a) => imported.has(a.id) && !have.has(a.id));
        if (keep.length) {
          next = [...items, ...keep];
          reload = true;
        }
      }
      const file: AnnotationsFile = { version: 1, items: next, ...(rev ? { rev } : {}), ...(current.importedIds ? { importedIds: current.importedIds } : {}) };
      await writeJson(path, file);
      return { count: next.length, rev, reload };
    });
    this.schedule(id);
    return result;
  }

  async #findUnknownInFile(id: string, items: Annotation[]): Promise<Annotation[]> {
    const pdfPath = await this.#library.pdfPath(id);
    if (!pdfPath) return [];
    const file = await readFile(pdfPath);
    const record = await this.#record(id);
    // File đúng như lần mình ghi và phần đầu sạch: chỉ có các chú thích mình đã ghi.
    if (record?.prefixClean && record.size === file.length && record.sha256 === sha256(file)) return [];
    const doc = await loadPdfForAnnotations(file);
    if (doc.isEncrypted) return [];
    const known = new Set([...(record?.knownIds ?? []), ...items.map((a) => a.id)]);
    const seen = new Set<string>();
    return readOurAnnotations(doc).filter((a) => {
      if (known.has(a.id) || seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
  }

  // ---------- Ảnh ô chữ (vẽ ở giao diện để chữ tiếng Việt hiện đúng trong mọi trình đọc PDF) ----------

  async #appearanceIndex(id: string): Promise<Record<string, string>> {
    return readJson<Record<string, string>>(this.#appearanceIndexPath(id), {});
  }

  async saveAppearance(id: string, annotationId: string, key: string, png: Uint8Array): Promise<void> {
    if (!ANNOTATION_ID_RE.test(annotationId)) throw new RequestError(t("Mã chú thích không hợp lệ."));
    if (!/^[A-Za-z0-9-]{1,40}$/.test(key)) throw new RequestError(t("Khóa ảnh không hợp lệ."));
    if (png.length < 8 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) throw new RequestError(t("Ảnh ô chữ không phải PNG."));
    await this.#lock(`appearances:${id}`, async () => {
      const dir = this.#appearanceDir(id);
      await mkdir(dir, { recursive: true });
      const target = join(dir, `${annotationId}.png`);
      const tmp = `${target}.${process.pid}.tmp`;
      await writeFile(tmp, png);
      await renameWithRetry(tmp, target);
      const index = await this.#appearanceIndex(id);
      index[annotationId] = key;
      await writeJson(this.#appearanceIndexPath(id), index);
    });
    this.schedule(id);
  }

  /** Bỏ ảnh của ô chữ không còn nữa; trả về khóa ảnh của các ô chữ còn lại. */
  async #pruneAppearances(id: string, items: Annotation[]): Promise<Record<string, string>> {
    return this.#lock(`appearances:${id}`, async () => {
      const index = await this.#appearanceIndex(id);
      const textBoxes = new Set(items.filter((a) => a.type === "textbox").map((a) => a.id));
      const stale = Object.keys(index).filter((annotationId) => !textBoxes.has(annotationId));
      if (!stale.length) return index;
      for (const annotationId of stale) {
        delete index[annotationId];
        if (ANNOTATION_ID_RE.test(annotationId)) await rm(join(this.#appearanceDir(id), `${annotationId}.png`), { force: true });
      }
      await writeJson(this.#appearanceIndexPath(id), index);
      return index;
    });
  }

  async #textBoxImages(id: string, items: Annotation[]): Promise<{ pngs: Map<string, Uint8Array>; keys: string[] }> {
    const index = await this.#appearanceIndex(id);
    const pngs = new Map<string, Uint8Array>();
    const keys: string[] = [];
    for (const a of items) {
      if (a.type !== "textbox" || index[a.id] !== textBoxAppearanceKey(a)) continue;
      try {
        pngs.set(a.id, await readFile(join(this.#appearanceDir(id), `${a.id}.png`)));
        keys.push(`${a.id}:${index[a.id]}`);
      } catch {
        // Thiếu ảnh: để trình đọc PDF tự vẽ chữ.
      }
    }
    return { pngs, keys };
  }

  // ---------- Bản "sạch" cho giao diện và trợ lý AI ----------

  /** Nội dung PDF đã gỡ chú thích Paper Reader (file trên đĩa không bị thay đổi). */
  async viewBytes(id: string): Promise<Buffer | null> {
    const path = await this.#library.pdfPath(id);
    if (!path) return null;
    let info: Stats;
    try {
      info = await stat(path);
    } catch {
      return null;
    }
    const record = await this.#record(id);
    const stamp = `${path}|${info.size}|${info.mtimeMs}|${record?.sha256 ?? ""}|${record?.cleanLen ?? ""}`;
    const cached = this.#viewCache.get(id);
    if (cached?.stamp === stamp) return cached.bytes;
    let file: Buffer;
    try {
      file = await readFile(path);
    } catch {
      return null;
    }
    let view = file;
    try {
      if (record?.prefixClean && record.size === file.length && record.cleanLen <= file.length && record.sha256 === sha256(file)) {
        view = file.subarray(0, record.cleanLen);
      } else {
        const cleanup = await buildAnnotationUpdate(file, [], { removeOurs: () => true });
        if (cleanup.bytes) view = Buffer.concat([file, cleanup.bytes]);
      }
    } catch {
      view = file;
    }
    this.#viewCache.delete(id);
    this.#viewCache.set(id, { stamp, bytes: view });
    while (this.#viewCache.size > 2) this.#viewCache.delete(this.#viewCache.keys().next().value!);
    return view;
  }

  // ---------- Trạng thái và điều khiển ----------

  async status(id: string): Promise<EmbedStatus> {
    const settings = await this.#settings.get();
    const record = await this.#record(id);
    const base = { count: record?.count ?? 0, ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}) };
    if (!settings.embedAnnotations) return { state: "off", off: "settings", ...base };
    if (record?.disabled) return { state: "off", off: "paper", ...base };
    const job = this.#jobs.get(id);
    if (job && (job.timer || job.queued || job.running)) return { state: "pending", ...base };
    if (record?.error) return { state: record.error.state, message: record.error.message, ...base };
    return { state: "synced", ...base };
  }

  /** Bật/tắt việc ghi chú thích vào file cho riêng một bài. Tắt thì gỡ chú thích Paper Reader khỏi file. */
  async setPaperEnabled(id: string, enabled: boolean): Promise<EmbedStatus> {
    await this.#updateRecord(id, (r) => {
      const { disabled: _old, error: _error, ...rest } = r;
      return enabled ? rest : { ...rest, disabled: true };
    });
    const job = this.#job(id);
    if (job.timer) clearTimeout(job.timer);
    job.timer = undefined;
    job.retries = 0;
    await this.#enqueue(id);
    return this.status(id);
  }

  /** Lên lịch ghi chú thích vào file (gom các lần sửa liên tiếp thành một lần ghi). */
  schedule(id: string, delay = this.#debounceMs): void {
    const job = this.#job(id);
    if (job.removed) return;
    if (job.timer) clearTimeout(job.timer);
    if (job.retryTimer) {
      clearTimeout(job.retryTimer);
      job.retryTimer = undefined;
      job.retries = 0;
    }
    job.timer = setTimeout(() => {
      job.timer = undefined;
      void this.#enqueue(id);
    }, delay);
    job.timer.unref?.();
  }

  #enqueue(id: string): Promise<void> {
    const job = this.#job(id);
    if (job.removed) return Promise.resolve();
    if (job.queued) return job.chain;
    job.queued = true;
    job.chain = job.chain
      .catch(() => {})
      .then(async () => {
        job.queued = false;
        if (job.removed) return;
        job.running = true;
        try {
          await this.#process(id, job);
        } catch (error) {
          console.error(error);
        } finally {
          job.running = false;
        }
      });
    return job.chain;
  }

  /** Ghi ngay các thay đổi đang chờ (khi tắt phần mềm). */
  async flush(timeoutMs = 8000): Promise<void> {
    const runs: Promise<void>[] = [];
    for (const [id, job] of this.#jobs) {
      if (job.timer) {
        clearTimeout(job.timer);
        job.timer = undefined;
        runs.push(this.#enqueue(id));
      } else runs.push(job.chain);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(runs),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  /** Ghi ngay thay đổi đang chờ của một bài và chờ ghi xong (trước khi chuyển hay xóa file). */
  async settle(id: string): Promise<void> {
    const job = this.#jobs.get(id);
    if (!job) return;
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = undefined;
      await this.#enqueue(id).catch(() => {});
    } else {
      await job.chain.catch(() => {});
    }
  }

  /** Bỏ theo dõi một bài (trước khi xóa bài khỏi phần mềm). File PDF giữ nguyên. */
  async forget(id: string): Promise<void> {
    const job = this.#jobs.get(id);
    this.#viewCache.delete(id);
    if (!job) return;
    job.removed = true;
    if (job.timer) clearTimeout(job.timer);
    if (job.retryTimer) clearTimeout(job.retryTimer);
    await job.chain.catch(() => {});
    this.#jobs.delete(id);
  }

  // ---------- Ghi vào file ----------

  async #process(id: string, job: Job): Promise<void> {
    const settings = await this.#settings.get();
    const paper = await this.#library.get(id);
    if (!paper) return;
    let record = await this.#record(id);
    const disabled = record?.disabled === true;
    // Cài đặt chung tắt: không ghi gì nữa (trừ khi người dùng yêu cầu gỡ chú thích khỏi bài này).
    if (!settings.embedAnnotations && !disabled) return;
    const pdfPath = await this.#library.pdfPath(id);
    if (!pdfPath) {
      await this.#fail(id, job, "error", t("Không tìm thấy file PDF (có thể đã bị xóa hoặc chuyển chỗ)."));
      return;
    }
    const target = await realpath(pdfPath).catch(() => pdfPath);
    try {
      const before = await stat(target);
      const file = await readFile(target);
      const sha = sha256(file);
      const store = await readJson<AnnotationsFile>(this.#library.annotationsPath(id), { version: 1, items: [] });
      const items = disabled ? [] : store.items;
      const { pngs, keys } = await this.#textBoxImages(id, items);
      const key = sha256(new TextEncoder().encode(JSON.stringify({ v: 1, items, keys })));
      const matches = record !== null && record.sha256 === sha && record.size === file.length && record.cleanLen <= file.length;
      if (matches && record!.key === key) {
        if (record!.error) await this.#updateRecord(id, ({ error: _error, ...rest }) => rest);
        job.retries = 0;
        return;
      }

      // Chỉ gỡ chú thích Paper Reader mà phần mềm biết; chú thích lạ được giữ như của ứng dụng khác.
      const known = new Set([...(record?.knownIds ?? []), ...store.items.map((a) => a.id)]);
      const removeOurs = (annotationId: string) => known.has(annotationId);
      let base: Buffer = matches ? file.subarray(0, record!.cleanLen) : file;
      let baseClean = matches ? record!.prefixClean : false;
      if (!baseClean) {
        const cleanup = await buildAnnotationUpdate(base, [], { removeOurs });
        if (cleanup.bytes) base = Buffer.concat([base, cleanup.bytes]);
        baseClean = cleanup.keptOurs === 0;
      }
      const update = items.length ? await buildAnnotationUpdate(base, items, { removeOurs, textBoxPng: (a) => pngs.get(a.id) }) : null;
      const next = update?.bytes ? Buffer.concat([base, update.bytes]) : base;
      const unchanged = next.length === file.length && Buffer.compare(next, file) === 0;

      let backup = record?.backup;
      if (!unchanged) {
        if (!backup) backup = await this.#backup(id, file);
        if (job.removed) return;
        await this.#replaceFile(target, next, before);
      }
      if (job.removed) return;
      record = await this.#updateRecord(id, (r) => {
        const { error: _error, ...rest } = r;
        return {
          ...rest,
          cleanLen: base.length,
          prefixClean: baseClean,
          sha256: unchanged ? sha : sha256(next),
          size: next.length,
          key,
          knownIds: [...new Set([...r.knownIds, ...known])],
          count: update?.added ?? 0,
          ...(backup ? { backup } : {}),
          updatedAt: new Date().toISOString(),
        };
      });
      job.retries = 0;
      this.#viewCache.delete(id);
    } catch (error) {
      await this.#handleError(id, job, target, error);
    }
  }

  /** Sao lưu file gốc một lần, trước lần ghi đầu tiên. */
  async #backup(id: string, file: Uint8Array): Promise<string> {
    const name = "original.pdf";
    try {
      await writeFile(join(this.#library.paperDir(id), name), file, { flag: "wx" });
    } catch (error) {
      // Đã có bản sao từ trước: giữ nguyên bản đó (đó mới là file gốc).
      if (errnoCode(error) !== "EEXIST") throw error;
    }
    return name;
  }

  /** Thay file bằng nội dung mới: ghi file tạm cạnh file gốc rồi đổi tên. */
  async #replaceFile(target: string, data: Uint8Array, before: Stats): Promise<void> {
    const now = await stat(target);
    if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) throw new FileChangedError();
    const tmp = `${target}.paper-reader-${process.pid}.tmp`;
    try {
      await writeFile(tmp, data);
      await renameWithRetry(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async #handleError(id: string, job: Job, target: string, error: unknown): Promise<void> {
    const code = errnoCode(error);
    if (code === "encrypted") {
      await this.#fail(id, job, "unsupported", t("File PDF này được mã hóa (có mật khẩu hoặc giới hạn quyền) nên không ghi chú thích vào được."));
    } else if (code === "unsupported") {
      await this.#fail(id, job, "unsupported", t("{reason} Không ghi chú thích vào file này được.", { reason: (error as Error).message }));
    } else if (error instanceof FileChangedError) {
      // Ứng dụng khác vừa ghi file: đọc lại rồi thử lần nữa.
      if (job.retries++ < this.#maxRetries) this.schedule(id, 500);
    } else if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      let readOnly = false;
      try {
        readOnly = ((await stat(target)).mode & 0o200) === 0;
      } catch {
        // Bỏ qua.
      }
      if (readOnly) {
        await this.#fail(id, job, "error", t("File PDF đang ở chế độ chỉ đọc (read-only) nên không ghi chú thích vào được."));
      } else if (job.retries < this.#maxRetries) {
        job.retries++;
        await this.#fail(id, job, "error", t("File PDF đang được mở trong ứng dụng khác (ví dụ Foxit, Acrobat) nên chưa ghi chú thích vào được. Paper Reader sẽ tự thử lại."));
        job.retryTimer = setTimeout(() => {
          job.retryTimer = undefined;
          void this.#enqueue(id);
        }, this.#retryMs);
        job.retryTimer.unref?.();
      } else {
        await this.#fail(id, job, "error", t("File PDF đang được mở trong ứng dụng khác (ví dụ Foxit, Acrobat) nên chưa ghi chú thích vào được. Hãy đóng file ở ứng dụng kia; chú thích sẽ được ghi ở lần sửa tiếp theo hoặc khi mở lại bài."));
      }
    } else if (code === "ENOENT") {
      await this.#fail(id, job, "error", t("Không tìm thấy file PDF (có thể đã bị xóa hoặc chuyển chỗ)."));
    } else if (code === "ENOSPC") {
      await this.#fail(id, job, "error", t("Ổ đĩa đã đầy nên không ghi chú thích vào file PDF được."));
    } else if (code) {
      await this.#fail(id, job, "error", t("Không ghi chú thích vào file PDF được ({code}).", { code }));
    } else {
      console.error(error);
      await this.#fail(id, job, "unsupported", t("Paper Reader chưa đọc được cấu trúc của file PDF này nên không ghi chú thích vào được."));
    }
  }

  async #fail(id: string, job: Job, state: "error" | "unsupported", message: string): Promise<void> {
    if (job.removed) return;
    await this.#updateRecord(id, (r) => ({ ...r, error: { state, message } }));
  }
}

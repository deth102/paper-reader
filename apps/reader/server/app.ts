/*
 * Máy chủ HTTP cục bộ (chỉ nghe ở 127.0.0.1): phục vụ giao diện và API.
 * Bật "Dùng trên iPad" thì có thêm một cổng cho máy đã ghép nối (server/remote.ts), dùng chung handler này
 * với cờ `remote`: các việc chỉ hợp lý trên chính máy tính (đổi đường dẫn chương trình, mở File Explorer...)
 * bị chặn ở cổng đó.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { setUiLanguage, t } from "../shared/i18n.ts";
import {
  type Annotation,
  type AppStatus,
  CODEX_PREFIX,
  type CodexStatus,
  isValidModel,
  type LibraryInfo,
  type LibraryScope,
  type Settings,
  type StreamEvent,
} from "../shared/types.ts";
import { ChatService, parseTurnRequest, RequestError } from "./chat.ts";
import { type AuthStatus, type ClaudeCommand, findClaude, getAuthStatus, getClaudeVersion } from "./claudeCli.ts";
import { type CodexAuth, type CodexCommand, findCodex, getCodexAuth, getCodexVersion } from "./codexCli.ts";
import { type EmbedOptions, EmbedService } from "./embed.ts";
import { EventHub } from "./events.ts";
import { canPickFile, canPickFolder, pickFolderDialog, pickPdfFiles } from "./filePicker.ts";
import { GraphService } from "./graph.ts";
import { isValidPaperId, Library, toPublic } from "./library.ts";
import { LibraryChatService, parseLibraryRequest, parseScope } from "./libraryChat.ts";
import { resolveInside, trashDefault } from "./libraryFs.ts";
import { defaultLibraryDir } from "./paths.ts";
import { LOCAL_CONTEXT, RemoteAccess, type RemoteOptions, type RequestContext } from "./remote.ts";
import { SettingsStore } from "./settings.ts";

export interface AppOptions {
  dataDir: string;
  /** Thư mục giao diện đã build (vite build). */
  webDir: string;
  port: number;
  /** Tùy chỉnh thời gian chờ khi ghi chú thích vào file PDF (dùng trong kiểm thử). */
  embed?: EmbedOptions;
  /** Thư mục thư viện mặc định khi Cài đặt để trống (mặc định: Documents\Paper Reader Library). */
  defaultLibraryDir?: () => Promise<string>;
  /** Theo dõi thư mục thư viện bằng fs.watch (mặc định: có). */
  watchLibrary?: boolean;
  /** Mở một thư mục trong File Explorer. */
  openFolder?: (path: string) => void;
  /** Mở File Explorer và chọn sẵn file (mặc định: explorer.exe /select). */
  revealFile?: (path: string) => void;
  /** Hộp thoại chọn file PDF (nhiều file); trả về danh sách đường dẫn, rỗng khi bấm Hủy. */
  pickFiles?: () => Promise<string[]>;
  /** Hộp thoại chọn thư mục; trả về đường dẫn hoặc null khi bấm Hủy. */
  pickFolder?: (startDir?: string) => Promise<string | null>;
  /** Đưa file vào Thùng rác (mặc định: qua PowerShell). */
  trashItem?: (path: string) => Promise<void>;
  /** Tùy chỉnh cổng "Dùng trên iPad" (kiểm thử: địa chỉ cố định, Tailscale giả, đồng hồ giả). */
  remote?: Partial<Pick<RemoteOptions, "host" | "tailscaleIp" | "tailscaleStatus" | "interfaces" | "pollMs" | "now">>;
  /**
   * Tự mở lại cổng "Dùng trên iPad" (nếu lần trước đang bật) ngay khi tạo app. Mặc định: có.
   * server/main.ts tắt mục này và gọi `remote.start()` sau khi cổng chính đã mở được.
   */
  autoStartRemote?: boolean;
  /** Gọi sau mỗi lần cài đặt đổi (bản desktop: đổi theme của cửa sổ, ngôn ngữ của menu). */
  onSettingsChange?: (settings: Settings) => void;
}

/** Các cài đặt chỉ đổi được trên chính máy tính: đổi đường dẫn chương trình là chạy được chương trình bất kỳ trên máy. */
const LOCAL_ONLY_SETTINGS = ["claudePath", "codexPath", "libraryDir"] as const satisfies readonly (keyof Settings)[];

/** Mở thư mục trong File Explorer. */
export function openFolderDefault(path: string): void {
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  spawn(command, [path], { detached: true, stdio: "ignore" }).unref();
}

/** Mở File Explorer và chọn sẵn file. */
function revealInExplorer(path: string): void {
  if (process.platform === "win32") {
    // Đường dẫn Windows không chứa dấu ", nên ghép thẳng an toàn.
    spawn("explorer.exe", [`/select,"${path}"`], { windowsVerbatimArguments: true, detached: true, stdio: "ignore" }).unref();
  } else {
    const opener = process.platform === "darwin" ? ["open", ["-R", path]] : ["xdg-open", [join(path, "..")]];
    spawn(opener[0] as string, opener[1] as string[], { detached: true, stdio: "ignore" }).unref();
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".icc": "application/octet-stream",
};

const ANNOTATION_TYPES = new Set(["highlight", "note", "textbox", "ink"]);

/** Loại file nén gzip được khi gửi cho iPad (chữ; ảnh, font, PDF vốn đã nén). */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".webmanifest"]);

/**
 * Câu trả lời được nén gzip: chỉ ở cổng cho iPad (mạng chậm như 3G, hoặc Tailscale đi vòng). Trên chính
 * máy tính, nén chỉ tốn thêm thời gian.
 */
const gzipResponses = new WeakSet<ServerResponse>();

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (gzipResponses.has(res) && data.length > 1024) {
    const packed = gzipSync(data, { level: 6 });
    res.writeHead(status, { ...headers, "Content-Encoding": "gzip", Vary: "Accept-Encoding", "Content-Length": String(packed.length) });
    res.end(packed);
    return;
  }
  res.writeHead(status, headers);
  res.end(data);
}

/** Mã ETag của nội dung PDF: tính một lần cho mỗi bản (bản "sạch" của trình đọc được giữ trong bộ nhớ tạm). */
const pdfTags = new WeakMap<Buffer, string>();
function pdfTag(bytes: Buffer): string {
  let tag = pdfTags.get(bytes);
  if (!tag) {
    tag = `"${createHash("sha1").update(bytes).digest("base64url")}"`;
    pdfTags.set(bytes, tag);
  }
  return tag;
}

function matchesTag(header: string | string[] | undefined, tag: string): boolean {
  if (typeof header !== "string") return false;
  return header.split(",").some((part) => {
    const value = part.trim();
    return value === "*" || value.replace(/^W\//, "") === tag;
  });
}

/**
 * Đoạn byte trong header Range (một đoạn duy nhất; PDF.js chỉ xin từng đoạn). Trả về null nếu không có
 * (hoặc có nhiều đoạn: gửi cả file), "invalid" nếu đoạn nằm ngoài file.
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    // "bytes=-500": 500 byte cuối.
    const suffix = Number(m[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RequestError(t("Dữ liệu gửi lên quá lớn."), 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage, limit = 12 * 1024 * 1024): Promise<Record<string, unknown>> {
  const raw = await readBody(req, limit);
  if (raw.length === 0) return {};
  try {
    const value = JSON.parse(raw.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    throw new RequestError(t("Dữ liệu JSON không hợp lệ."));
  }
}

/** Việc chỉ làm được ngay trên máy tính: gọi từ cổng cho iPad thì báo lỗi 403. */
function localOnly(): never {
  throw new RequestError(t("Việc này chỉ làm được trên máy tính."), 403);
}

function validateAnnotations(body: unknown): Annotation[] {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new RequestError(t("Thiếu danh sách chú thích."));
  return items.filter((item): item is Annotation => {
    const a = item as Partial<Annotation>;
    return (
      typeof a?.id === "string" &&
      a.id.length <= 100 &&
      ANNOTATION_TYPES.has(a.type as string) &&
      Number.isInteger(a.page) &&
      (a.page as number) >= 1
    );
  });
}

/** Phạm vi trong query string: ?scope=all|unfiled|folder&path=... */
function scopeFromQuery(url: URL): LibraryScope {
  return parseScope(url.searchParams.get("scope") ?? undefined, url.searchParams.get("path") ?? undefined);
}

function scopeFromBody(body: Record<string, unknown>): LibraryScope {
  const raw = (body.scope ?? {}) as Record<string, unknown>;
  return parseScope(raw.kind, raw.path);
}

export function createApp(options: AppOptions) {
  const settings = new SettingsStore(options.dataDir);
  const events = new EventHub();
  /** Cài đặt vừa đổi: báo cho mọi cửa sổ (sự kiện "settings") và cho bản desktop. */
  const settingsChanged = (next: Settings) => {
    setUiLanguage(next.uiLanguage);
    events.send({ type: "settings" });
    try {
      options.onSettingsChange?.(next);
    } catch (error) {
      console.error(error);
    }
  };

  // Biến môi trường của kiểm thử tự động luôn được ưu tiên hơn hộp thoại thật và Thùng rác thật.
  const pickFiles = options.pickFiles && process.env.PAPER_READER_PICK_FILE === undefined ? options.pickFiles : pickPdfFiles;
  const pickFolder = options.pickFolder && process.env.PAPER_READER_PICK_FOLDER === undefined ? options.pickFolder : pickFolderDialog;
  const trashItem = options.trashItem && !process.env.PAPER_READER_TRASH_DIR ? options.trashItem : trashDefault;
  const filePickerAvailable = () => Boolean(options.pickFiles) || canPickFile();
  const folderPickerAvailable = () => Boolean(options.pickFolder) || canPickFolder();
  const openFolder = options.openFolder ?? openFolderDefault;
  const revealFile = options.revealFile ?? revealInExplorer;

  let embed: EmbedService | null = null;
  const library = new Library({
    dataDir: options.dataDir,
    settings,
    defaultRoot: options.defaultLibraryDir ?? defaultLibraryDir,
    trash: trashItem,
    settleFile: (id) => embed?.settle(id) ?? Promise.resolve(),
    onChange: (rev) => events.send({ type: "library", rev }),
    watch: options.watchLibrary,
  });

  let claudeCache: { key: string; at: number; value: ClaudeCommand | null } | null = null;
  const locateClaude = async (): Promise<ClaudeCommand | null> => {
    const configured = (await settings.get()).claudePath;
    const key = `${configured}|${process.env.PAPER_READER_CLAUDE ?? ""}`;
    if (claudeCache && claudeCache.key === key && Date.now() - claudeCache.at < 60_000) return claudeCache.value;
    const value = await findClaude(configured);
    claudeCache = { key, at: Date.now(), value };
    return value;
  };

  let infoCache: { path: string; at: number; version?: string; auth?: AuthStatus } | null = null;
  const claudeInfo = async (refresh: boolean) => {
    const claude = await locateClaude();
    if (!claude) return { claude: null, version: undefined, auth: undefined };
    // Giữ bản đọc được trong biến riêng: lưu Cài đặt có thể xóa bộ nhớ tạm trong lúc đang chờ.
    let info = infoCache;
    if (refresh || !info || info.path !== claude.path || Date.now() - info.at > 5 * 60_000) {
      const [version, auth] = await Promise.all([getClaudeVersion(claude), getAuthStatus(claude)]);
      info = infoCache = { path: claude.path, at: Date.now(), version, auth };
    }
    return { claude, version: info.version, auth: info.auth };
  };

  let codexCache: { key: string; at: number; value: CodexCommand | null } | null = null;
  const locateCodex = async (): Promise<CodexCommand | null> => {
    const configured = (await settings.get()).codexPath;
    const key = `${configured}|${process.env.PAPER_READER_CODEX ?? ""}`;
    if (codexCache && codexCache.key === key && Date.now() - codexCache.at < 60_000) return codexCache.value;
    const value = await findCodex(configured);
    codexCache = { key, at: Date.now(), value };
    return value;
  };

  let codexInfoCache: { path: string; at: number; version?: string; auth?: CodexAuth } | null = null;
  /** Trạng thái Codex cho Cài đặt và ô chọn model. Chỉ đọc cách đăng nhập (ChatGPT hay API key), không đọc key. */
  const codexInfo = async (refresh: boolean): Promise<CodexStatus> => {
    const codex = await locateCodex();
    if (!codex) return { found: false, models: [] };
    // Giữ bản đọc được trong biến riêng: lưu Cài đặt có thể xóa bộ nhớ tạm trong lúc đang chờ đọc danh sách model.
    let info = codexInfoCache;
    if (refresh || !info || info.path !== codex.path || Date.now() - info.at > 5 * 60_000) {
      const [version, auth] = await Promise.all([getCodexVersion(codex), getCodexAuth(codex)]);
      info = codexInfoCache = { path: codex.path, at: Date.now(), version, auth };
    }
    const models = await chat.ai.codexModels(refresh);
    return {
      found: true,
      path: codex.path,
      source: codex.source,
      version: info.version,
      auth: info.auth,
      models: models.map((m) => ({ value: `${CODEX_PREFIX}${m.slug}`, label: m.label, hint: m.description })),
    };
  };

  embed = new EmbedService(library, settings, options.embed);
  const embedService = embed;
  const chat = new ChatService({
    dataDir: options.dataDir,
    library,
    settings,
    locateClaude,
    locateCodex,
    // Trợ lý đọc bản đã gỡ chú thích Paper Reader (giống bản giao diện hiển thị).
    readPdf: (id) => embedService.viewBytes(id),
  });
  const graphs = new GraphService({ library, settings, chat });
  const libraryChat = new LibraryChatService({ dataDir: options.dataDir, settings, graphs, chat });
  graphs.onChange((paperId) => events.send({ type: "graph", paperId }));

  // Cổng "Dùng trên iPad" (tắt cho tới khi bật trong Cài đặt). Dùng chung handler bên dưới với cờ remote.
  const remote = new RemoteAccess({
    dataDir: options.dataDir,
    mainPort: options.port,
    handler: (req, res, ctx) => handler(req, res, ctx),
    onChange: () => events.send({ type: "remote" }),
    onRevoke: (deviceId) => events.closeDevice(deviceId),
    settings: () => settings.get(),
    ...options.remote,
  });
  if (options.autoStartRemote !== false) void remote.start();

  const allowedHosts = new Set([`127.0.0.1:${options.port}`, `localhost:${options.port}`]);
  const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
  const webRoot = resolve(options.webDir);

  /** Thư viện kèm trạng thái dựng đồ thị của từng bài. */
  async function libraryInfo(): Promise<LibraryInfo> {
    const info = await library.info();
    for (const paper of info.papers) {
      const job = graphs.job(paper.id).state;
      if (job !== "idle") paper.graphJob = job;
    }
    return info;
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    let relative = decodeURIComponent(pathname);
    if (relative === "/" || relative === "") relative = "/index.html";
    const filePath = normalize(join(webRoot, relative));
    if (!filePath.startsWith(webRoot + sep)) {
      res.writeHead(403).end();
      return;
    }
    let target = filePath;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(target);
      if (!info.isFile()) throw new Error("not a file");
    } catch {
      // Đường dẫn của giao diện (không phải file): trả về index.html.
      if (extname(relative)) {
        res.writeHead(404).end();
        return;
      }
      target = join(webRoot, "index.html");
      try {
        info = await stat(target);
      } catch {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(t("Chưa build giao diện. Chạy: pnpm -F paper-reader-app build"));
        return;
      }
    }
    const ext = extname(target).toLowerCase();
    const isAsset = target.includes(`${sep}assets${sep}`);
    // ETag theo cỡ và giờ sửa file: mở lại app (nhất là trên iPad qua 3G) không phải tải lại file chưa đổi.
    const tag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers: Record<string, string> = {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      ETag: tag,
    };
    if (matchesTag(req.headers["if-none-match"], tag.slice(2))) {
      res.writeHead(304, { ETag: tag, "Cache-Control": headers["Cache-Control"]! });
      res.end();
      return;
    }
    if (gzipResponses.has(res) && COMPRESSIBLE.has(ext) && info.size > 1024) {
      const packed = await gzipStatic(target, info.size, info.mtimeMs);
      res.writeHead(200, { ...headers, "Content-Encoding": "gzip", Vary: "Accept-Encoding", "Content-Length": String(packed.length) });
      res.end(req.method === "HEAD" ? undefined : packed);
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": String(info.size) });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(target).pipe(res);
  }

  /** Bản nén gzip của file giao diện, giữ trong bộ nhớ (tối đa khoảng 40 MB) cho các lần tải sau. */
  const gzipCache = new Map<string, { stamp: string; data: Buffer }>();
  let gzipCacheBytes = 0;
  async function gzipStatic(path: string, size: number, mtimeMs: number): Promise<Buffer> {
    const stamp = `${size}|${mtimeMs}`;
    const cached = gzipCache.get(path);
    if (cached?.stamp === stamp) return cached.data;
    const data = gzipSync(await readFile(path), { level: 6 });
    if (cached) gzipCacheBytes -= cached.data.length;
    gzipCache.delete(path);
    gzipCache.set(path, { stamp, data });
    gzipCacheBytes += data.length;
    for (const [key, entry] of gzipCache) {
      if (gzipCacheBytes <= 40 * 1024 * 1024) break;
      gzipCache.delete(key);
      gzipCacheBytes -= entry.data.length;
    }
    return data;
  }

  /** Luồng sự kiện NDJSON. Header chỉ gửi ở sự kiện đầu tiên: lỗi xảy ra trước đó vẫn trả về dạng JSON. */
  function streamEvents(res: ServerResponse) {
    let closed = false;
    res.on("close", () => {
      closed = true;
    });
    return {
      write(event: StreamEvent) {
        if (closed) return;
        if (!res.headersSent) {
          res.writeHead(200, {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
          });
        }
        res.write(`${JSON.stringify(event)}\n`);
        if (event.type === "done") res.end();
      },
      get closed() {
        return closed;
      },
    };
  }

  async function handleLibrary(req: IncomingMessage, res: ServerResponse, method: string, action: string, url: URL, ctx: RequestContext): Promise<void> {
    if (method === "GET" && action === "") return sendJson(res, 200, await libraryInfo());
    // Chọn/đổi thư mục thư viện, mở hộp thoại hay File Explorer trên máy tính: chỉ làm được ngay trên máy tính.
    if (ctx.remote && method === "POST" && (action === "setup" || action === "pick-folder" || action === "add" || action === "reveal")) localOnly();
    if (method === "POST" && action === "refresh") {
      await library.refresh();
      return sendJson(res, 200, await libraryInfo());
    }
    if (method === "POST" && action === "setup") {
      const { dir } = await readJsonBody(req);
      if (dir !== undefined && (typeof dir !== "string" || !dir.trim())) throw new RequestError(t("Đường dẫn thư mục không hợp lệ."));
      await library.setup(typeof dir === "string" ? dir.trim() : undefined);
      settingsChanged(await settings.get());
      return sendJson(res, 200, await libraryInfo());
    }
    if (method === "POST" && action === "pick-folder") {
      if (!folderPickerAvailable()) throw new RequestError(t("Máy này không mở được hộp thoại chọn thư mục."), 501);
      const path = await pickFolder(library.root);
      return sendJson(res, 200, path ? { path } : { cancelled: true });
    }
    if (action === "folders") {
      const body = await readJsonBody(req);
      if (method === "POST") return sendJson(res, 200, { path: await library.createFolder(body.parent, body.name) });
      if (method === "PATCH") {
        const from = typeof body.path === "string" ? body.path : "";
        const path = await library.renameFolder(from, body.name);
        await libraryChat.moveFolder(from, path).catch(() => {});
        return sendJson(res, 200, { path });
      }
      if (method === "DELETE") {
        await library.deleteFolder(body.path);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (method === "POST" && action === "add") {
      const { folder } = await readJsonBody(req);
      if (!filePickerAvailable()) throw new RequestError(t("Máy này không mở được hộp thoại chọn file."), 501);
      // Kiểm tra thư mục trước khi mở hộp thoại.
      await resolveInside(library.root, folder);
      const paths = await pickFiles();
      if (!paths.length) return sendJson(res, 200, { cancelled: true });
      return sendJson(res, 200, await library.addFiles(paths, folder));
    }
    if (method === "POST" && action === "upload") {
      const name = decodeURIComponent(String(req.headers["x-file-name"] ?? "paper.pdf"));
      const bytes = await readBody(req, 300 * 1024 * 1024);
      return sendJson(res, 200, await library.addUpload(bytes, name, url.searchParams.get("folder") ?? ""));
    }
    if (method === "POST" && action === "reveal") {
      const { folder } = await readJsonBody(req);
      const dir = await resolveInside(library.root, folder);
      openFolder(dir.abs);
      return sendJson(res, 200, { ok: true });
    }
    if (method === "POST" && action === "cleanup") {
      const missing = library.missingPapers();
      for (const paper of missing) {
        if (chat.isBusy(paper.id)) chat.cancel(paper.id);
        graphs.cancelPaper(paper.id);
        await chat.discardSession(paper.id).catch(() => {});
        await embedService.forget(paper.id);
        await library.forget(paper.id);
      }
      return sendJson(res, 200, { removed: missing.length });
    }
    throw new RequestError(t("Không có API này."), 404);
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RequestContext): Promise<void> {
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // bỏ "api"

    if (parts[0] === "ping") return sendJson(res, 200, { app: "paper-reader", ok: true });

    if (parts[0] === "events" && method === "GET") {
      events.add(res, ctx.deviceId);
      return;
    }

    await library.ready;

    if (parts[0] === "status" && method === "GET") {
      const refresh = url.searchParams.has("refresh");
      const [info, codex] = await Promise.all([claudeInfo(refresh), codexInfo(refresh)]);
      const status: AppStatus = {
        claude: info.claude
          ? { found: true, path: info.claude.path, source: info.claude.source, version: info.version }
          : { found: false },
        auth: info.auth,
        codex,
        rateLimit: chat.lastRateLimit,
        settings: await settings.get(),
        dataDir: options.dataDir,
        filePicker: filePickerAvailable(),
        folderPicker: folderPickerAvailable(),
      };
      if (ctx.remote) {
        // Máy đã ghép nối: không có hộp thoại của máy tính (dùng tải file lên), không thấy đường dẫn trên máy tính.
        status.remote = true;
        status.dataDir = "";
        status.filePicker = false;
        status.folderPicker = false;
        status.claude = { ...status.claude, path: undefined };
        if (status.codex) status.codex = { ...status.codex, path: undefined };
        status.settings = { ...status.settings, claudePath: "", codexPath: "", libraryDir: "" };
      }
      return sendJson(res, 200, status);
    }

    if (parts[0] === "settings" && method === "PUT") {
      const before = await settings.get();
      const patch = await readJsonBody(req);
      if (ctx.remote) {
        for (const key of LOCAL_ONLY_SETTINGS) {
          if (!(key in patch)) continue;
          const value = patch[key];
          // Trên iPad các ô này bị ẩn (máy chủ gửi về giá trị rỗng): gửi lại giá trị rỗng nghĩa là không đổi.
          if (typeof value === "string" && (value.trim() === "" || value.trim() === before[key])) {
            delete patch[key];
            continue;
          }
          localOnly();
        }
      }
      const next = await settings.update(patch as never);
      claudeCache = null;
      infoCache = null;
      codexCache = null;
      codexInfoCache = null;
      if (next.libraryDir !== before.libraryDir) await library.reload();
      settingsChanged(next);
      return sendJson(res, 200, ctx.remote ? { ...next, claudePath: "", codexPath: "", libraryDir: "" } : next);
    }

    // Dùng trên iPad: bật/tắt, mã ghép nối, thu hồi máy. Chỉ trên chính máy tính.
    if (parts[0] === "remote") {
      if (ctx.remote) localOnly();
      const action = parts.slice(1).join("/");
      if (method === "GET" && action === "") return sendJson(res, 200, await remote.info());
      if (method === "PUT" && action === "") return sendJson(res, 200, await remote.configure(await readJsonBody(req)));
      if (method === "POST" && action === "code") {
        remote.newCode();
        return sendJson(res, 200, await remote.info());
      }
      if (method === "DELETE" && parts[1] === "devices" && parts.length === 3) {
        if (!(await remote.revoke(parts[2] ?? ""))) throw new RequestError(t("Không tìm thấy máy này."), 404);
        return sendJson(res, 200, await remote.info());
      }
      throw new RequestError(t("Không có API này."), 404);
    }

    if (parts[0] === "library") return handleLibrary(req, res, method, parts.slice(1).join("/"), url, ctx);

    if (parts[0] === "library-chat") {
      const action = parts.slice(1).join("/");
      if (method === "GET" && action === "") return sendJson(res, 200, await libraryChat.info(scopeFromQuery(url)));
      if (method === "POST" && action === "") {
        const request = parseLibraryRequest(await readJsonBody(req));
        if (libraryChat.isBusy(request.scope)) throw new RequestError(t("Trợ lý đang trả lời một câu hỏi khác ở đây."), 409);
        const stream = streamEvents(res);
        await libraryChat.runTurn(request, (event) => stream.write(event));
        return;
      }
      if (method === "GET" && action === "live") {
        const scope = scopeFromQuery(url);
        if (!libraryChat.isBusy(scope)) {
          res.writeHead(204).end();
          return;
        }
        const stream = streamEvents(res);
        const unsubscribe = libraryChat.subscribe(scope, (event) => stream.write(event));
        if (!unsubscribe) res.end();
        else res.on("close", unsubscribe);
        return;
      }
      if (method === "POST" && action === "preview") {
        const body = await readJsonBody(req);
        const question = typeof body.question === "string" ? body.question.slice(0, 20_000) : "";
        return sendJson(res, 200, await libraryChat.preview(scopeFromBody(body), question, isValidModel(body.model) ? body.model : undefined));
      }
      if (method === "POST" && action === "cancel") return sendJson(res, 200, { cancelled: libraryChat.cancel(scopeFromBody(await readJsonBody(req))) });
      if (method === "POST" && action === "reset") {
        const scope = scopeFromBody(await readJsonBody(req));
        await libraryChat.reset(scope);
        return sendJson(res, 200, await libraryChat.info(scope));
      }
      throw new RequestError(t("Không có API này."), 404);
    }

    if (parts[0] === "graph") {
      const action = parts.slice(1).join("/");
      if (method === "GET" && action === "") return sendJson(res, 200, await graphs.overview(scopeFromQuery(url)));
      if (method === "GET" && action === "view") {
        const paper = url.searchParams.get("paper");
        const shared = url.searchParams.get("shared");
        const sharedOnly = shared === "1" ? true : shared === "0" ? false : "auto";
        if (paper) {
          if (!isValidPaperId(paper)) throw new RequestError(t("Mã bài báo không hợp lệ."), 404);
          return sendJson(res, 200, await graphs.view({ paperId: paper }));
        }
        return sendJson(res, 200, await graphs.view({ scope: scopeFromQuery(url) }, sharedOnly));
      }
      if (method === "POST" && action === "build-all") {
        const body = await readJsonBody(req);
        const model = typeof body.model === "string" ? body.model : undefined;
        return sendJson(res, 200, { count: await graphs.enqueueCandidates(model, scopeFromBody(body)) });
      }
      if (method === "POST" && action === "cancel") {
        graphs.cancel();
        return sendJson(res, 200, { ok: true });
      }
      throw new RequestError(t("Không có API này."), 404);
    }

    if (parts[0] !== "papers") throw new RequestError(t("Không có API này."), 404);

    if (parts.length === 1 && method === "GET") return sendJson(res, 200, library.list());

    const id = parts[1] ?? "";
    if (!isValidPaperId(id)) throw new RequestError(t("Mã bài báo không hợp lệ."), 404);
    const paper = await library.get(id);
    if (!paper) throw new RequestError(t("Không tìm thấy bài báo."), 404);
    const sub = parts.slice(2).join("/");
    const missingError = () =>
      new RequestError(t("File của bài này không còn trong thư viện (đã bị xóa hoặc chuyển ra ngoài thư mục thư viện)."), 404);

    switch (`${method} ${sub}`) {
      case "GET ":
        if (paper.missing) throw missingError();
        return sendJson(res, 200, toPublic((await library.touch(id)) ?? paper));
      case "PATCH ": {
        const body = await readJsonBody(req);
        if (typeof body.title === "string") {
          return sendJson(res, 200, toPublic((await library.rename(id, body.title)) ?? paper));
        }
        // Tên đoán từ dòng chữ lớn nhất ở trang đầu PDF (giao diện gửi lên khi mở bài lần đầu).
        const guess = (body.guess ?? {}) as Record<string, unknown>;
        const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 400) : undefined);
        const updated = await library.setMetadata(id, { title: text(guess.title), authors: text(guess.authors), year: text(guess.year) }, "pdf");
        return sendJson(res, 200, toPublic(updated ?? paper));
      }
      case "DELETE ":
        if (chat.isBusy(id)) chat.cancel(id);
        graphs.cancelPaper(id);
        await library.trash(id);
        return sendJson(res, 200, { ok: true });
      case "POST move": {
        const { folder } = await readJsonBody(req);
        return sendJson(res, 200, await library.move(id, folder));
      }
      case "GET pdf": {
        // Bản đã gỡ chú thích Paper Reader: chú thích hiện ở lớp vẽ riêng, không bị vẽ hai lần.
        const bytes = paper.missing ? null : await embedService.viewBytes(id);
        if (!bytes) throw missingError();
        // ETag: mở lại bài chưa đổi thì chỉ trả 304. Range: PDF.js tải từng đoạn, nên trang đầu hiện ra
        // trước khi tải xong cả file (quan trọng khi mở trên iPad qua 3G).
        const tag = pdfTag(bytes);
        const headers = { "Content-Type": "application/pdf", "Cache-Control": "no-cache", ETag: tag, "Accept-Ranges": "bytes" };
        if (matchesTag(req.headers["if-none-match"], tag)) {
          res.writeHead(304, { ETag: tag, "Cache-Control": "no-cache" });
          res.end();
          return;
        }
        const ifRange = req.headers["if-range"];
        const range = typeof ifRange === "string" && ifRange !== tag ? null : parseRange(req.headers.range, bytes.length);
        if (range === "invalid") {
          res.writeHead(416, { "Content-Range": `bytes */${bytes.length}`, ETag: tag });
          res.end();
          return;
        }
        if (range) {
          res.writeHead(206, { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${bytes.length}`, "Content-Length": String(range.end - range.start + 1) });
          res.end(req.method === "HEAD" ? undefined : bytes.subarray(range.start, range.end + 1));
          return;
        }
        res.writeHead(200, { ...headers, "Content-Length": String(bytes.length) });
        res.end(req.method === "HEAD" ? undefined : bytes);
        return;
      }
      case "GET annotations":
        return sendJson(res, 200, await embedService.loadAnnotations(id));
      case "PUT annotations": {
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const items = validateAnnotations(body);
        const rev = Number(body.rev);
        const result = await embedService.saveAnnotations(id, items, Number.isSafeInteger(rev) ? rev : 0);
        await library.updateStats(id, { annotations: result.count });
        return sendJson(res, 200, { ok: true, ...result });
      }
      case "GET embed":
        return sendJson(res, 200, await embedService.status(id));
      case "POST embed": {
        const { enabled } = await readJsonBody(req);
        if (typeof enabled !== "boolean") throw new RequestError(t("Thiếu giá trị bật/tắt."));
        return sendJson(res, 200, await embedService.setPaperEnabled(id, enabled));
      }
      case "POST reveal": {
        if (ctx.remote) localOnly();
        const path = await library.pdfPath(id);
        if (!path) throw missingError();
        revealFile(path);
        return sendJson(res, 200, { ok: true });
      }
      case "GET chat":
        return sendJson(res, 200, { state: await chat.getState(id), busy: chat.isBusy(id) });
      case "POST chat": {
        const turnRequest = parseTurnRequest(await readJsonBody(req));
        if (chat.isBusy(id)) throw new RequestError(t("Trợ lý đang trả lời một câu khác cho bài này."), 409);
        const stream = streamEvents(res);
        const turn = await chat.runTurn(id, turnRequest, (event) => stream.write(event));
        if (turn.status === "done") {
          const state = await chat.getState(id);
          await library.updateStats(id, { turns: state.turns.filter((t) => t.status === "done").length });
          // Đồ thị nhỏ của bài tự dựng sau câu trả lời đầu tiên (nếu Cài đặt bật).
          void graphs.autoBuild(id).catch(() => {});
        }
        return;
      }
      case "GET chat/live": {
        if (!chat.isBusy(id)) {
          res.writeHead(204).end();
          return;
        }
        const stream = streamEvents(res);
        const unsubscribe = chat.subscribe(id, (event) => stream.write(event));
        if (!unsubscribe) res.end();
        else res.on("close", unsubscribe);
        return;
      }
      case "POST chat/cancel":
        return sendJson(res, 200, { cancelled: chat.cancel(id) });
      case "POST chat/reset": {
        const state = await chat.reset(id);
        await library.updateStats(id, { turns: 0 });
        return sendJson(res, 200, { state });
      }
      case "GET graph":
        return sendJson(res, 200, await graphs.info(id));
      case "POST graph": {
        const { source, model } = await readJsonBody(req);
        if (source !== "notes" && source !== "pdf") throw new RequestError(t("Nguồn dựng đồ thị không hợp lệ."));
        await graphs.enqueue(id, source, typeof model === "string" ? model : undefined);
        return sendJson(res, 200, await graphs.info(id));
      }
      case "PUT graph/topics": {
        const { topics } = await readJsonBody(req);
        await graphs.setTopics(id, topics);
        return sendJson(res, 200, await graphs.info(id));
      }
      case "POST graph/cancel":
        graphs.cancelPaper(id);
        return sendJson(res, 200, await graphs.info(id));
      case "DELETE graph":
        await graphs.remove(id);
        return sendJson(res, 200, await graphs.info(id));
    }
    if (sub === "page-images" && method === "GET") return sendJson(res, 200, await chat.pageImages.list(id));
    if (method === "PUT" && parts.length === 4 && parts[2] === "page-images") {
      const bytes = await readBody(req, 7 * 1024 * 1024);
      await chat.pageImages.save(id, Number(parts[3]), Number(req.headers["x-long-edge"]), bytes);
      return sendJson(res, 200, { ok: true });
    }
    if (method === "PUT" && parts.length === 4 && parts[2] === "appearances") {
      const key = String(req.headers["x-appearance-key"] ?? "");
      const png = await readBody(req, 8 * 1024 * 1024);
      await embedService.saveAppearance(id, parts[3] ?? "", key, png);
      return sendJson(res, 200, { ok: true });
    }
    throw new RequestError(t("Không có API này."), 404);
  }

  /**
   * `ctx`: cổng 127.0.0.1 gọi không có tham số này (chính máy tính). Cổng cho iPad (server/remote.ts) đã kiểm
   * tra Host, Origin và máy đã ghép nối trước khi gọi tới đây với `{ remote: true }`.
   */
  async function handler(req: IncomingMessage, res: ServerResponse, ctx: RequestContext = LOCAL_CONTEXT): Promise<void> {
    try {
      // Thông báo (lỗi, trang ghép nối) theo ngôn ngữ giao diện trong Cài đặt (đã đọc sẵn, không tốn gì).
      setUiLanguage((await settings.get()).uiLanguage);
      if (!ctx.remote) {
        // Chặn trang web lạ gọi vào máy chủ cục bộ (DNS rebinding, CSRF).
        if (!allowedHosts.has(String(req.headers.host ?? ""))) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end(t("Host không hợp lệ."));
          return;
        }
        const origin = req.headers.origin;
        if (origin && !allowedOrigins.has(origin)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end(t("Origin không hợp lệ."));
          return;
        }
      } else if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
        gzipResponses.add(res);
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD" && req.headers["x-paper-reader"] !== "1") {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end(t("Thiếu header X-Paper-Reader."));
          return;
        }
        await handleApi(req, res, url, ctx);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      await serveStatic(req, res, url.pathname);
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, status, { error: (error as Error).message || t("Lỗi không xác định.") });
    }
  }

  return Object.assign(handler, {
    /** Ghi nốt chú thích đang chờ vào file PDF trước khi tắt. */
    flush: async (timeoutMs?: number) => {
      await embedService.flush(timeoutMs);
    },
    /** Dừng theo dõi thư mục, đóng cổng cho iPad và các kết nối sự kiện (khi tắt phần mềm, trong test). */
    close: () => {
      library.close();
      events.close();
      void remote.close();
    },
    library,
    /** Cài đặt hiện tại. */
    settings: () => settings.get(),
    /** Cổng "Dùng trên iPad". */
    remote,
    graphs,
    libraryChat,
    events,
  });
}

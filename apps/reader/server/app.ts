/*
 * Máy chủ HTTP cục bộ (chỉ nghe ở 127.0.0.1): phục vụ giao diện và API.
 */
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Annotation, AppStatus, LibraryInfo, LibraryScope, StreamEvent } from "../shared/types.ts";
import { ChatService, parseTurnRequest, RequestError } from "./chat.ts";
import { type AuthStatus, type ClaudeCommand, findClaude, getAuthStatus, getClaudeVersion } from "./claudeCli.ts";
import { type EmbedOptions, EmbedService } from "./embed.ts";
import { EventHub } from "./events.ts";
import { canPickFile, canPickFolder, pickFolderDialog, pickPdfFiles } from "./filePicker.ts";
import { GraphService } from "./graph.ts";
import { isValidPaperId, Library, toPublic } from "./library.ts";
import { LibraryChatService, parseLibraryRequest, parseScope } from "./libraryChat.ts";
import { resolveInside, trashDefault } from "./libraryFs.ts";
import { defaultLibraryDir } from "./paths.ts";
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
}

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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(data);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RequestError("Dữ liệu gửi lên quá lớn.", 413);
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
    throw new RequestError("Dữ liệu JSON không hợp lệ.");
  }
}

function validateAnnotations(body: unknown): Annotation[] {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new RequestError("Thiếu danh sách chú thích.");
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
    if (refresh || !infoCache || infoCache.path !== claude.path || Date.now() - infoCache.at > 5 * 60_000) {
      const [version, auth] = await Promise.all([getClaudeVersion(claude), getAuthStatus(claude)]);
      infoCache = { path: claude.path, at: Date.now(), version, auth };
    }
    return { claude, version: infoCache.version, auth: infoCache.auth };
  };

  embed = new EmbedService(library, settings, options.embed);
  const embedService = embed;
  const chat = new ChatService({
    dataDir: options.dataDir,
    library,
    settings,
    locateClaude,
    // Trợ lý đọc bản đã gỡ chú thích Paper Reader (giống bản giao diện hiển thị).
    readPdf: (id) => embedService.viewBytes(id),
  });
  const graphs = new GraphService({ library, settings, chat, locateClaude });
  const libraryChat = new LibraryChatService({ dataDir: options.dataDir, settings, graphs, chat, locateClaude });
  graphs.onChange((paperId) => events.send({ type: "graph", paperId }));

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
    try {
      const info = await stat(target);
      if (!info.isFile()) throw new Error("not a file");
    } catch {
      // Đường dẫn của giao diện (không phải file): trả về index.html.
      if (extname(relative)) {
        res.writeHead(404).end();
        return;
      }
      target = join(webRoot, "index.html");
      try {
        await stat(target);
      } catch {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Chưa build giao diện. Chạy: pnpm -F paper-reader-app build");
        return;
      }
    }
    const isAsset = target.includes(`${sep}assets${sep}`);
    res.writeHead(200, {
      "Content-Type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(target).pipe(res);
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

  async function handleLibrary(req: IncomingMessage, res: ServerResponse, method: string, action: string, url: URL): Promise<void> {
    if (method === "GET" && action === "") return sendJson(res, 200, await libraryInfo());
    if (method === "POST" && action === "refresh") {
      await library.refresh();
      return sendJson(res, 200, await libraryInfo());
    }
    if (method === "POST" && action === "setup") {
      const { dir } = await readJsonBody(req);
      if (dir !== undefined && (typeof dir !== "string" || !dir.trim())) throw new RequestError("Đường dẫn thư mục không hợp lệ.");
      await library.setup(typeof dir === "string" ? dir.trim() : undefined);
      events.send({ type: "settings" });
      return sendJson(res, 200, await libraryInfo());
    }
    if (method === "POST" && action === "pick-folder") {
      if (!folderPickerAvailable()) throw new RequestError("Máy này không mở được hộp thoại chọn thư mục.", 501);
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
      if (!filePickerAvailable()) throw new RequestError("Máy này không mở được hộp thoại chọn file.", 501);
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
    throw new RequestError("Không có API này.", 404);
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // bỏ "api"

    if (parts[0] === "ping") return sendJson(res, 200, { app: "paper-reader", ok: true });

    if (parts[0] === "events" && method === "GET") {
      events.add(res);
      return;
    }

    await library.ready;

    if (parts[0] === "status" && method === "GET") {
      const info = await claudeInfo(url.searchParams.has("refresh"));
      const status: AppStatus = {
        claude: info.claude
          ? { found: true, path: info.claude.path, source: info.claude.source, version: info.version }
          : { found: false },
        auth: info.auth,
        rateLimit: chat.lastRateLimit,
        settings: await settings.get(),
        dataDir: options.dataDir,
        filePicker: filePickerAvailable(),
        folderPicker: folderPickerAvailable(),
      };
      return sendJson(res, 200, status);
    }

    if (parts[0] === "settings" && method === "PUT") {
      const before = await settings.get();
      const next = await settings.update((await readJsonBody(req)) as never);
      claudeCache = null;
      infoCache = null;
      if (next.libraryDir !== before.libraryDir) await library.reload();
      events.send({ type: "settings" });
      return sendJson(res, 200, next);
    }

    if (parts[0] === "library") return handleLibrary(req, res, method, parts.slice(1).join("/"), url);

    if (parts[0] === "library-chat") {
      const action = parts.slice(1).join("/");
      if (method === "GET" && action === "") return sendJson(res, 200, await libraryChat.info(scopeFromQuery(url)));
      if (method === "POST" && action === "") {
        const request = parseLibraryRequest(await readJsonBody(req));
        if (libraryChat.isBusy(request.scope)) throw new RequestError("Claude đang trả lời một câu hỏi khác ở đây.", 409);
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
        return sendJson(res, 200, await libraryChat.preview(scopeFromBody(body), question));
      }
      if (method === "POST" && action === "cancel") return sendJson(res, 200, { cancelled: libraryChat.cancel(scopeFromBody(await readJsonBody(req))) });
      if (method === "POST" && action === "reset") {
        const scope = scopeFromBody(await readJsonBody(req));
        await libraryChat.reset(scope);
        return sendJson(res, 200, await libraryChat.info(scope));
      }
      throw new RequestError("Không có API này.", 404);
    }

    if (parts[0] === "graph") {
      const action = parts.slice(1).join("/");
      if (method === "GET" && action === "") return sendJson(res, 200, await graphs.overview(scopeFromQuery(url)));
      if (method === "GET" && action === "view") {
        const paper = url.searchParams.get("paper");
        const shared = url.searchParams.get("shared");
        const sharedOnly = shared === "1" ? true : shared === "0" ? false : "auto";
        if (paper) {
          if (!isValidPaperId(paper)) throw new RequestError("Mã bài báo không hợp lệ.", 404);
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
      throw new RequestError("Không có API này.", 404);
    }

    if (parts[0] !== "papers") throw new RequestError("Không có API này.", 404);

    if (parts.length === 1 && method === "GET") return sendJson(res, 200, library.list());

    const id = parts[1] ?? "";
    if (!isValidPaperId(id)) throw new RequestError("Mã bài báo không hợp lệ.", 404);
    const paper = await library.get(id);
    if (!paper) throw new RequestError("Không tìm thấy bài báo.", 404);
    const sub = parts.slice(2).join("/");
    const missingError = () =>
      new RequestError("File của bài này không còn trong thư viện (đã bị xóa hoặc chuyển ra ngoài thư mục thư viện).", 404);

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
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": String(bytes.length),
          "Cache-Control": "no-cache",
        });
        res.end(bytes);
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
        if (typeof enabled !== "boolean") throw new RequestError("Thiếu giá trị bật/tắt.");
        return sendJson(res, 200, await embedService.setPaperEnabled(id, enabled));
      }
      case "POST reveal": {
        const path = await library.pdfPath(id);
        if (!path) throw missingError();
        revealFile(path);
        return sendJson(res, 200, { ok: true });
      }
      case "GET chat":
        return sendJson(res, 200, { state: await chat.getState(id), busy: chat.isBusy(id) });
      case "POST chat": {
        const turnRequest = parseTurnRequest(await readJsonBody(req));
        if (chat.isBusy(id)) throw new RequestError("Trợ lý đang trả lời một câu khác cho bài này.", 409);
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
        if (source !== "notes" && source !== "pdf") throw new RequestError("Nguồn dựng đồ thị không hợp lệ.");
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
    throw new RequestError("Không có API này.", 404);
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // Chặn trang web lạ gọi vào máy chủ cục bộ (DNS rebinding, CSRF).
      if (!allowedHosts.has(String(req.headers.host ?? ""))) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("Host không hợp lệ.");
        return;
      }
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(origin)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("Origin không hợp lệ.");
        return;
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD" && req.headers["x-paper-reader"] !== "1") {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("Thiếu header X-Paper-Reader.");
          return;
        }
        await handleApi(req, res, url);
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
      sendJson(res, status, { error: (error as Error).message || "Lỗi không xác định." });
    }
  }

  return Object.assign(handler, {
    /** Ghi nốt chú thích đang chờ vào file PDF trước khi tắt. */
    flush: async (timeoutMs?: number) => {
      await embedService.flush(timeoutMs);
    },
    /** Dừng theo dõi thư mục và đóng các kết nối sự kiện (khi tắt phần mềm, trong test). */
    close: () => {
      library.close();
      events.close();
    },
    library,
    graphs,
    libraryChat,
    events,
  });
}

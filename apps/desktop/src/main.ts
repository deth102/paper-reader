/*
 * Paper Reader bản desktop (Electron).
 * - Máy chủ đọc báo (apps/reader/server) chạy ngay trong tiến trình này; giao diện mở trong cửa sổ riêng.
 * - Dữ liệu dùng chung với bản chạy bằng trình duyệt (%LOCALAPPDATA%\PaperReader); thư viện mặc định là
 *   Documents\Paper Reader Library (đổi được trong Cài đặt).
 * - Nếu bản chạy bằng trình duyệt đang mở thì dùng luôn máy chủ đó, để không có hai nơi cùng ghi dữ liệu.
 * - Hộp thoại chọn file, chọn thư mục và Thùng rác dùng của Electron (không cần PowerShell).
 *
 * Biến môi trường (chủ yếu cho kiểm thử tự động): PAPER_READER_DATA_DIR, PAPER_READER_PORT,
 * PAPER_READER_LIBRARY_DIR, PAPER_READER_TRASH_DIR (thay Thùng rác thật), PAPER_READER_WEB_DIR,
 * PAPER_READER_NO_EXTERNAL=1 (không mở ứng dụng ngoài, chỉ ghi lại), PAPER_READER_SAVE_DIR (lưu file tải xuống
 * vào đây, không hỏi), PAPER_READER_PICK_FILE, PAPER_READER_PICK_FOLDER (thay hộp thoại chọn file, thư mục).
 */
import { type FSWatcher, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  type ContextMenuParams,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  nativeTheme,
  type OpenDialogOptions,
  screen,
  session,
  shell,
} from "electron";
import { createApp } from "../../reader/server/app.ts";
import { LIBRARY_FOLDER_NAME } from "../../reader/server/paths.ts";
import { sanitizeSettings } from "../../reader/server/settings.ts";
import { defaultDataDir } from "../../reader/server/storage.ts";
import { setUiLanguage, t, type UiLanguage } from "../../reader/shared/i18n.ts";
import type { Settings, Theme } from "../../reader/shared/types.ts";
import { externalTarget, routeFromArgv, sameOrigin, sanitizeWindowState, type WindowState } from "./helpers.ts";

const APP_ID = "com.paperreader.desktop";
const PREFERRED_PORT = Number(process.env.PAPER_READER_PORT) || 5179;
const dataDir = defaultDataDir();
const noExternal = process.env.PAPER_READER_NO_EXTERNAL === "1";
const saveDir = process.env.PAPER_READER_SAVE_DIR || "";

interface Backend {
  url: string;
  /** true: máy chủ chạy trong app này; false: dùng chung máy chủ của bản chạy bằng trình duyệt. */
  own: boolean;
  flush(): Promise<void>;
  close(): void;
}

/** Khi chạy thử (PAPER_READER_NO_EXTERNAL=1): ghi lại các lần định mở ứng dụng ngoài, để kiểm thử đọc lại. */
const testHooks: { externalLog: { kind: string; target: string }[]; backend?: { url: string; own: boolean } } = {
  externalLog: [],
};
if (noExternal) (globalThis as Record<string, unknown>).__paperReaderTest = testHooks;

function logExternal(kind: string, target: string): void {
  testHooks.externalLog.push({ kind, target });
  console.log(t("[mở {kind}] {target}", { kind, target }));
}

let mainWindow: BrowserWindow | null = null;
let backend: Backend | null = null;
let pendingRoute = routeFromArgv(process.argv);
let quitting = false;

// ---------- Theme và ngôn ngữ (theo Cài đặt của app) ----------

/** Nền cửa sổ trước khi trang kịp vẽ: màu nền của từng theme (khớp --canvas trong styles.css). */
const WINDOW_BG: Record<Theme, string> = { light: "#ffffff", dark: "#1b1a18", sepia: "#fbf6ea", contrast: "#ffffff" };
let currentTheme: Theme = "light";
let menuLanguage: UiLanguage | null = null;

function readSettingsFile(): Settings {
  try {
    return sanitizeSettings(JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")));
  } catch {
    return sanitizeSettings(undefined);
  }
}

/** Theme Tối: thanh tiêu đề, menu, thanh cuộn tối theo. Đổi ngôn ngữ: dựng lại menu. */
function applySettings(settings: Settings): void {
  currentTheme = settings.theme;
  nativeTheme.themeSource = settings.theme === "dark" ? "dark" : "light";
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(WINDOW_BG[settings.theme]);
  if (settings.uiLanguage !== menuLanguage) {
    menuLanguage = settings.uiLanguage;
    setUiLanguage(settings.uiLanguage);
    Menu.setApplicationMenu(buildMenu());
  }
}

/** Dùng chung máy chủ của bản chạy bằng trình duyệt: theo dõi file cài đặt (máy chủ đó ghi khi bạn đổi Cài đặt). */
function watchSettingsFile(): FSWatcher | null {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return watch(dataDir, (_event, file) => {
      if (file !== "settings.json") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => applySettings(readSettingsFile()), 150);
    });
  } catch {
    return null;
  }
}

// Dữ liệu riêng của Electron (bộ nhớ đệm, vị trí cửa sổ) để chung chỗ với dữ liệu của Paper Reader.
app.setPath("userData", join(dataDir, "desktop"));
app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  // Đã có một cửa sổ Paper Reader: chuyển link (nếu có) cho cửa sổ đó rồi thoát.
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const route = routeFromArgv(argv);
    if (!mainWindow) {
      if (route) pendingRoute = route;
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (route) navigate(route);
  });

  app.on("window-all-closed", () => app.quit());

  app.on("before-quit", (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
    if (quitting || !backend?.own) return;
    // Ghi nốt chú thích đang chờ vào file PDF rồi mới thoát.
    quitting = true;
    event.preventDefault();
    const current = backend;
    void current
      .flush()
      .catch(() => {})
      .finally(() => {
        current.close();
        app.exit(0);
      });
  });

  void app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      dialog.showErrorBox("Paper Reader", t("Không khởi động được Paper Reader:\n{message}", { message: error instanceof Error ? error.message : String(error) }));
      app.exit(1);
    });
}

async function start(): Promise<void> {
  applySettings(readSettingsFile());
  setupDownloads();
  backend = await startBackend();
  if (!backend.own) watchSettingsFile();
  testHooks.backend = { url: backend.url, own: backend.own };
  mainWindow = createWindow(backend.url, pendingRoute);
  pendingRoute = null;
}

// ---------- Máy chủ ----------

function webDir(): string {
  if (process.env.PAPER_READER_WEB_DIR) return process.env.PAPER_READER_WEB_DIR;
  return app.isPackaged ? join(process.resourcesPath, "web") : join(__dirname, "..", "..", "reader", "dist");
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

async function isPaperReader(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    return ((await res.json()) as { app?: unknown }).app === "paper-reader";
  } catch {
    return false;
  }
}

async function showOpenDialog(options: OpenDialogOptions): Promise<string[]> {
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

/** Nút "Thêm PDF": chọn một hay nhiều file (app chép vào thư mục đang chọn, file gốc giữ nguyên). */
function pickFiles(): Promise<string[]> {
  return showOpenDialog({
    title: t("Paper Reader - Thêm file PDF vào thư viện"),
    filters: [{ name: "PDF", extensions: ["pdf"] }],
    properties: ["openFile", "multiSelections"],
  });
}

/** Chọn thư mục thư viện. */
async function pickFolder(startDir?: string): Promise<string | null> {
  const paths = await showOpenDialog({
    title: t("Paper Reader - Chọn thư mục thư viện"),
    ...(startDir ? { defaultPath: startDir } : {}),
    properties: ["openDirectory", "createDirectory"],
  });
  return paths[0] ?? null;
}

/** Xóa bài: đưa file vào Thùng rác của Windows. */
async function trashItem(path: string): Promise<void> {
  // Máy chủ chỉ gọi hàm này khi không có PAPER_READER_TRASH_DIR. Khi chạy thử thì không được đụng Thùng rác thật.
  if (noExternal) throw new Error(t("Chế độ chạy thử (PAPER_READER_NO_EXTERNAL=1) cần PAPER_READER_TRASH_DIR."));
  await shell.trashItem(path);
}

function openFolder(path: string): void {
  if (noExternal) logExternal("folder", path);
  else void shell.openPath(path);
}

function revealFile(path: string): void {
  if (noExternal) logExternal("file", path);
  else shell.showItemInFolder(path);
}

async function startBackend(): Promise<Backend> {
  let handler: RequestListener = (_req, res) => {
    res.writeHead(503).end();
  };
  const server = createServer((req, res) => handler(req, res));
  let port: number;
  try {
    port = await listen(server, PREFERRED_PORT);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    if (await isPaperReader(PREFERRED_PORT)) {
      return { url: `http://127.0.0.1:${PREFERRED_PORT}/`, own: false, flush: async () => {}, close: () => {} };
    }
    // Cổng bị chương trình khác dùng: chọn cổng trống bất kỳ.
    port = await listen(server, 0);
  }
  mkdirSync(dataDir, { recursive: true });
  const paperApp = createApp({
    dataDir,
    webDir: webDir(),
    port,
    defaultLibraryDir: async () => join(app.getPath("documents"), LIBRARY_FOLDER_NAME),
    openFolder,
    revealFile,
    pickFiles,
    pickFolder,
    trashItem,
    onSettingsChange: applySettings,
  });
  handler = paperApp;
  return {
    url: `http://127.0.0.1:${port}/`,
    own: true,
    flush: () => paperApp.flush(8000),
    close: () => server.close(),
  };
}

// ---------- Cửa sổ ----------

function windowStateFile(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadWindowState(): WindowState {
  let raw: unknown = null;
  try {
    raw = JSON.parse(readFileSync(windowStateFile(), "utf8"));
  } catch {
    // Lần đầu chạy hoặc file hỏng: dùng kích thước mặc định.
  }
  return sanitizeWindowState(
    raw,
    screen.getPrimaryDisplay().workArea,
    screen.getAllDisplays().map((d) => d.workArea),
  );
}

function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const maximized = win.isMaximized();
  const bounds = maximized || win.isMinimized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
  const state: WindowState = { ...bounds, maximized };
  try {
    const file = windowStateFile();
    mkdirSync(app.getPath("userData"), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(state));
    renameSync(`${file}.tmp`, file);
  } catch {
    // Không lưu được vị trí cửa sổ thì thôi.
  }
}

function openOutside(url: string): void {
  const target = externalTarget(url);
  if (!target) return;
  if (noExternal) logExternal("link", target);
  else void shell.openExternal(target);
}

function createWindow(baseUrl: string, route: string | null): BrowserWindow {
  const state = loadWindowState();
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: "Paper Reader",
    backgroundColor: WINDOW_BG[currentTheme],
    autoHideMenuBar: true,
    // Bản đã cài dùng biểu tượng gắn trong Paper Reader.exe.
    ...(app.isPackaged ? {} : { icon: join(__dirname, "..", "build", "icon.png") }),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  if (state.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());
  // Phòng khi trang không vẽ được (máy chủ lỗi): vẫn hiện cửa sổ.
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  }, 4000);

  // Link ra ngoài (bài báo trên web, DOI...) mở bằng ứng dụng mặc định, không mở trong app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (sameOrigin(url, baseUrl)) return;
    event.preventDefault();
    openOutside(url);
  });
  win.webContents.on("context-menu", (_event, params) => showContextMenu(win, params));
  win.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit" && !win.isDestroyed()) win.reload();
  });
  win.on("close", () => saveWindowState(win));
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  void win.loadURL(baseUrl + (route ?? ""));
  return win;
}

/** Chuyển giao diện tới một đường dẫn (#/paper/<id>...) mà không tải lại trang. */
function navigate(route: string): void {
  const win = mainWindow;
  if (!win || win.isDestroyed() || !backend) return;
  if (!sameOrigin(win.webContents.getURL(), backend.url)) {
    void win.loadURL(backend.url + route);
    return;
  }
  void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)};`);
}

function setupDownloads(): void {
  session.defaultSession.on("will-download", (_event, item) => {
    const name = basename(item.getFilename()) || "paper-reader-download";
    if (saveDir) {
      item.setSavePath(join(saveDir, name));
      return;
    }
    item.setSaveDialogOptions({ title: t("Lưu file"), buttonLabel: t("Lưu"), defaultPath: join(app.getPath("downloads"), name) });
  });
}

function showContextMenu(win: BrowserWindow, params: ContextMenuParams): void {
  const items: MenuItemConstructorOptions[] = [];
  const link = params.linkURL ? externalTarget(params.linkURL) : null;
  if (link && !(backend && sameOrigin(link, backend.url))) {
    items.push(
      { label: t("Mở liên kết trong trình duyệt"), click: () => openOutside(link) },
      { label: t("Sao chép liên kết"), click: () => clipboard.writeText(link) },
    );
  }
  if (params.isEditable) {
    if (items.length) items.push({ type: "separator" });
    const flags = params.editFlags;
    items.push(
      { role: "undo", label: t("Hoàn tác"), enabled: flags.canUndo },
      { role: "redo", label: t("Làm lại"), enabled: flags.canRedo },
      { type: "separator" },
      { role: "cut", label: t("Cắt"), enabled: flags.canCut },
      { role: "copy", label: t("Sao chép"), enabled: flags.canCopy },
      { role: "paste", label: t("Dán"), enabled: flags.canPaste },
      { type: "separator" },
      { role: "selectAll", label: t("Chọn tất cả"), enabled: flags.canSelectAll },
    );
  } else if (params.selectionText.trim()) {
    if (items.length) items.push({ type: "separator" });
    items.push({ role: "copy", label: t("Sao chép") });
  }
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

function showAbout(): void {
  const server = backend
    ? backend.own
      ? backend.url
      : `${backend.url} ${t("(dùng chung với bản Paper Reader đang chạy bằng trình duyệt)")}`
    : t("chưa chạy");
  void dialog.showMessageBox({
    type: "info",
    title: t("Giới thiệu Paper Reader"),
    message: `Paper Reader ${app.getVersion()}`,
    detail: t("Trợ lý đọc báo khoa học, AI chạy bằng Claude Code trên máy.\n\nDữ liệu: {dataDir}\nMáy chủ: {server}\nElectron {electron}", { dataDir, server, electron: process.versions.electron }),
    buttons: [t("Đóng")],
  });
}

function buildMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: t("Tệp"),
      submenu: [
        { label: t("Thư viện"), accelerator: "Alt+1", click: () => navigate("#/") },
        { label: t("Đồ thị"), accelerator: "Alt+2", click: () => navigate("#/graph") },
        { label: t("Hỏi các bài trong thư viện"), click: () => navigate("#/ask") },
        { type: "separator" },
        { label: t("Cài đặt"), accelerator: "CmdOrCtrl+,", click: () => navigate("#/settings") },
        { label: t("Mở thư mục dữ liệu của app"), click: () => openFolder(dataDir) },
        { type: "separator" },
        { role: "quit", label: t("Thoát") },
      ],
    },
    {
      label: t("Sửa"),
      submenu: [
        { role: "undo", label: t("Hoàn tác") },
        { role: "redo", label: t("Làm lại") },
        { type: "separator" },
        { role: "cut", label: t("Cắt") },
        { role: "copy", label: t("Sao chép") },
        { role: "paste", label: t("Dán") },
        { role: "selectAll", label: t("Chọn tất cả") },
      ],
    },
    {
      label: t("Xem"),
      submenu: [
        { role: "reload", label: t("Tải lại") },
        { type: "separator" },
        { role: "resetZoom", label: t("Cỡ chữ gốc") },
        { role: "zoomIn", label: t("Phóng to") },
        { role: "zoomOut", label: t("Thu nhỏ") },
        { type: "separator" },
        { role: "togglefullscreen", label: t("Toàn màn hình") },
        { role: "toggleDevTools", label: t("Công cụ cho nhà phát triển") },
      ],
    },
    { label: t("Trợ giúp"), submenu: [{ label: t("Giới thiệu Paper Reader"), click: showAbout }] },
  ];
  return Menu.buildFromTemplate(template);
}

/*
 * Khởi động phần mềm đọc báo:  node server/main.ts [--port 5179] [--no-open]
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setUiLanguage, t } from "../shared/i18n.ts";
import { createApp } from "./app.ts";
import { defaultDataDir } from "./storage.ts";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const portArg = args.indexOf("--port");
const port = Number(portArg >= 0 ? args[portArg + 1] : (process.env.PAPER_READER_PORT ?? 5179));
const shouldOpen = !args.includes("--no-open") && process.env.PAPER_READER_NO_OPEN !== "1";
const dataDir = defaultDataDir();
const webDir = process.env.PAPER_READER_WEB_DIR ?? join(here, "..", "dist");
const url = `http://127.0.0.1:${port}/`;

function openBrowser(target: string): void {
  const [command, commandArgs] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", target]]
      : process.platform === "darwin"
        ? ["open", [target]]
        : ["xdg-open", [target]];
  try {
    spawn(command as string, commandArgs as string[], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    console.log(t("Mở trình duyệt tại: {target}", { target }));
  }
}

async function alreadyRunning(): Promise<boolean> {
  try {
    const res = await fetch(`${url}api/ping`, { signal: AbortSignal.timeout(1500) });
    return ((await res.json()) as { app?: string }).app === "paper-reader";
  } catch {
    return false;
  }
}

await mkdir(dataDir, { recursive: true });
// PAPER_READER_NO_EXTERNAL=1 (khi chạy thử tự động): không mở File Explorer, chỉ ghi ra màn hình.
const noExternal = process.env.PAPER_READER_NO_EXTERNAL === "1";
const app = createApp({
  dataDir,
  webDir,
  port,
  // Cổng "Dùng trên iPad" chỉ mở sau khi cổng chính mở được (nếu Paper Reader đang chạy sẵn thì thoát luôn).
  autoStartRemote: false,
  ...(noExternal
    ? {
        openFolder: (path: string) => console.log(t("[mở thư mục] {path}", { path })),
        revealFile: (path: string) => console.log(t("[mở thư mục, chọn file] {path}", { path })),
      }
    : {}),
});
// Dòng in ra màn hình theo ngôn ngữ giao diện trong Cài đặt.
setUiLanguage((await app.settings()).uiLanguage);
const server = createServer(app);
server.on("error", async (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE" && (await alreadyRunning())) {
    console.log(t("Paper Reader đang chạy sẵn tại {url}", { url }));
    if (shouldOpen) openBrowser(url);
    process.exit(0);
  }
  console.error(t("Không khởi động được máy chủ ở cổng {port}: {message}", { port, message: error.message }));
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(t("Paper Reader đang chạy tại {url}", { url }));
  console.log(t("Dữ liệu (chú thích, lịch sử chat): {dataDir}", { dataDir }));
  void app.library.ready.then(() => console.log(t("Thư viện: {root}", { root: app.library.root })));
  void app.remote.start().then(async () => {
    const info = await app.remote.info();
    if (info.enabled) {
      const where = info.listening ? (info.urls[0]?.url ?? t("cổng {port}", { port: info.port })) : (info.error ?? t("chưa mở được cổng"));
      console.log(t("Dùng trên iPad: {where}", { where }));
    }
  });
  console.log(t("Nhấn Ctrl+C để tắt."));
  if (shouldOpen) openBrowser(url);
});

let stopping = false;
// SIGHUP: đóng cửa sổ dòng lệnh trên Windows; SIGBREAK: Ctrl+Break.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    app.close();
    server.close();
    // Ghi nốt chú thích đang chờ vào file PDF rồi mới thoát.
    void app.flush(5000).finally(() => process.exit(0));
  });
}

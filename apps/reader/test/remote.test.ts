/*
 * Dùng trên iPad: cổng thứ hai cho máy đã ghép nối. Mọi test chỉ nghe ở 127.0.0.1 (địa chỉ cố định thay cho
 * Tailscale/LAN), nên không bao giờ mở cổng ra mạng và Windows không hỏi về tường lửa.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppStatus, RemoteInfo } from "../shared/types.ts";
import { type AppOptions, createApp, parseRange } from "../server/app.ts";
import { describeDevice, isAllowedRemoteHost, isPrivateLanIp, isTailscaleIp, lanIps, pickTailscaleIp } from "../server/remote.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const FIXTURE_PDF = fileURLToPath(new URL("../e2e/fixtures/toy-paper.pdf", import.meta.url));
const H = { "X-Paper-Reader": "1" };

let tmp: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
const savedRemoteHost = process.env.PAPER_READER_REMOTE_HOST;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "paper-reader-remote-"));
  process.env.PAPER_READER_CLAUDE = FAKE_CLAUDE;
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude-config");
  delete process.env.PAPER_READER_REMOTE_HOST;
});
afterAll(async () => {
  delete process.env.PAPER_READER_CLAUDE;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  if (savedRemoteHost !== undefined) process.env.PAPER_READER_REMOTE_HOST = savedRemoteHost;
  await rm(tmp, { recursive: true, force: true });
});

/** Cổng ngẫu nhiên còn trống trên 127.0.0.1. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Yêu cầu HTTP thô (đặt được Host, đọc được header gốc như Content-Encoding). */
function raw(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

const json = <T>(body: Buffer): T => JSON.parse(body.toString("utf8")) as T;

interface Running {
  app: ReturnType<typeof createApp>;
  server: Server;
  port: number;
  base: string;
  dataDir: string;
  stop(): Promise<void>;
}

async function start(name: string, extra: Partial<AppOptions> = {}, dataDir = join(tmp, `${name}-data`)): Promise<Running> {
  const webDir = join(tmp, `${name}-web`);
  await mkdir(webDir, { recursive: true });
  await writeFile(join(webDir, "index.html"), `<!doctype html><title>Paper Reader</title>${"<!-- giao diện -->".repeat(120)}`);
  await writeFile(join(webDir, "manifest.webmanifest"), JSON.stringify({ name: "Paper Reader", display: "standalone" }));
  const port = await freePort();
  const app = createApp({
    dataDir,
    webDir,
    port,
    defaultLibraryDir: async () => join(tmp, `${name}-library`),
    watchLibrary: false,
    remote: { host: "127.0.0.1" },
    ...extra,
  });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return {
    app,
    server,
    port,
    base: `http://127.0.0.1:${port}`,
    dataDir,
    async stop() {
      app.close();
      await app.remote.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

async function remoteInfo(r: Running): Promise<RemoteInfo> {
  return (await (await fetch(`${r.base}/api/remote`)).json()) as RemoteInfo;
}

async function configure(r: Running, patch: Record<string, unknown>): Promise<{ status: number; info: RemoteInfo & { error?: string } }> {
  const res = await fetch(`${r.base}/api/remote`, { method: "PUT", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  return { status: res.status, info: (await res.json()) as RemoteInfo };
}

async function pair(port: number, code: string, headers: Record<string, string> = {}) {
  const res = await raw(port, "/api/pair", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", ...headers },
    body: JSON.stringify({ code, touch: true, standalone: false }),
  });
  const setCookie = res.headers["set-cookie"]?.[0] ?? "";
  return { ...res, setCookie, cookie: setCookie.split(";")[0] ?? "" };
}

describe("Địa chỉ mạng và tên máy", () => {
  it("nhận đúng dải Tailscale và mạng LAN", () => {
    expect(isTailscaleIp("100.64.0.1")).toBe(true);
    expect(isTailscaleIp("100.127.255.254")).toBe(true);
    expect(isTailscaleIp("100.63.1.1")).toBe(false);
    expect(isTailscaleIp("100.128.0.1")).toBe(false);
    expect(isTailscaleIp("192.168.1.5")).toBe(false);
    expect(isPrivateLanIp("192.168.1.5")).toBe(true);
    expect(isPrivateLanIp("10.2.3.4")).toBe(true);
    expect(isPrivateLanIp("172.20.0.9")).toBe(true);
    expect(isPrivateLanIp("172.32.0.9")).toBe(false);
    expect(isPrivateLanIp("8.8.8.8")).toBe(false);
  });

  it("chọn địa chỉ Tailscale theo tên card mạng, hoặc theo địa chỉ chính Tailscale báo", () => {
    const iface = (address: string, internal = false) => ({ address, family: "IPv4", internal, netmask: "", mac: "", cidr: null }) as never;
    const windows = { Ethernet: [iface("10.20.30.40")], Tailscale: [iface("100.101.102.103")], Loopback: [iface("127.0.0.1", true)] };
    expect(pickTailscaleIp(windows)).toBe("100.101.102.103");
    // Card 4G cũng có thể mang địa chỉ 100.64/10: không đoán bừa nếu Tailscale không xác nhận.
    const mac = { en0: [iface("192.168.1.9")], utun4: [iface("100.90.1.2")], pdp_ip0: [iface("100.70.0.5")] };
    expect(pickTailscaleIp(mac)).toBeUndefined();
    expect(pickTailscaleIp(mac, ["100.90.1.2"])).toBe("100.90.1.2");
    expect(lanIps(windows)).toEqual(["10.20.30.40"]);
  });

  it("chỉ nhận Host là địa chỉ IP, tên máy một chữ hoặc *.ts.net", () => {
    expect(isAllowedRemoteHost("100.101.102.103:5180")).toBe(true);
    expect(isAllowedRemoteHost("[fd7a:115c:a1e0::1]:5180")).toBe(true);
    expect(isAllowedRemoteHost("may-tinh:5180")).toBe(true);
    expect(isAllowedRemoteHost("may-tinh.tail1234.ts.net:5180")).toBe(true);
    expect(isAllowedRemoteHost("evil.example:5180")).toBe(false);
    expect(isAllowedRemoteHost("100.101.102.103.evil.example")).toBe(false);
    expect(isAllowedRemoteHost("ts.net.evil.example")).toBe(false);
  });

  it("đoán tên máy từ trình duyệt", () => {
    const ipadSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    expect(describeDevice(ipadSafari, { touch: true })).toBe("iPad · Safari");
    expect(describeDevice(ipadSafari, { touch: false })).toBe("Mac · Safari");
    expect(describeDevice("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", { standalone: true })).toBe("iPad · app màn hình chính");
    expect(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0 Mobile Safari/604.1")).toBe("iPhone · Chrome");
  });

  it("đọc header Range", () => {
    expect(parseRange(undefined, 1000)).toBeNull();
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=500-5000", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange("bytes=1000-", 1000)).toBe("invalid");
    expect(parseRange("bytes=0-1,5-9", 1000)).toBeNull();
  });
});

describe("Cổng cho iPad", () => {
  let r: Running;
  let remotePort: number;
  let cookie = "";

  beforeAll(async () => {
    r = await start("main");
    remotePort = await freePort();
  });
  afterAll(() => r.stop());

  it("mặc định tắt; bật thì mở cổng và có mã ghép nối", async () => {
    const before = await remoteInfo(r);
    expect(before).toMatchObject({ enabled: false, listening: false, network: "tailscale", devices: [] });
    expect(before.code).toBeUndefined();
    await expect(raw(remotePort, "/")).rejects.toThrow();

    const { status, info } = await configure(r, { enabled: true, port: remotePort });
    expect(status).toBe(200);
    expect(info).toMatchObject({ enabled: true, listening: true, port: remotePort, urls: [{ url: `http://127.0.0.1:${remotePort}`, kind: "test" }] });
    expect(info.code).toMatch(/^\d{6}$/);
  });

  it("máy chưa ghép nối chỉ thấy trang ghép nối, manifest và lỗi 401", async () => {
    const page = await raw(remotePort, "/");
    expect(page.status).toBe(200);
    expect(page.body.toString()).toContain("Ghép nối máy này với máy tính");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect((await raw(remotePort, "/api/library")).status).toBe(401);
    expect((await raw(remotePort, "/api/papers")).status).toBe(401);
    expect((await raw(remotePort, "/manifest.webmanifest")).status).toBe(200);
    expect(json<{ paired: boolean }>((await raw(remotePort, "/api/ping")).body)).toMatchObject({ app: "paper-reader", paired: false });
  });

  it("chặn Host lạ, Origin lạ và yêu cầu thiếu header", async () => {
    expect((await raw(remotePort, "/", { headers: { Host: "evil.example" } })).status).toBe(403);
    expect((await raw(remotePort, "/api/ping", { headers: { Origin: "http://evil.example" } })).status).toBe(403);
    const noHeader = await raw(remotePort, "/api/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(noHeader.status).toBe(403);
  });

  it("ghép nối: mã sai bị từ chối, mã đúng cho cookie, mã đã dùng không dùng lại được", async () => {
    const { code } = await remoteInfo(r);
    const wrong = await pair(remotePort, code === "000000" ? "111111" : "000000");
    expect(wrong.status).toBe(400);
    expect(json<{ error: string }>(wrong.body).error).toContain("còn 4 lần thử");
    expect(wrong.setCookie).toBe("");

    const ok = await pair(remotePort, `${code!.slice(0, 3)} ${code!.slice(3)}`);
    expect(ok.status).toBe(200);
    expect(ok.setCookie).toMatch(/^pr_device=[\w-]{40,}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/);
    cookie = ok.cookie;

    const again = await pair(remotePort, code!);
    expect(again.status).toBe(400);

    const info = await remoteInfo(r);
    expect(info.devices).toHaveLength(1);
    expect(info.devices[0]!.name).toBe("iPad · Safari");
    expect(info.code).toMatch(/^\d{6}$/);
    expect(info.code).not.toBe(code);

    // Chỉ lưu SHA-256 của cookie.
    const saved = await readFile(join(r.dataDir, "remote.json"), "utf8");
    expect(saved).not.toContain(cookie.split("=")[1]!);
    expect(JSON.parse(saved).devices[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("máy đã ghép nối dùng được giao diện và API, không thấy đường dẫn trên máy tính", async () => {
    const page = await raw(remotePort, "/", { headers: { Cookie: cookie } });
    expect(page.body.toString()).toContain("<title>Paper Reader</title>");
    expect(json<{ paired: boolean }>((await raw(remotePort, "/api/ping", { headers: { Cookie: cookie } })).body).paired).toBe(true);

    const status = json<AppStatus>((await raw(remotePort, "/api/status", { headers: { Cookie: cookie } })).body);
    expect(status).toMatchObject({ remote: true, dataDir: "", filePicker: false, folderPicker: false });
    expect(status.claude.found).toBe(true);
    expect(status.claude.path).toBeUndefined();
    expect(status.settings).toMatchObject({ claudePath: "", codexPath: "", libraryDir: "" });

    const local = (await (await fetch(`${r.base}/api/status`)).json()) as AppStatus;
    expect(local.remote).toBeUndefined();
    expect(local.dataDir).toBe(r.dataDir);
  });

  it("việc chỉ dành cho máy tính bị chặn ở cổng cho iPad; đổi model thì được", async () => {
    const put = (body: unknown) =>
      raw(remotePort, "/api/settings", { method: "PUT", headers: { ...H, Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const evil = await put({ claudePath: "C:\\Windows\\System32\\calc.exe" });
    expect(evil.status).toBe(403);
    expect(json<{ error: string }>(evil.body).error).toBe("Việc này chỉ làm được trên máy tính.");
    expect((await put({ libraryDir: "D:\\Khác" })).status).toBe(403);
    const model = await put({ model: "claude-haiku-5-5", claudePath: "" });
    expect(model.status).toBe(200);
    expect(json<{ model: string; claudePath: string }>(model.body)).toMatchObject({ model: "claude-haiku-5-5", claudePath: "" });
    expect(((await (await fetch(`${r.base}/api/status`)).json()) as AppStatus).settings.model).toBe("claude-haiku-5-5");

    const post = (path: string, body: unknown = {}) =>
      raw(remotePort, path, { method: "POST", headers: { ...H, Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/library/setup", { dir: "C:\\" })).status).toBe(403);
    expect((await post("/api/library/pick-folder")).status).toBe(403);
    expect((await post("/api/library/add", { folder: "" })).status).toBe(403);
    expect((await post("/api/library/reveal", { folder: "" })).status).toBe(403);
    expect((await raw(remotePort, "/api/remote", { headers: { Cookie: cookie } })).status).toBe(403);
    expect((await post("/api/remote/code")).status).toBe(403);
    const writeNoHeader = await raw(remotePort, "/api/settings", { method: "PUT", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
    expect(writeNoHeader.status).toBe(403);
  });

  it("tải PDF lên từ iPad, đọc từng đoạn (Range), dùng lại bản đã tải (ETag)", async () => {
    // Tạo thư viện trên máy tính trước (việc này chỉ làm được trên máy tính).
    expect((await fetch(`${r.base}/api/library/setup`, { method: "POST", headers: H, body: "{}" })).status).toBe(200);
    const bytes = await readFile(FIXTURE_PDF);
    const up = await raw(remotePort, "/api/library/upload", {
      method: "POST",
      headers: { ...H, Cookie: cookie, "X-File-Name": encodeURIComponent("Bài từ iPad.pdf") },
      body: bytes,
    });
    expect(up.status).toBe(200);
    const paper = json<{ id: string; title: string }>(up.body);
    expect(paper.title).toBe("Bài từ iPad");

    const full = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie } });
    expect(full.status).toBe(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.body.equals(bytes)).toBe(true);
    const tag = full.headers.etag!;
    expect(tag).toMatch(/^"[\w-]+"$/);

    const part = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie, Range: "bytes=10-109" } });
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 10-109/${bytes.length}`);
    expect(part.body.equals(bytes.subarray(10, 110))).toBe(true);
    const tail = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie, Range: "bytes=-64" } });
    expect(tail.body.equals(bytes.subarray(bytes.length - 64))).toBe(true);
    const bad = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie, Range: `bytes=${bytes.length}-` } });
    expect(bad.status).toBe(416);
    expect(bad.headers["content-range"]).toBe(`bytes */${bytes.length}`);
    // If-Range không khớp (file đã đổi): gửi lại cả file.
    const stale = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie, Range: "bytes=0-9", "If-Range": '"cu"' } });
    expect(stale.status).toBe(200);

    const cached = await raw(remotePort, `/api/papers/${paper.id}/pdf`, { headers: { Cookie: cookie, "If-None-Match": tag } });
    expect(cached.status).toBe(304);
    expect(cached.body.length).toBe(0);
    // Cổng của máy tính cũng dùng ETag.
    expect((await raw(r.port, `/api/papers/${paper.id}/pdf`, { headers: { "If-None-Match": tag } })).status).toBe(304);
  });

  it("nén gzip trên cổng cho iPad, không nén trên máy tính", async () => {
    // Đủ thư mục để thông tin thư viện dài hơn 1 KB (câu trả lời ngắn hơn thì không nén).
    for (let i = 0; i < 30; i++) {
      await fetch(`${r.base}/api/library/folders`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ parent: "", name: `Thư mục thử nghiệm số ${i}` }) });
    }
    const remote = await raw(remotePort, "/api/library", { headers: { Cookie: cookie, "Accept-Encoding": "gzip, deflate" } });
    expect(remote.headers["content-encoding"]).toBe("gzip");
    expect(json<{ folders: unknown[] }>(gunzipSync(remote.body)).folders.length).toBeGreaterThanOrEqual(30);
    const page = await raw(remotePort, "/", { headers: { Cookie: cookie, "Accept-Encoding": "gzip" } });
    expect(page.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(page.body).toString()).toContain("<title>Paper Reader</title>");
    const noGzip = await raw(remotePort, "/api/library", { headers: { Cookie: cookie } });
    expect(noGzip.headers["content-encoding"]).toBeUndefined();
    const local = await raw(r.port, "/api/library", { headers: { "Accept-Encoding": "gzip" } });
    expect(local.headers["content-encoding"]).toBeUndefined();
    // File giao diện có ETag: mở lại không phải tải lại.
    const tag = page.headers.etag!;
    expect((await raw(remotePort, "/", { headers: { Cookie: cookie, "If-None-Match": tag } })).status).toBe(304);
  });

  it("thu hồi máy: cookie hết hiệu lực ngay, kết nối sự kiện của máy đó bị đóng", async () => {
    const events = await new Promise<{ ended: Promise<void> }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: remotePort, path: "/api/events", headers: { Cookie: cookie } }, (res) => {
        expect(res.statusCode).toBe(200);
        res.resume();
        resolve({ ended: new Promise((done) => res.on("end", () => done())) });
      });
      req.on("error", reject);
      req.end();
    });
    const { devices } = await remoteInfo(r);
    const del = await fetch(`${r.base}/api/remote/devices/${devices[0]!.id}`, { method: "DELETE", headers: H });
    expect(del.status).toBe(200);
    expect(((await del.json()) as RemoteInfo).devices).toEqual([]);
    await events.ended;
    const after = await raw(remotePort, "/api/library", { headers: { Cookie: cookie } });
    expect(after.status).toBe(401);
    expect(after.headers["set-cookie"]?.[0]).toMatch(/^pr_device=; Path=\/; Max-Age=0/);
    expect((await raw(remotePort, "/", { headers: { Cookie: cookie } })).body.toString()).toContain("Ghép nối máy này");
  });

  it("nhập sai 5 lần thì khóa 5 phút và hủy mã; Đổi mã trên máy tính thì mở khóa", async () => {
    // Bắt đầu từ mã mới (bỏ các lần nhập sai ở test trước).
    const { code } = (await (await fetch(`${r.base}/api/remote/code`, { method: "POST", headers: H })).json()) as RemoteInfo;
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < 4; i++) expect((await pair(remotePort, wrong)).status).toBe(400);
    const fifth = await pair(remotePort, wrong);
    expect(fifth.status).toBe(429);
    const locked = await remoteInfo(r);
    expect(locked.lockedUntil).toBeTruthy();
    expect(locked.code).toBeUndefined();
    // Đang khóa thì mã đúng cũng bị từ chối.
    expect((await pair(remotePort, code!)).status).toBe(429);

    const fresh = (await (await fetch(`${r.base}/api/remote/code`, { method: "POST", headers: H })).json()) as RemoteInfo;
    expect(fresh.lockedUntil).toBeUndefined();
    expect(fresh.code).toMatch(/^\d{6}$/);
    expect((await pair(remotePort, fresh.code!)).status).toBe(200);
  });

  it("kiểm tra cổng: ngoài khoảng, trùng cổng máy tính, bị trình duyệt chặn, cổng đang bận", async () => {
    expect((await configure(r, { port: 80 })).status).toBe(400);
    const blocked = await configure(r, { port: 6667 });
    expect(blocked.status).toBe(400);
    expect(blocked.info.error).toContain("chặn cổng 6667");
    expect((await configure(r, { port: r.port })).status).toBe(400);
    expect((await configure(r, { network: "wifi" })).status).toBe(400);

    const busy = createNetServer();
    const busyPort = await freePort();
    await new Promise<void>((resolve) => busy.listen(busyPort, "127.0.0.1", resolve));
    try {
      const { info } = await configure(r, { port: busyPort });
      expect(info.listening).toBe(false);
      expect(info.error).toContain("đang được chương trình khác dùng");
      expect(info.code).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => busy.close(() => resolve()));
    }
    const { info } = await configure(r, { port: remotePort });
    expect(info.listening).toBe(true);
    expect(info.error).toBeUndefined();
  });

  it("tắt thì đóng cổng; khởi động lại app thì nhớ máy đã ghép nối và mở lại cổng", async () => {
    const { info } = await configure(r, { enabled: false });
    expect(info).toMatchObject({ enabled: false, listening: false });
    expect(info.code).toBeUndefined();
    await expect(raw(remotePort, "/")).rejects.toThrow();
    await configure(r, { enabled: true });

    const devicesBefore = (await remoteInfo(r)).devices;
    expect(devicesBefore).toHaveLength(1);
    await r.stop();
    r = await start("main", {}, r.dataDir);
    await r.app.remote.start();
    const after = await remoteInfo(r);
    expect(after).toMatchObject({ enabled: true, listening: true, port: remotePort });
    expect(after.devices.map((d) => d.id)).toEqual(devicesBefore.map((d) => d.id));
  });
});

describe("Chế độ chỉ qua Tailscale", () => {
  it("chưa có Tailscale thì không mở cổng; Tailscale chạy thì tự mở; tắt thì tự đóng", async () => {
    let tailscaleIp: string | undefined;
    const r = await start("tailscale", {
      remote: {
        tailscaleIp: async () => tailscaleIp,
        tailscaleStatus: async () => (tailscaleIp ? { state: "Running", name: "may-tinh.tail1234.ts.net", ips: ["100.101.102.103"] } : null),
        interfaces: () => ({}),
        pollMs: 40,
      },
    });
    try {
      const port = await freePort();
      const off = await configure(r, { enabled: true, port });
      expect(off.info).toMatchObject({ enabled: true, network: "tailscale", listening: false, urls: [] });
      expect(off.info.error).toContain("Chưa thấy Tailscale");
      expect(off.info.code).toBeUndefined();

      tailscaleIp = "127.0.0.1";
      await expect.poll(async () => (await remoteInfo(r)).listening, { timeout: 3000, interval: 50 }).toBe(true);
      const on = await remoteInfo(r);
      expect(on.error).toBeUndefined();
      expect(on.urls).toEqual([
        { url: `http://127.0.0.1:${port}`, kind: "tailscale" },
        { url: `http://may-tinh.tail1234.ts.net:${port}`, kind: "tailscale-name" },
      ]);
      expect((await raw(port, "/")).status).toBe(200);

      tailscaleIp = undefined;
      await expect.poll(async () => (await remoteInfo(r)).listening, { timeout: 3000, interval: 50 }).toBe(false);
      await expect(raw(port, "/")).rejects.toThrow();
    } finally {
      await r.stop();
    }
  });

  it("mã hết hạn sau 10 phút", async () => {
    let now = Date.parse("2026-12-24T08:00:00Z");
    const r = await start("expiry", { remote: { host: "127.0.0.1", now: () => now } });
    try {
      const port = await freePort();
      const { info } = await configure(r, { enabled: true, port });
      now += 11 * 60_000;
      expect((await pair(port, info.code!)).status).toBe(400);
      const next = await remoteInfo(r);
      expect(next.code).not.toBe(info.code);
      expect((await pair(port, next.code!)).status).toBe(200);
    } finally {
      await r.stop();
    }
  });
});

/*
 * Dùng trên iPad: một cổng HTTP thứ hai để máy khác (iPad) mở giao diện qua mạng, trong khi AI vẫn chạy
 * trên máy tính.
 *  - Mặc định chỉ nghe ở địa chỉ Tailscale (100.64.0.0/10) của máy: máy khác trong mạng LAN của trường
 *    không chạm tới được cổng này. Chế độ "lan" nghe ở mọi card mạng (0.0.0.0).
 *  - Mỗi máy phải ghép nối một lần bằng mã 6 số hiện trong Cài đặt trên máy tính; sau đó trình duyệt của máy
 *    đó giữ một cookie riêng. Máy chủ chỉ lưu SHA-256 của cookie, và thu hồi được từng máy.
 *  - Cổng 127.0.0.1 của chính máy tính giữ nguyên, không cần ghép nối.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setUiLanguage, t } from "../shared/i18n.ts";
import type { RemoteAddress, RemoteDevice, RemoteInfo, RemoteNetwork, Settings, TailscaleInfo } from "../shared/types.ts";
import { RequestError } from "./chat.ts";
import { pairPage } from "./pairPage.ts";
import { readJson, writeJson } from "./storage.ts";

export const DEFAULT_REMOTE_PORT = 5180;
/**
 * Cổng từ 1024 trở lên mà Safari, Chrome, Firefox không cho mở (danh sách "bad port" của chuẩn Fetch):
 * chọn những cổng này thì iPad báo lỗi ngay, không kết nối được.
 */
const BROWSER_BLOCKED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** Cổng dùng được cho iPad: 1024–65535, không bị trình duyệt chặn. */
export function usableRemotePort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !BROWSER_BLOCKED_PORTS.has(port);
}
const CODE_TTL_MS = 10 * 60_000;
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;
const MAX_DEVICES = 20;
const COOKIE = "pr_device";
const COOKIE_MAX_AGE = 400 * 24 * 3600;
/** Ghi "lần dùng gần nhất" xuống đĩa tối đa một lần mỗi phút cho mỗi máy. */
const SEEN_WRITE_MS = 60_000;
const TAILSCALE_CACHE_MS = 30_000;

/** File tĩnh không cần ghép nối: Safari tải biểu tượng và manifest khi "Thêm vào MH chính" từ trang ghép nối. */
const PUBLIC_FILES = new Set(["/manifest.webmanifest", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"]);

/** Ai đang gửi yêu cầu: chính máy tính (cổng 127.0.0.1) hay máy đã ghép nối (cổng cho iPad). */
export interface RequestContext {
  remote: boolean;
  deviceId?: string;
}

export const LOCAL_CONTEXT: RequestContext = { remote: false };

export type ContextHandler = (req: IncomingMessage, res: ServerResponse, ctx: RequestContext) => Promise<void>;

export interface TailscaleStatus {
  /** BackendState của Tailscale: "Running", "Stopped", "NeedsLogin"... */
  state?: string;
  /** Tên máy trong Tailscale (MagicDNS), không có dấu chấm cuối. */
  name?: string;
  ips: string[];
}

export interface RemoteOptions {
  dataDir: string;
  /** Cổng của chính máy tính (cổng cho iPad phải khác cổng này). */
  mainPort: number;
  handler: ContextHandler;
  /** Trạng thái đổi (ghép nối, thu hồi, bật/tắt, địa chỉ đổi). */
  onChange?: () => void;
  /** Một máy bị thu hồi: đóng các kết nối sự kiện đang mở của máy đó. */
  onRevoke?: (deviceId: string) => void;
  /** Nghe ở một địa chỉ cố định thay cho Tailscale/LAN (chạy thử tự động: 127.0.0.1). Mặc định: PAPER_READER_REMOTE_HOST. */
  host?: string;
  /** Địa chỉ Tailscale của máy (kiểm thử thay bằng hàm giả). Mặc định: đọc từ card mạng. */
  tailscaleIp?: () => Promise<string | undefined>;
  /** Đọc trạng thái Tailscale (kiểm thử thay bằng hàm giả). Mặc định: `tailscale status --json`. */
  tailscaleStatus?: () => Promise<TailscaleStatus | null>;
  /** Danh sách card mạng (kiểm thử thay bằng hàm giả). */
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** Chu kỳ kiểm tra lại địa chỉ Tailscale (ms). */
  pollMs?: number;
  /** Đồng hồ (kiểm thử mã hết hạn, khóa tạm). */
  now?: () => number;
  /** Cài đặt giao diện (ngôn ngữ của thông báo, theme của trang ghép nối). Mặc định: tiếng Việt, theme Sáng. */
  settings?: () => Promise<Pick<Settings, "uiLanguage" | "theme" | "accent">>;
}

const DEFAULT_APPEARANCE: Pick<Settings, "uiLanguage" | "theme" | "accent"> = { uiLanguage: "vi", theme: "light", accent: "yellow" };

interface StoredDevice extends RemoteDevice {
  tokenHash: string;
}

interface RemoteFile {
  enabled: boolean;
  port: number;
  network: RemoteNetwork;
  devices: StoredDevice[];
}

// ---------- Địa chỉ mạng ----------

/** 100.64.0.0/10: dải địa chỉ Tailscale cấp cho các máy. */
export function isTailscaleIp(ip: string): boolean {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  return Boolean(m) && Number(m![1]) >= 64 && Number(m![1]) <= 127;
}

/** Địa chỉ mạng riêng (LAN): 10.x, 172.16–31.x, 192.168.x. */
export function isPrivateLanIp(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function ipv4Addresses(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.internal || (a.family !== "IPv4" && (a.family as unknown) !== 4)) continue;
      out.push({ name, address: a.address });
    }
  }
  return out;
}

/**
 * Địa chỉ Tailscale của máy: card mạng tên "Tailscale" (Windows), hoặc một địa chỉ 100.64/10 mà chính
 * Tailscale báo là của máy (macOS, Linux đặt tên card khác). Không đoán bừa: mạng 4G/hotspot cũng có thể
 * cấp địa chỉ trong dải này.
 */
export function pickTailscaleIp(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>, statusIps: readonly string[] = []): string | undefined {
  const candidates = ipv4Addresses(ifaces).filter((a) => isTailscaleIp(a.address));
  return candidates.find((a) => /tailscale/i.test(a.name))?.address ?? candidates.find((a) => statusIps.includes(a.address))?.address;
}

export function hasTailscaleAdapter(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): boolean {
  return Object.keys(ifaces).some((name) => /tailscale/i.test(name));
}

/** Địa chỉ LAN để hiện cho người dùng (chế độ "lan"). */
export function lanIps(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  return [...new Set(ipv4Addresses(ifaces).filter((a) => isPrivateLanIp(a.address)).map((a) => a.address))];
}

/**
 * Host được phép trên cổng cho iPad: địa chỉ IP, tên một chữ (tên máy trong Tailscale) hoặc tên *.ts.net.
 * Trang web lạ không dùng được kỹ thuật DNS rebinding với các tên này.
 */
export function isAllowedRemoteHost(hostHeader: string): boolean {
  const host = hostHeader.toLowerCase();
  if (host.startsWith("[")) return /^\[[0-9a-f:.]+\](:\d{1,5})?$/.test(host);
  const name = host.replace(/:\d{1,5}$/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  if (/^[a-z0-9-]{1,63}$/.test(name)) return true;
  return /^([a-z0-9-]{1,63}\.)+ts\.net$/.test(name);
}

function tailscaleCommand(): string {
  if (process.platform === "win32") {
    for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
      if (!base) continue;
      const path = join(base, "Tailscale", "tailscale.exe");
      if (existsSync(path)) return path;
    }
  } else if (process.platform === "darwin") {
    const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    if (existsSync(app)) return app;
  }
  return "tailscale";
}

export function tailscaleInstalled(): boolean {
  return tailscaleCommand() !== "tailscale";
}

/**
 * Đọc trạng thái Tailscale (chỉ đọc): `tailscale status --json`. Chỉ giữ trạng thái, tên máy và địa chỉ của
 * chính máy này; phần còn lại (danh sách máy khác, tài khoản) không được lưu hay ghi ra đâu cả.
 */
export function readTailscaleStatus(timeoutMs = 4000): Promise<TailscaleStatus | null> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (value: TailscaleStatus | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(tailscaleCommand(), ["status", "--json"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, timeoutMs);
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      out += chunk;
      if (out.length > 4_000_000) child.kill();
    });
    child.on("error", () => finish(null));
    child.on("close", () => {
      try {
        const data = JSON.parse(out) as { BackendState?: unknown; Self?: { DNSName?: unknown; TailscaleIPs?: unknown } };
        const self = data.Self ?? {};
        finish({
          state: typeof data.BackendState === "string" ? data.BackendState : undefined,
          name: typeof self.DNSName === "string" && self.DNSName ? self.DNSName.replace(/\.$/, "") : undefined,
          ips: Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((ip): ip is string => typeof ip === "string") : [],
        });
      } catch {
        finish(null);
      }
    });
  });
}

// ---------- Ghép nối ----------

/** Tên máy đoán từ trình duyệt. iPad mặc định báo mình là "Macintosh", nên trang ghép nối gửi kèm có màn hình cảm ứng hay không. */
export function describeDevice(userAgent = "", hint: { touch?: unknown; standalone?: unknown } = {}): string {
  const ua = userAgent;
  const platform =
    /iPad/.test(ua) || (/Macintosh/.test(ua) && hint.touch === true)
      ? "iPad"
      : /iPhone/.test(ua)
        ? "iPhone"
        : /Android/.test(ua)
          ? "Android"
          : /Windows/.test(ua)
            ? "Windows"
            : /Macintosh/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : t("Máy khác");
  const browser = /EdgiOS|Edg\//.test(ua)
    ? "Edge"
    : /CriOS|Chrome\//.test(ua)
      ? "Chrome"
      : /FxiOS|Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "";
  const parts = [platform, browser].filter(Boolean);
  if (hint.standalone === true) parts.push(t("app màn hình chính"));
  return parts.join(" · ");
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

/**
 * SameSite=Lax (không phải Strict): mở địa chỉ từ mã QR hay từ app khác vẫn kèm cookie. Trang lạ không gửi
 * được yêu cầu thay đổi dữ liệu, vì máy chủ còn kiểm tra Origin và header X-Paper-Reader.
 */
function deviceCookie(token: string): string {
  return `${COOKIE}=${token}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax`;
}
const CLEAR_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;

function sanitizeFile(raw: Partial<RemoteFile> | null | undefined): RemoteFile {
  const port = Number(raw?.port);
  const devices = Array.isArray(raw?.devices)
    ? raw.devices.filter(
        (d): d is StoredDevice =>
          typeof d?.id === "string" && typeof d.tokenHash === "string" && /^[0-9a-f]{64}$/.test(d.tokenHash) && typeof d.name === "string",
      )
    : [];
  return {
    enabled: raw?.enabled === true,
    port: usableRemotePort(port) ? port : DEFAULT_REMOTE_PORT,
    network: raw?.network === "lan" ? "lan" : "tailscale",
    devices: devices.map((d) => ({
      id: d.id,
      name: d.name.slice(0, 80),
      tokenHash: d.tokenHash,
      createdAt: typeof d.createdAt === "string" ? d.createdAt : new Date(0).toISOString(),
      lastSeen: typeof d.lastSeen === "string" ? d.lastSeen : new Date(0).toISOString(),
    })),
  };
}

function sendText(res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers }).end(text);
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }).end(JSON.stringify(body));
}

async function readSmallBody(req: IncomingMessage, limit = 4096): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RequestError(t("Dữ liệu gửi lên quá lớn."), 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// ---------- Cổng cho iPad ----------

export class RemoteAccess {
  readonly #options: RemoteOptions;
  readonly #path: string;
  readonly #fixedHost: string | undefined;
  #state: RemoteFile = sanitizeFile(null);
  readonly ready: Promise<void>;
  #server: Server | null = null;
  #listening: { host: string; port: number } | null = null;
  /** Lý do chưa mở được cổng; dịch lúc đọc (ngôn ngữ giao diện có thể đổi sau đó). */
  #error: (() => string) | undefined;
  #applying: Promise<void> = Promise.resolve();
  #poll: ReturnType<typeof setInterval> | null = null;
  #code: { value: string; expiresAt: number } | null = null;
  #failures = 0;
  #lockedUntil = 0;
  readonly #seenWritten = new Map<string, number>();
  #tailscale: { at: number; value: Promise<TailscaleStatus | null> } | null = null;
  #closed = false;

  constructor(options: RemoteOptions) {
    this.#options = options;
    this.#path = join(options.dataDir, "remote.json");
    this.#fixedHost = options.host ?? (process.env.PAPER_READER_REMOTE_HOST || undefined);
    this.ready = readJson<Partial<RemoteFile>>(this.#path, {})
      .then((raw) => {
        this.#state = sanitizeFile(raw);
      })
      .catch(() => {});
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #interfaces(): NodeJS.Dict<NetworkInterfaceInfo[]> {
    try {
      return this.#options.interfaces?.() ?? networkInterfaces();
    } catch {
      return {};
    }
  }

  /** Trạng thái Tailscale, nhớ 30 giây (chạy lệnh `tailscale` tốn vài chục mili giây). */
  #tailscaleStatus(): Promise<TailscaleStatus | null> {
    const cached = this.#tailscale;
    if (cached && this.#now() - cached.at < TAILSCALE_CACHE_MS) return cached.value;
    const read = this.#options.tailscaleStatus ?? (() => (tailscaleInstalled() || hasTailscaleAdapter(this.#interfaces()) ? readTailscaleStatus() : Promise.resolve(null)));
    const value = read().catch(() => null);
    this.#tailscale = { at: this.#now(), value };
    return value;
  }

  async #tailscaleIp(): Promise<string | undefined> {
    if (this.#options.tailscaleIp) return this.#options.tailscaleIp();
    const ifaces = this.#interfaces();
    const named = pickTailscaleIp(ifaces);
    if (named) return named;
    // Card mạng không mang tên Tailscale: chỉ nhận địa chỉ mà chính Tailscale báo là của máy này.
    if (!ipv4Addresses(ifaces).some((a) => isTailscaleIp(a.address))) return undefined;
    return pickTailscaleIp(ifaces, (await this.#tailscaleStatus())?.ips ?? []);
  }

  /** Địa chỉ sẽ nghe, hoặc lý do chưa nghe được. */
  async #bindTarget(): Promise<{ host: string | null; error?: () => string }> {
    if (this.#fixedHost) return { host: this.#fixedHost };
    if (this.#state.network === "lan") return { host: "0.0.0.0" };
    const ip = await this.#tailscaleIp();
    if (ip) return { host: ip };
    return { host: null, error: () => t("Chưa thấy Tailscale trên máy tính này. Cài Tailscale, đăng nhập, rồi đợi vài giây: app tự mở cổng khi Tailscale chạy.") };
  }

  /** Khởi động: mở lại cổng nếu lần trước đang bật. */
  async start(): Promise<void> {
    await this.ready;
    await this.#apply();
  }

  /** Mở, đóng hoặc mở lại cổng cho khớp với cài đặt (các lần gọi chạy lần lượt). */
  #apply(): Promise<void> {
    const run = this.#applying.then(() => this.#applyNow());
    this.#applying = run.catch(() => {});
    return run;
  }

  async #applyNow(): Promise<void> {
    if (this.#closed) return;
    const { enabled, port } = this.#state;
    const target = enabled ? await this.#bindTarget() : { host: null };
    if (target.host && this.#server && this.#listening?.host === target.host && this.#listening.port === port) {
      this.#error = undefined;
      this.#updatePoll();
      return;
    }
    await this.#stopServer();
    this.#error = target.error;
    if (target.host && !this.#closed) {
      try {
        await this.#startServer(target.host, port);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const message = (error as Error).message;
        this.#error =
          code === "EADDRINUSE"
            ? () => t("Cổng {port} đang được chương trình khác dùng (có thể là một cửa sổ Paper Reader khác). Đổi sang cổng khác, hoặc tắt chương trình kia.", { port })
            : code === "EADDRNOTAVAIL"
              ? () => t("Địa chỉ Tailscale vừa đổi. App sẽ thử lại sau vài giây.")
              : () => t("Không mở được cổng {port}: {message}", { port, message });
      }
    }
    this.#updatePoll();
  }

  #startServer(host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.#handle(req, res));
      const onError = (error: Error) => {
        server.close();
        reject(error);
      };
      server.once("error", onError);
      server.listen({ host, port, exclusive: true }, () => {
        server.off("error", onError);
        server.on("error", (error) => console.error(t("Cổng cho iPad:"), error.message));
        this.#server = server;
        this.#listening = { host, port };
        resolve();
      });
    });
  }

  async #stopServer(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#listening = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  /** Chế độ Tailscale: kiểm tra lại định kỳ, vì Tailscale có thể bật sau app hoặc đổi địa chỉ. */
  #updatePoll(): void {
    const need = !this.#closed && this.#state.enabled && !this.#fixedHost && this.#state.network === "tailscale";
    if (need && !this.#poll) {
      this.#poll = setInterval(() => void this.#recheck(), this.#options.pollMs ?? 30_000);
      this.#poll.unref?.();
    } else if (!need && this.#poll) {
      clearInterval(this.#poll);
      this.#poll = null;
    }
  }

  async #recheck(): Promise<void> {
    if (!this.#state.enabled) return;
    const target = await this.#bindTarget();
    if ((target.host ?? null) === (this.#listening?.host ?? null)) return;
    // Tailscale vừa bật, tắt hoặc đổi địa chỉ: đọc lại trạng thái (tên máy...) ở lần hỏi sau.
    this.#tailscale = null;
    await this.#apply();
    this.#options.onChange?.();
  }

  async #save(): Promise<void> {
    await writeJson(this.#path, this.#state);
  }

  /** Bật/tắt, đổi cổng, đổi kiểu kết nối. */
  async configure(patch: { enabled?: unknown; port?: unknown; network?: unknown }): Promise<RemoteInfo> {
    await this.ready;
    const next: RemoteFile = { ...this.#state };
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new RequestError(t("Giá trị bật/tắt không hợp lệ."));
      next.enabled = patch.enabled;
    }
    if (patch.port !== undefined) {
      const port = Number(patch.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === this.#options.mainPort) {
        throw new RequestError(t("Cổng phải là số từ 1024 đến 65535 và khác cổng {mainPort} của máy tính.", { mainPort: this.#options.mainPort }));
      }
      if (!usableRemotePort(port)) {
        throw new RequestError(t("Safari và các trình duyệt khác chặn cổng {port}, iPad sẽ không mở được. Chọn cổng khác, ví dụ {DEFAULT_REMOTE_PORT}.", { port, DEFAULT_REMOTE_PORT }));
      }
      next.port = port;
    }
    if (patch.network !== undefined) {
      if (patch.network !== "tailscale" && patch.network !== "lan") throw new RequestError(t("Kiểu kết nối không hợp lệ."));
      next.network = patch.network;
    }
    this.#state = next;
    this.#tailscale = null;
    if (!next.enabled) {
      this.#code = null;
      this.#failures = 0;
      this.#lockedUntil = 0;
    }
    await this.#save();
    await this.#apply();
    this.#options.onChange?.();
    return this.info();
  }

  /** Bỏ mã cũ (và mở khóa nếu đang tạm khóa): trang Cài đặt sẽ hiện mã mới. */
  newCode(): void {
    this.#code = null;
    this.#failures = 0;
    this.#lockedUntil = 0;
    this.#options.onChange?.();
  }

  #currentCode(): { value: string; expiresAt: number } {
    const now = this.#now();
    if (!this.#code || this.#code.expiresAt <= now) {
      this.#code = { value: String(randomInt(0, 1_000_000)).padStart(6, "0"), expiresAt: now + CODE_TTL_MS };
    }
    return this.#code;
  }

  /** Thu hồi một máy: cookie của máy đó hết hiệu lực ngay, các kết nối đang mở bị đóng. */
  async revoke(deviceId: string): Promise<boolean> {
    await this.ready;
    const before = this.#state.devices.length;
    this.#state = { ...this.#state, devices: this.#state.devices.filter((d) => d.id !== deviceId) };
    if (this.#state.devices.length === before) return false;
    await this.#save();
    this.#seenWritten.delete(deviceId);
    this.#options.onRevoke?.(deviceId);
    this.#options.onChange?.();
    return true;
  }

  async info(): Promise<RemoteInfo> {
    await this.ready;
    const ifaces = this.#interfaces();
    const status = await this.#tailscaleStatus();
    const tailscaleIp = (await this.#tailscaleIp()) ?? status?.ips.find(isTailscaleIp);
    const tailscale: TailscaleInfo = {
      installed: Boolean(status) || tailscaleInstalled() || hasTailscaleAdapter(ifaces),
      ...(status?.state ? { state: status.state } : {}),
      ...(tailscaleIp ? { ip: tailscaleIp } : {}),
      ...(status?.name ? { name: status.name } : {}),
    };
    const { enabled, port, network } = this.#state;
    const urls: RemoteAddress[] = [];
    if (this.#fixedHost) {
      urls.push({ url: `http://${this.#fixedHost === "0.0.0.0" ? "127.0.0.1" : this.#fixedHost}:${port}`, kind: "test" });
    } else {
      if (tailscaleIp) urls.push({ url: `http://${tailscaleIp}:${port}`, kind: "tailscale" });
      if (tailscaleIp && status?.name) urls.push({ url: `http://${status.name}:${port}`, kind: "tailscale-name" });
      if (network === "lan") for (const ip of lanIps(ifaces)) urls.push({ url: `http://${ip}:${port}`, kind: "lan" });
    }
    const now = this.#now();
    const locked = now < this.#lockedUntil;
    const code = enabled && this.#listening && !locked ? this.#currentCode() : null;
    return {
      enabled,
      network,
      port,
      listening: Boolean(this.#listening),
      ...(this.#error ? { error: this.#error() } : {}),
      tailscale,
      urls,
      ...(code ? { code: code.value, codeExpiresAt: new Date(code.expiresAt).toISOString() } : {}),
      ...(locked ? { lockedUntil: new Date(this.#lockedUntil).toISOString() } : {}),
      devices: this.#state.devices
        .map(({ id, name, createdAt, lastSeen }) => ({ id, name, createdAt, lastSeen }))
        .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)),
    };
  }

  /** Đối chiếu mã 6 số; đúng thì tạo một máy mới và trả về cookie của máy đó. */
  pair(code: string, name: string): { token: string } | { status: number; error: string } {
    if (!this.#state.enabled || !this.#listening) return { status: 403, error: t("Máy tính đã tắt chế độ Dùng trên iPad.") };
    const now = this.#now();
    if (now < this.#lockedUntil) {
      const minutes = Math.ceil((this.#lockedUntil - now) / 60_000);
      return { status: 429, error: t("Nhập sai quá nhiều lần. Thử lại sau {n} phút, hoặc bấm \"Đổi mã\" trong Cài đặt trên máy tính.", { n: minutes }) };
    }
    const current = this.#code;
    const digits = code.replace(/\D/g, "");
    const ok = Boolean(current) && current!.expiresAt > now && digits.length === 6 && timingSafeEqual(Buffer.from(digits), Buffer.from(current!.value));
    if (!ok) {
      this.#failures++;
      if (this.#failures >= MAX_FAILURES) {
        this.#failures = 0;
        this.#lockedUntil = now + LOCK_MS;
        this.#code = null;
        this.#options.onChange?.();
        return { status: 429, error: t("Nhập sai quá nhiều lần: ghép nối tạm khóa 5 phút và mã cũ đã bị hủy.") };
      }
      return {
        status: 400,
        error: t("Mã không đúng hoặc đã hết hạn. Xem mã trong Cài đặt → Dùng trên iPad trên máy tính (còn {n} lần thử).", { n: MAX_FAILURES - this.#failures }),
      };
    }
    if (this.#state.devices.length >= MAX_DEVICES) {
      return { status: 409, error: t("Đã ghép nối quá nhiều máy. Thu hồi bớt trong Cài đặt trên máy tính.") };
    }
    this.#code = null;
    this.#failures = 0;
    const token = randomBytes(32).toString("base64url");
    const at = new Date(now).toISOString();
    this.#state = {
      ...this.#state,
      devices: [...this.#state.devices, { id: randomBytes(9).toString("base64url"), name: name.slice(0, 80) || t("Máy khác"), tokenHash: sha256(token), createdAt: at, lastSeen: at }],
    };
    void this.#save().catch(() => {});
    this.#options.onChange?.();
    return { token };
  }

  #deviceFor(req: IncomingMessage): StoredDevice | undefined {
    const token = readCookie(req.headers.cookie, COOKIE);
    if (!token || token.length > 200) return undefined;
    const hash = sha256(token);
    return this.#state.devices.find((d) => d.tokenHash === hash);
  }

  #touch(device: StoredDevice): void {
    const now = this.#now();
    device.lastSeen = new Date(now).toISOString();
    if (now - (this.#seenWritten.get(device.id) ?? 0) < SEEN_WRITE_MS) return;
    this.#seenWritten.set(device.id, now);
    void this.#save().catch(() => {});
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Không cho trang khác nhúng giao diện vào khung (clickjacking).
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      const appearance = (await this.#options.settings?.()) ?? DEFAULT_APPEARANCE;
      setUiLanguage(appearance.uiLanguage);
      const host = String(req.headers.host ?? "");
      if (!isAllowedRemoteHost(host)) return sendText(res, 403, t("Host không hợp lệ."));
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return sendText(res, 403, t("Origin không hợp lệ."));
      const url = new URL(req.url ?? "/", `http://${host}`);
      const path = url.pathname;
      const method = req.method ?? "GET";

      if (path === "/api/ping") return sendJson(res, 200, { app: "paper-reader", ok: true, paired: Boolean(this.#deviceFor(req)) });
      if (path === "/api/pair") {
        if (method !== "POST") return sendJson(res, 405, { error: t("Dùng POST.") });
        if (req.headers["x-paper-reader"] !== "1") return sendText(res, 403, t("Thiếu header X-Paper-Reader."));
        let body: { code?: unknown; touch?: unknown; standalone?: unknown };
        try {
          body = JSON.parse((await readSmallBody(req)) || "{}");
        } catch {
          return sendJson(res, 400, { error: t("Dữ liệu không hợp lệ.") });
        }
        const result = this.pair(String(body?.code ?? ""), describeDevice(String(req.headers["user-agent"] ?? ""), body ?? {}));
        if ("error" in result) return sendJson(res, result.status, { error: result.error });
        return sendJson(res, 200, { ok: true }, { "Set-Cookie": deviceCookie(result.token) });
      }
      if (PUBLIC_FILES.has(path) && (method === "GET" || method === "HEAD")) {
        await this.#options.handler(req, res, { remote: true });
        return;
      }

      const device = this.#deviceFor(req);
      if (!device) {
        const clear: Record<string, string> = readCookie(req.headers.cookie, COOKIE) !== undefined ? { "Set-Cookie": CLEAR_COOKIE } : {};
        if (path.startsWith("/api/")) return sendJson(res, 401, { error: t("Máy này chưa được ghép nối, hoặc đã bị thu hồi."), paired: false }, clear);
        if (method !== "GET" && method !== "HEAD") return sendText(res, 405, "", clear);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...clear });
        res.end(method === "HEAD" ? undefined : pairPage(appearance));
        return;
      }
      this.#touch(device);
      await this.#options.handler(req, res, { remote: true, deviceId: device.id });
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) res.end();
      else sendJson(res, status, { error: (error as Error).message || t("Lỗi không xác định.") });
    }
  }

  /** Đóng cổng (khi tắt phần mềm, trong test). */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    await this.#applying;
    await this.#stopServer();
  }
}

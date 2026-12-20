/*
 * Các hàm thuần của bản desktop (không phụ thuộc Electron), để kiểm thử được bằng vitest.
 */

export const PROTOCOL = "paper-reader";
/** Mã bài của thư viện (giống isValidPaperId của máy chủ). */
const PAPER_ID_RE = /^f-[a-z0-9]{6,32}$/;
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** paper-reader://open/<id>[?page=N] → "#/paper/<id>[?page=N]" (đường dẫn trong giao diện); link khác → null. */
export function routeFromProtocolUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== `${PROTOCOL}:` || url.hostname.toLowerCase() !== "open") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 1) return null;
  let id: string;
  try {
    id = decodeURIComponent(parts[0]!);
  } catch {
    return null;
  }
  if (!PAPER_ID_RE.test(id)) return null;
  const pageText = url.searchParams.get("page");
  const page = pageText && /^\d{1,5}$/.test(pageText) ? Number(pageText) : 0;
  return `#/paper/${id}${page > 0 ? `?page=${page}` : ""}`;
}

/** Tìm link paper-reader:// trong tham số dòng lệnh (Windows mở app kèm link khi bấm link đó ở chương trình khác). */
export function routeFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (!arg.toLowerCase().startsWith(`${PROTOCOL}:`)) continue;
    const route = routeFromProtocolUrl(arg);
    if (route) return route;
  }
  return null;
}

/** Link được phép mở bằng ứng dụng bên ngoài (trình duyệt, ứng dụng thư); link khác (file:, javascript:...) → null. */
export function externalTarget(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  return EXTERNAL_PROTOCOLS.has(url.protocol) ? url.href : null;
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

const MIN_WIDTH = 820;
const MIN_HEIGHT = 560;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function intersection(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}

/**
 * Kích thước, vị trí cửa sổ lần trước (đọc từ file), đã kiểm tra lại theo các màn hình hiện có:
 * không nhỏ hơn mức tối thiểu, không lớn hơn màn hình, và bỏ vị trí cũ nếu thanh tiêu đề
 * không còn nằm trong màn hình nào (ví dụ màn hình phụ đã rút ra).
 */
export function sanitizeWindowState(raw: unknown, primary: Rect, displays: readonly Rect[]): WindowState {
  const saved = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
  const all = displays.length ? displays : [primary];
  const maxWidth = Math.max(primary.width, ...all.map((d) => d.width));
  const maxHeight = Math.max(primary.height, ...all.map((d) => d.height));
  const width = clamp(num(saved.width) ?? Math.min(1360, primary.width), Math.min(MIN_WIDTH, maxWidth), maxWidth);
  const height = clamp(num(saved.height) ?? Math.min(900, primary.height), Math.min(MIN_HEIGHT, maxHeight), maxHeight);
  const maximized = saved.maximized === true;
  const x = num(saved.x);
  const y = num(saved.y);
  if (x === undefined || y === undefined) return { width, height, maximized };
  const titleBar = { x, y, width, height: 40 };
  const visible = all.some((d) => {
    const overlap = intersection(titleBar, d);
    return overlap.width >= Math.min(120, width) && overlap.height >= 20;
  });
  return visible ? { x, y, width, height, maximized } : { width, height, maximized };
}

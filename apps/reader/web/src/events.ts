/*
 * Nhận sự kiện máy chủ đẩy về (/api/events, Server-Sent Events): thư viện đổi (kể cả khi bạn lưu PDF
 * hay đổi tên thư mục trong File Explorer), đồ thị của một bài đổi, cài đặt đổi.
 * EventSource tự kết nối lại khi máy chủ khởi động lại; lúc đó tải lại mọi thứ cho chắc.
 * Dùng trên iPad: mất kết nối quá vài giây (máy tính tắt, ngủ, mất mạng) thì báo để giao diện hiện
 * dải "Mất kết nối"; máy bị thu hồi thì về trang ghép nối.
 */
import type { ServerEvent } from "../../shared/types.ts";
import { createStore } from "./store.ts";

type Listener = (event: ServerEvent) => void;

const listeners = new Set<Listener>();
let source: EventSource | null = null;
let started = false;

/** Mất luồng sự kiện chừng này mới báo (máy chủ khởi động lại hay iPad vừa mở lại app thì không báo). */
const LOST_AFTER_MS = 4000;
/** Trình duyệt bỏ hẳn kết nối (máy chủ trả lỗi): tự mở lại sau chừng này. */
const RETRY_MS = 3000;

/** "lost": đã mất kết nối tới máy chủ quá vài giây. */
export const connection = createStore<"ok" | "lost">("ok");

export function onServerEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(event: ServerEvent): void {
  for (const l of [...listeners]) {
    try {
      l(event);
    } catch (error) {
      console.error(error);
    }
  }
}

/** Máy chủ nói máy này chưa (hay không còn) được ghép nối: tải lại trang để hiện trang ghép nối. */
async function checkPaired(): Promise<void> {
  try {
    const res = await fetch("/api/ping", { cache: "no-store" });
    const data = (await res.json()) as { paired?: boolean };
    if (data.paired === false) location.reload();
  } catch {
    // Vẫn mất mạng: thử lại ở lần sau.
  }
}

/** Mở kết nối (một lần). `onReconnect`: gọi khi kết nối lại sau khi bị mất. */
export function connectEvents(onReconnect: () => void): void {
  if (started || typeof EventSource === "undefined") return;
  started = true;
  let lost = false;
  let lostTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const es = new EventSource("/api/events");
    source = es;
    for (const type of ["library", "graph", "settings", "remote"] as const) {
      es.addEventListener(type, (e) => {
        try {
          emit(JSON.parse((e as MessageEvent<string>).data) as ServerEvent);
        } catch {
          // Bỏ qua sự kiện hỏng.
        }
      });
    }
    es.addEventListener("open", () => {
      if (lostTimer) {
        clearTimeout(lostTimer);
        lostTimer = null;
      }
      connection.set("ok");
      if (lost) onReconnect();
      lost = false;
    });
    es.addEventListener("error", () => {
      if (es !== source) return;
      lost = true;
      lostTimer ??= setTimeout(() => {
        lostTimer = null;
        connection.set("lost");
      }, LOST_AFTER_MS);
      // Trình duyệt không tự thử lại nữa (máy chủ trả lỗi, ví dụ máy đã bị thu hồi): xem còn được
      // ghép nối không, rồi tự mở lại sau một lúc.
      if (es.readyState === EventSource.CLOSED) {
        source = null;
        void checkPaired();
        retryTimer ??= setTimeout(open, RETRY_MS);
      }
    });
  };

  // iPad mở lại app (hay có mạng lại): nối lại ngay, không đợi lượt thử kế tiếp.
  const wake = () => {
    if (document.visibilityState !== "visible") return;
    if (!source || source.readyState === EventSource.CLOSED) open();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  open();
}

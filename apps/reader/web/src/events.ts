/*
 * Nhận sự kiện máy chủ đẩy về (/api/events, Server-Sent Events): thư viện đổi (kể cả khi bạn lưu PDF
 * hay đổi tên thư mục trong File Explorer), đồ thị của một bài đổi, cài đặt đổi.
 * EventSource tự kết nối lại khi máy chủ khởi động lại; lúc đó tải lại mọi thứ cho chắc.
 */
import type { ServerEvent } from "../../shared/types.ts";

type Listener = (event: ServerEvent) => void;

const listeners = new Set<Listener>();
let source: EventSource | null = null;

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

/** Mở kết nối (một lần). `onReconnect`: gọi khi kết nối lại sau khi bị mất. */
export function connectEvents(onReconnect: () => void): void {
  if (source || typeof EventSource === "undefined") return;
  let lost = false;
  source = new EventSource("/api/events");
  for (const type of ["library", "graph", "settings"] as const) {
    source.addEventListener(type, (e) => {
      try {
        emit(JSON.parse((e as MessageEvent<string>).data) as ServerEvent);
      } catch {
        // Bỏ qua sự kiện hỏng.
      }
    });
  }
  source.addEventListener("open", () => {
    if (lost) onReconnect();
    lost = false;
  });
  source.addEventListener("error", () => {
    lost = true;
  });
}

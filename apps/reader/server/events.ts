/*
 * Đẩy sự kiện về giao diện qua Server-Sent Events (/api/events): thư viện đổi (thêm/chuyển/xóa bài,
 * thư mục đổi trong File Explorer), đồ thị của một bài đổi, cài đặt đổi.
 */
import type { ServerResponse } from "node:http";
import type { ServerEvent } from "../shared/types.ts";

export class EventHub {
  /** Mỗi kết nối kèm mã máy đã ghép nối (iPad); kết nối của chính máy tính không có mã. */
  readonly #clients = new Map<ServerResponse, string | undefined>();
  #heartbeat: ReturnType<typeof setInterval> | null = null;

  /** Nhận một kết nối EventSource mới. `deviceId`: máy đã ghép nối gửi kết nối này (để thu hồi được). */
  add(res: ServerResponse, deviceId?: string): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    // Báo giao diện thử kết nối lại sau 2 giây nếu mất kết nối.
    res.write("retry: 2000\n\n");
    this.#clients.set(res, deviceId);
    res.on("close", () => {
      this.#clients.delete(res);
      if (!this.#clients.size && this.#heartbeat) {
        clearInterval(this.#heartbeat);
        this.#heartbeat = null;
      }
    });
    if (!this.#heartbeat) {
      // Dòng chú thích định kỳ để kết nối không bị coi là treo.
      this.#heartbeat = setInterval(() => {
        for (const client of this.#clients.keys()) client.write(": ping\n\n");
      }, 25_000);
      this.#heartbeat.unref?.();
    }
  }

  send(event: ServerEvent): void {
    const data = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.#clients.keys()) {
      try {
        client.write(data);
      } catch {
        this.#clients.delete(client);
      }
    }
  }

  get size(): number {
    return this.#clients.size;
  }

  /** Đóng các kết nối của một máy đã ghép nối (khi thu hồi máy đó). */
  closeDevice(deviceId: string): void {
    for (const [client, id] of [...this.#clients]) {
      if (id !== deviceId) continue;
      this.#clients.delete(client);
      client.end();
    }
  }

  /** Đóng mọi kết nối (khi tắt phần mềm). */
  close(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    for (const client of this.#clients.keys()) client.end();
    this.#clients.clear();
  }
}

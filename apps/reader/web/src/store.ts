import { useEffect, useState } from "preact/hooks";
import type { AppStatus, RateLimitInfo } from "../../shared/types.ts";
import { api } from "./api.ts";

export interface Store<T> {
  get(): T;
  set(value: T): void;
  update(fn: (value: T) => T): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const l of [...listeners]) l();
    },
    update(fn) {
      this.set(fn(value));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Hook: render lại component mỗi khi store (hoặc đối tượng có subscribe) thay đổi. */
export function useSubscribe(source: { subscribe(listener: () => void): () => void } | null | undefined): void {
  const [, setTick] = useState(0);
  useEffect(() => (source ? source.subscribe(() => setTick((n) => n + 1)) : undefined), [source]);
}

export function useStore<T>(store: Store<T>): T {
  useSubscribe(store);
  return store.get();
}

/** Trạng thái chung: Claude Code và Codex tìm thấy chưa, đăng nhập gì, hạn mức... */
export const appStatus = createStore<AppStatus | null>(null);

export async function refreshStatus(refresh = false): Promise<void> {
  try {
    appStatus.set(await api.status(refresh));
  } catch {
    // Máy chủ chưa sẵn sàng; giữ trạng thái cũ.
  }
}

/**
 * Đang mở từ iPad (qua cổng "Dùng trên iPad"): ẩn những việc chỉ làm được ngay trên máy tính
 * (mở File Explorer, chọn thư mục thư viện, đổi đường dẫn chương trình).
 */
export function isRemote(): boolean {
  return appStatus.get()?.remote === true;
}

export function useRemote(): boolean {
  return useStore(appStatus)?.remote === true;
}

export function updateRateLimit(rateLimit: RateLimitInfo): void {
  const current = appStatus.get();
  if (current) appStatus.set({ ...current, rateLimit });
}

// ---------- Thông báo nhỏ (toast) ----------

export interface Toast {
  id: number;
  message: string;
  kind?: "info" | "error";
  action?: { label: string; run: () => void };
}

export const toasts = createStore<Toast[]>([]);
let toastId = 0;

export function showToast(message: string, options: Omit<Toast, "id" | "message"> & { timeout?: number } = {}): void {
  const id = ++toastId;
  const { timeout = options.action ? 7000 : 3500, ...rest } = options;
  toasts.update((list) => [...list.slice(-3), { id, message, ...rest }]);
  setTimeout(() => toasts.update((list) => list.filter((t) => t.id !== id)), timeout);
}

export function dismissToast(id: number): void {
  toasts.update((list) => list.filter((t) => t.id !== id));
}

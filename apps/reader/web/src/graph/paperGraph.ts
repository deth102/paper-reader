/*
 * Trạng thái đồ thị nhỏ của một bài, dùng chung cho khung xem trước (tab Thư viện),
 * tab "Đồ thị" trong trình đọc và thanh tab của trình đọc.
 */
import { useEffect, useState } from "preact/hooks";
import type { PaperGraphInfo } from "../../../shared/graph.ts";
import { api } from "../api.ts";
import { onServerEvent } from "../events.ts";
import { appStatus } from "../store.ts";

/** Model dựng đồ thị theo Cài đặt (rỗng = model của trợ lý). */
export function graphModelSetting(): string {
  const s = appStatus.get()?.settings;
  return s ? s.graphModel || s.model : "";
}

export interface PaperGraphState {
  info: PaperGraphInfo | null;
  error: string | null;
  /** Tải lại từ máy chủ. */
  reload(): void;
  /** Dùng ngay kết quả một thao tác vừa trả về (dựng, hủy, sửa chủ đề…). */
  set(info: PaperGraphInfo): void;
}

/**
 * Thông tin đồ thị của một bài. Tự tải lại khi máy chủ báo đồ thị bài đó đổi (sự kiện "graph"),
 * và hỏi lại chậm mỗi 5 giây khi đang dựng, phòng khi mất kết nối sự kiện.
 */
export function usePaperGraph(paperId: string | null): PaperGraphState {
  const [info, setInfo] = useState<PaperGraphInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setInfo(null);
    setError(null);
  }, [paperId]);

  useEffect(() => {
    if (!paperId) return;
    let cancelled = false;
    api.graph(paperId).then(
      (next) => {
        if (cancelled) return;
        setInfo(next);
        setError(null);
      },
      (e: Error) => !cancelled && setError(e.message),
    );
    return () => {
      cancelled = true;
    };
  }, [paperId, tick]);

  useEffect(() => {
    if (!paperId) return;
    return onServerEvent((event) => {
      if (event.type === "graph" && event.paperId === paperId) setTick((n) => n + 1);
    });
  }, [paperId]);

  const working = info?.job.state === "queued" || info?.job.state === "running";
  useEffect(() => {
    if (!paperId || !working) return;
    const timer = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(timer);
  }, [paperId, working]);

  return {
    info,
    error,
    reload: () => setTick((n) => n + 1),
    set: (next) => {
      setInfo(next);
      setError(null);
    },
  };
}

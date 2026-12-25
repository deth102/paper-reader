import { t } from "../../shared/i18n.ts";
import type {
  Annotation,
  AnnotationsResponse,
  AppStatus,
  ChatState,
  ChatTurn,
  EmbedStatus,
  LibraryChatInfo,
  LibraryContextPreview,
  LibraryInfo,
  LibraryScope,
  LibraryTurn,
  PaperRecord,
  RemoteInfo,
  RemoteNetwork,
  Settings,
  StreamEvent,
  TurnRequest,
} from "../../shared/types.ts";
import type { GraphOverviewResponse, GraphSource, PaperGraphInfo } from "../../shared/graph.ts";
import type { GraphView } from "../../shared/graphView.ts";

/** Header bắt buộc cho mọi yêu cầu thay đổi dữ liệu (máy chủ dùng để chặn trang web lạ). */
const HEADERS = { "X-Paper-Reader": "1" };

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Máy (iPad) đã bị thu hồi hay chưa ghép nối: tải lại trang để hiện trang ghép nối (chỉ một lần). */
let reloading = false;
function backToPairing(): void {
  if (reloading) return;
  reloading = true;
  location.reload();
}

/**
 * fetch tới máy chủ Paper Reader. Mất mạng thì báo bằng tiếng Việt thay vì "Failed to fetch".
 * Mã 401 chỉ đến từ cổng "Dùng trên iPad": máy này đã bị thu hồi.
 */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(t("Không kết nối được với Paper Reader trên máy tính."), 0);
  }
  if (res.status === 401) backToPairing();
  return res;
}

async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, {
    method,
    headers: body !== undefined ? { ...HEADERS, "Content-Type": "application/json" } : HEADERS,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...init,
  });
  const isJson = res.headers.get("content-type")?.includes("json");
  const data = isJson ? await res.json() : null;
  if (!res.ok) throw new ApiError((data as { error?: string } | null)?.error ?? t("Lỗi máy chủ ({status}).", { status: res.status }), res.status);
  return data as T;
}

function scopeQuery(scope: LibraryScope): string {
  return scope.kind === "folder" ? `scope=folder&path=${encodeURIComponent(scope.path)}` : `scope=${scope.kind}`;
}

export interface AddResult {
  added: PaperRecord[];
  existing: PaperRecord[];
  skipped: string[];
}

export const api = {
  status: (refresh = false) => request<AppStatus>("GET", `/api/status${refresh ? "?refresh=1" : ""}`),
  updateSettings: (patch: Partial<Settings>) => request<Settings>("PUT", "/api/settings", patch),

  // ---------- Dùng trên iPad (chỉ trên máy tính) ----------
  remoteInfo: () => request<RemoteInfo>("GET", "/api/remote"),
  configureRemote: (patch: { enabled?: boolean; port?: number; network?: RemoteNetwork }) => request<RemoteInfo>("PUT", "/api/remote", patch),
  newRemoteCode: () => request<RemoteInfo>("POST", "/api/remote/code", {}),
  revokeRemoteDevice: (id: string) => request<RemoteInfo>("DELETE", `/api/remote/devices/${encodeURIComponent(id)}`),

  // ---------- Thư viện ----------
  library: () => request<LibraryInfo>("GET", "/api/library"),
  refreshLibrary: () => request<LibraryInfo>("POST", "/api/library/refresh", {}),
  /** Tạo thư mục thư viện (lần đầu) hoặc chuyển sang thư mục khác. */
  setupLibrary: (dir?: string) => request<LibraryInfo>("POST", "/api/library/setup", dir ? { dir } : {}),
  pickLibraryFolder: () => request<{ path?: string; cancelled?: boolean }>("POST", "/api/library/pick-folder", {}),
  createFolder: (parent: string, name: string) => request<{ path: string }>("POST", "/api/library/folders", { parent, name }),
  renameFolder: (path: string, name: string) => request<{ path: string }>("PATCH", "/api/library/folders", { path, name }),
  deleteFolder: (path: string) => request<{ ok: boolean }>("DELETE", "/api/library/folders", { path }),
  /** Chọn file PDF bằng hộp thoại của Windows và chép vào thư mục. */
  addPapers: (folder: string) => request<AddResult & { cancelled?: boolean }>("POST", "/api/library/add", { folder }),
  async uploadPaper(file: File, folder: string): Promise<PaperRecord> {
    const res = await apiFetch(`/api/library/upload?folder=${encodeURIComponent(folder)}`, {
      method: "POST",
      headers: { ...HEADERS, "X-File-Name": encodeURIComponent(file.name) },
      body: file,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError((data as { error?: string } | null)?.error ?? t("Không thêm được file."), res.status);
    return data as PaperRecord;
  },
  revealFolder: (folder: string) => request<{ ok: boolean }>("POST", "/api/library/reveal", { folder }),
  cleanupLibrary: () => request<{ removed: number }>("POST", "/api/library/cleanup", {}),

  // ---------- Bài báo ----------
  paper: (id: string) => request<PaperRecord>("GET", `/api/papers/${id}`),
  renamePaper: (id: string, title: string) => request<PaperRecord>("PATCH", `/api/papers/${id}`, { title }),
  /** Tên bài đoán từ trang đầu PDF (không ghi đè tên bạn tự đặt hay tên AI đọc được). */
  guessTitle: (id: string, guess: { title?: string }) => request<PaperRecord>("PATCH", `/api/papers/${id}`, { guess }),
  movePaper: (id: string, folder: string) => request<PaperRecord>("POST", `/api/papers/${id}/move`, { folder }),
  /** Đưa file vào Thùng rác (dữ liệu của bài vẫn giữ cho tới khi dọn). */
  trashPaper: (id: string) => request<{ ok: boolean }>("DELETE", `/api/papers/${id}`),
  pdfUrl: (id: string) => `/api/papers/${id}/pdf`,
  annotations: (id: string) => request<AnnotationsResponse>("GET", `/api/papers/${id}/annotations`),
  saveAnnotations: (id: string, items: Annotation[], rev: number, keepalive = false) => {
    const payload = { items, rev };
    // Trình duyệt chỉ cho yêu cầu keepalive (gửi lúc đóng tab) tối đa 64 KB.
    const small = keepalive && JSON.stringify(payload).length < 60_000;
    return request<{ ok: boolean; count: number; rev: number; reload: boolean }>("PUT", `/api/papers/${id}/annotations`, payload, {
      keepalive: small,
    });
  },
  pageImages: (id: string) => request<{ longEdge: number | null; pages: number[] }>("GET", `/api/papers/${id}/page-images`),
  async savePageImage(id: string, page: number, longEdge: number, jpeg: Blob): Promise<void> {
    const res = await apiFetch(`/api/papers/${id}/page-images/${page}`, {
      method: "PUT",
      headers: { ...HEADERS, "X-Long-Edge": String(longEdge), "Content-Type": "image/jpeg" },
      body: jpeg,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new Error((data as { error?: string } | null)?.error ?? t("Không gửi được ảnh trang."));
    }
  },
  embedStatus: (id: string) => request<EmbedStatus>("GET", `/api/papers/${id}/embed`),
  setEmbed: (id: string, enabled: boolean) => request<EmbedStatus>("POST", `/api/papers/${id}/embed`, { enabled }),
  revealPaper: (id: string) => request<{ ok: boolean }>("POST", `/api/papers/${id}/reveal`, {}),
  async saveAppearance(id: string, annotationId: string, key: string, png: Uint8Array): Promise<void> {
    const res = await apiFetch(`/api/papers/${id}/appearances/${encodeURIComponent(annotationId)}`, {
      method: "PUT",
      headers: { ...HEADERS, "X-Appearance-Key": key, "Content-Type": "image/png" },
      body: png as BlobPart,
    });
    if (!res.ok) throw new Error(t("Không lưu được ảnh ô chữ."));
  },

  // ---------- Trợ lý AI của từng bài ----------
  chat: (id: string) => request<{ state: ChatState; busy: boolean }>("GET", `/api/papers/${id}/chat`),
  cancelTurn: (id: string) => request<{ cancelled: boolean }>("POST", `/api/papers/${id}/chat/cancel`, {}),
  resetChat: (id: string) => request<{ state: ChatState }>("POST", `/api/papers/${id}/chat/reset`, {}),

  // ---------- Đồ thị ----------
  graph: (id: string) => request<PaperGraphInfo>("GET", `/api/papers/${id}/graph`),
  buildGraph: (id: string, source: GraphSource, model: string) =>
    request<PaperGraphInfo>("POST", `/api/papers/${id}/graph`, { source, model }),
  /** `null`: dùng lại chủ đề AI đề xuất. */
  setGraphTopics: (id: string, topics: string[] | null) => request<PaperGraphInfo>("PUT", `/api/papers/${id}/graph/topics`, { topics }),
  cancelGraph: (id: string) => request<PaperGraphInfo>("POST", `/api/papers/${id}/graph/cancel`, {}),
  removeGraph: (id: string) => request<PaperGraphInfo>("DELETE", `/api/papers/${id}/graph`),
  graphOverview: (scope: LibraryScope) => request<GraphOverviewResponse>("GET", `/api/graph?${scopeQuery(scope)}`),
  /** Điểm và đường nối để vẽ: một thư mục (gộp các bài) hoặc một bài. `shared`: chỉ khái niệm dùng chung. */
  graphView: (target: { scope: LibraryScope } | { paperId: string }, shared?: boolean, signal?: AbortSignal) => {
    const query = "paperId" in target ? `paper=${encodeURIComponent(target.paperId)}` : scopeQuery(target.scope);
    const sharedQuery = shared === undefined ? "" : `&shared=${shared ? 1 : 0}`;
    return request<GraphView>("GET", `/api/graph/view?${query}${sharedQuery}`, undefined, { signal });
  },
  buildAllGraphs: (model: string, scope: LibraryScope) => request<{ count: number }>("POST", "/api/graph/build-all", { model, scope }),
  cancelGraphs: () => request<{ ok: boolean }>("POST", "/api/graph/cancel", {}),

  // ---------- Hỏi các bài trong một thư mục ----------
  libraryChat: (scope: LibraryScope) => request<LibraryChatInfo>("GET", `/api/library-chat?${scopeQuery(scope)}`),
  /** Các bài sẽ được gửi kèm câu hỏi (tìm ngay trên máy, không gọi AI). `model`: model đang chọn (đổi bên thì gửi lại đủ ghi chú). */
  libraryPreview: (scope: LibraryScope, question: string, model: string, signal?: AbortSignal) =>
    request<LibraryContextPreview>("POST", "/api/library-chat/preview", { question, scope, model }, { signal }),
  cancelLibraryTurn: (scope: LibraryScope) => request<{ cancelled: boolean }>("POST", "/api/library-chat/cancel", { scope }),
  resetLibraryChat: (scope: LibraryScope) => request<LibraryChatInfo>("POST", "/api/library-chat/reset", { scope }),
};

async function readNdjson<T extends ChatTurn>(res: Response, onEvent: (event: StreamEvent<T>) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onEvent(JSON.parse(line) as StreamEvent<T>);
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer) as StreamEvent<T>);
}

async function postStream<T extends ChatTurn>(path: string, body: unknown, onEvent: (event: StreamEvent<T>) => void): Promise<void> {
  const res = await apiFetch(path, {
    method: "POST",
    headers: { ...HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError((data as { error?: string } | null)?.error ?? t("Lỗi máy chủ ({status}).", { status: res.status }), res.status);
  }
  await readNdjson(res, onEvent);
}

/** Gửi một lượt hỏi đáp và nhận câu trả lời dần dần. */
export function streamTurn(paperId: string, turnRequest: TurnRequest, onEvent: (event: StreamEvent) => void): Promise<void> {
  return postStream(`/api/papers/${paperId}/chat`, turnRequest, onEvent);
}

/** Theo dõi lượt đang chạy dở (sau khi tải lại trang). Trả về false nếu không có lượt nào. */
export async function streamLive(paperId: string, onEvent: (event: StreamEvent) => void): Promise<boolean> {
  const res = await apiFetch(`/api/papers/${paperId}/chat/live`);
  if (res.status === 204 || !res.ok) return false;
  await readNdjson(res, onEvent);
  return true;
}

/** Hỏi các bài trong một thư mục: gửi câu hỏi và nhận câu trả lời dần dần. */
export function streamLibraryTurn(
  body: { question: string; model: string; scope: LibraryScope },
  onEvent: (event: StreamEvent<LibraryTurn>) => void,
): Promise<void> {
  return postStream("/api/library-chat", body, onEvent);
}

/** Theo dõi câu trả lời đang chạy dở (sau khi tải lại trang hoặc mở lại khung Hỏi). */
export async function streamLibraryLive(scope: LibraryScope, onEvent: (event: StreamEvent<LibraryTurn>) => void): Promise<boolean> {
  const res = await apiFetch(`/api/library-chat/live?${scopeQuery(scope)}`);
  if (res.status === 204 || !res.ok) return false;
  await readNdjson(res, onEvent);
  return true;
}

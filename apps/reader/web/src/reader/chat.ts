/*
 * Trạng thái khung Trợ lý AI của một bài báo: lịch sử, lượt đang chạy, đoạn chọn kèm theo.
 */
import {
  type AnnotationDigest,
  type ChatTurn,
  type DocMode,
  formatMegabytes,
  MAX_PDF_BYTES,
  type StreamEvent,
  type TurnRequest,
  type TurnSelection,
} from "../../../shared/types.ts";
import { api, streamLive, streamTurn } from "../api.ts";
import { currentModel } from "../ModelPicker.tsx";
import { updateRateLimit } from "../store.ts";

export type LiveStatus = Extract<StreamEvent, { type: "status" }>["status"] | null;

export interface ChatAttachment {
  label: string;
  annotations: AnnotationDigest[];
}

/** Cách lấy nội dung bài báo từ trình xem PDF (cho chế độ văn bản và chữ + ảnh trang). */
export interface ChatSources {
  /** Chữ của từng trang (phần tử i là trang i+1). */
  getTextPages: () => Promise<string[]>;
  /** Chụp ảnh các trang và gửi lên máy chủ; trả về số trang có ảnh. */
  preparePageImages: (onProgress: (done: number, total: number) => void) => Promise<number>;
}

/** Gửi lại bằng: chữ trích từ PDF (text) hoặc chữ kèm ảnh chụp các trang (pages). */
export type RetryMode = "text" | "pages";

export class ChatController {
  readonly paperId: string;
  turns: ChatTurn[] = [];
  busy = false;
  loaded = false;
  liveStatus: LiveStatus = null;
  docMode: DocMode | undefined;
  error: string | null = null;
  draftSelection: TurnSelection | null = null;
  attachment: ChatAttachment | null = null;
  /** Tăng mỗi khi người dùng cần ô nhập được focus. */
  focusRequest = 0;
  /** Câu hỏi điền sẵn vào ô nhập (ví dụ "Hỏi sâu trong bài này" từ màn hình hỏi thư viện). */
  prefillText: string | null = null;
  /** Dung lượng file PDF (byte), biết sau khi tải thông tin bài báo. */
  paperSize: number | undefined;
  /** Tiến độ chụp ảnh các trang (khi đang chuẩn bị chế độ chữ + ảnh trang). */
  preparing: { done: number; total: number } | null = null;
  #listeners = new Set<() => void>();
  #requests = new Map<string, TurnRequest>();
  readonly #sources: ChatSources;

  constructor(paperId: string, sources: ChatSources) {
    this.paperId = paperId;
    this.#sources = sources;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const l of [...this.#listeners]) l();
  }

  setPaperSize(size: number): void {
    this.paperSize = size;
    this.#notify();
  }

  /** PDF quá lớn để Claude Code gửi nguyên file: dùng chữ + ảnh trang (hoặc chỉ chữ). */
  get pdfTooLarge(): boolean {
    return (this.paperSize ?? 0) > MAX_PDF_BYTES;
  }

  /** Đã thử chữ + ảnh trang mà bị quá giới hạn độ dài: chỉ dùng phần chữ. */
  get pagesTooLong(): boolean {
    return this.turns.some((t) => t.docMode === "pages" && t.error?.kind === "too-long");
  }

  /** PDF quá lớn và chưa có phiên chữ + ảnh trang: mở phiên đó (phiên chỉ có chữ từ trước cũng được nâng lên). */
  #needsPagesSession(): boolean {
    if (!this.pdfTooLarge || this.docMode === "pages") return false;
    if (this.docMode === "text") return !this.pagesTooLong;
    return true;
  }

  /** Gắn chữ và ảnh chụp các trang; không chụp được ảnh thì chỉ gắn chữ. */
  async #withPages(request: TurnRequest): Promise<TurnRequest | null> {
    const textPages = await this.#sources.getTextPages();
    let images = 0;
    try {
      images = await this.#sources.preparePageImages((done, total) => {
        this.preparing = { done, total };
        this.#notify();
      });
    } catch {
      images = 0;
    } finally {
      this.preparing = null;
      this.#notify();
    }
    if (images > 0) return { ...request, textPages, pageImages: true };
    return this.#withTextPages(request, textPages);
  }

  /** Gắn chữ trích từ PDF vào yêu cầu; trả về null (kèm thông báo lỗi) nếu PDF không có lớp chữ. */
  async #withTextPages(request: TurnRequest, extracted?: string[]): Promise<TurnRequest | null> {
    const textPages = extracted ?? (await this.#sources.getTextPages());
    if (!textPages.some((p) => p.trim())) {
      this.error = this.pdfTooLarge
        ? `File PDF nặng ${formatMegabytes(this.paperSize ?? 0)}, quá lớn để gửi nguyên file; không chụp được ảnh các trang và file cũng không có lớp chữ (có thể là bản scan). Hãy thử bản PDF nhẹ hơn của bài này.`
        : "File PDF này không có lớp chữ (có thể là bản scan), nên không dùng được chế độ văn bản.";
      return null;
    }
    return { ...request, textPages };
  }

  async load(): Promise<void> {
    try {
      const { state, busy } = await api.chat(this.paperId);
      this.turns = state.turns;
      this.docMode = state.docMode;
      this.loaded = true;
      this.#notify();
      if (busy) void this.#attachLive();
    } catch (error) {
      this.error = (error as Error).message;
      this.loaded = true;
      this.#notify();
    }
  }

  async #attachLive(): Promise<void> {
    this.busy = true;
    this.#notify();
    try {
      await streamLive(this.paperId, (event) => this.#onEvent(event));
    } finally {
      this.busy = false;
      this.liveStatus = null;
      this.#notify();
    }
  }

  #onEvent(event: StreamEvent): void {
    switch (event.type) {
      case "turn": {
        const index = this.turns.findIndex((t) => t.id === event.turn.id);
        if (index >= 0) this.turns = this.turns.map((t, i) => (i === index ? event.turn : t));
        else this.turns = [...this.turns, event.turn];
        break;
      }
      case "status":
        this.liveStatus = event.status;
        break;
      case "update": {
        const last = this.turns.at(-1);
        if (last && last.status === "pending") {
          this.turns = [...this.turns.slice(0, -1), { ...last, answer: event.answer }];
        }
        break;
      }
      case "rate-limit":
        updateRateLimit(event.rateLimit);
        return;
      case "done":
        this.turns = this.turns.map((t) => (t.id === event.turn.id ? event.turn : t));
        if (event.turn.status === "done") this.docMode = event.turn.docMode ?? this.docMode;
        this.liveStatus = null;
        break;
    }
    this.#notify();
  }

  async send(request: TurnRequest): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.liveStatus = "starting";
    this.#notify();
    let turnId: string | null = null;
    try {
      // Dùng model đang chọn ở khung hỏi (cả khi gửi lại một lượt bị lỗi).
      request = { ...request, model: currentModel() };
      // PDF quá lớn: mở phiên mới bằng chữ trích từ PDF kèm ảnh chụp các trang.
      if (!request.textPages && this.#needsPagesSession()) {
        const withPages = await this.#withPages(request);
        if (!withPages) return;
        request = withPages;
      }
      await streamTurn(this.paperId, request, (event) => {
        if (event.type === "turn") {
          turnId = event.turn.id;
          this.#requests.set(event.turn.id, request);
        }
        this.#onEvent(event);
      });
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
      this.liveStatus = null;
      if (turnId) {
        // Nếu kết nối bị ngắt giữa chừng, tải lại lịch sử từ máy chủ.
        const turn = this.turns.find((t) => t.id === turnId);
        if (turn?.status === "pending") void this.load();
      }
      this.#notify();
    }
  }

  ask(question: string): Promise<void> {
    const selection = this.draftSelection ?? undefined;
    const attachment = this.attachment;
    this.draftSelection = null;
    this.attachment = null;
    if (attachment) {
      return this.send({ kind: "annotations", question, annotations: attachment.annotations });
    }
    return this.send({ kind: "ask", question, selection });
  }

  /** Gửi lại một lượt bị lỗi, có thể đổi cách đưa bài báo cho Claude. */
  async retry(turn: ChatTurn, mode?: RetryMode): Promise<void> {
    const original = this.#requests.get(turn.id) ?? {
      kind: turn.kind,
      mode: turn.mode,
      question: turn.question,
      selection: turn.selection,
    };
    if (original.kind === "annotations" && !original.annotations) {
      this.error = "Không gửi lại được câu hỏi về chú thích này; hãy hỏi lại từ tab Chú thích.";
      this.#notify();
      return;
    }
    let request: TurnRequest | null = { ...original };
    if (mode) {
      this.liveStatus = "starting";
      this.busy = true;
      this.#notify();
      try {
        request = mode === "pages" ? await this.#withPages(request) : await this.#withTextPages(request);
      } finally {
        this.busy = false;
      }
      if (!request) {
        this.liveStatus = null;
        this.#notify();
        return;
      }
    }
    await this.send(request);
  }

  async cancel(): Promise<void> {
    await api.cancelTurn(this.paperId).catch(() => {});
  }

  async reset(): Promise<void> {
    const { state } = await api.resetChat(this.paperId);
    this.turns = state.turns;
    this.docMode = undefined;
    this.error = null;
    this.#notify();
  }

  /** Điền sẵn câu hỏi vào ô nhập (chưa gửi: bạn sửa rồi bấm gửi). */
  prefill(text: string): void {
    this.prefillText = text;
    this.focusRequest++;
    this.#notify();
  }

  setDraftSelection(selection: TurnSelection | null): void {
    this.draftSelection = selection;
    if (selection) this.attachment = null;
    this.focusRequest++;
    this.#notify();
  }

  setAttachment(attachment: ChatAttachment | null): void {
    this.attachment = attachment;
    if (attachment) this.draftSelection = null;
    this.focusRequest++;
    this.#notify();
  }

  clearError(): void {
    this.error = null;
    this.#notify();
  }
}

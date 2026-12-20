/*
 * Khung "Hỏi" ở màn hình Đồ thị: hỏi Claude về các bài trong phạm vi đang chọn (một thư mục, bài chưa xếp,
 * hay cả thư viện). Mỗi phạm vi là một cuộc trò chuyện riêng. App tìm ghi chú liên quan ngay trên máy
 * và chỉ gửi phần đó (không gửi lại PDF), nên tốn rất ít hạn mức.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { referencedPaperIds } from "../../../shared/paperRefs.ts";
import { type LibraryContextPreview, type LibraryScope, type LibraryTurn, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { Icon } from "../Icon.tsx";
import { ModelPicker } from "../ModelPicker.tsx";
import type { LiveStatus } from "../reader/chat.ts";
import { answerToMarkdown, decoratePaperRefs, renderAnswerHtml } from "../reader/markdown.ts";
import { useStore, useSubscribe } from "../store.ts";
import { EmptyState, InlineConfirm, Spinner } from "../ui.tsx";
import { openPaper, openSettings } from "../workspace.ts";
import { LibraryChatController } from "./libraryChat.ts";
import { library, scopeLabel } from "./libraryStore.ts";

const STATUS_TEXT: Record<NonNullable<LiveStatus>, string> = {
  starting: "Đang khởi động Claude Code…",
  reading: "Đang gửi ghi chú cho Claude…",
  thinking: "Claude đang suy nghĩ…",
  writing: "",
};

/** Cuộc trò chuyện dài hơn mức này thì nhắc bắt đầu cuộc mới (mỗi lượt Claude đọc lại cả cuộc trò chuyện). */
const LONG_CONVERSATION = 12;

function quickQuestions(scope: LibraryScope): string[] {
  const here = scope.kind === "all" ? "các bài tôi đã đọc" : "các bài ở đây";
  return [
    `${here.charAt(0).toUpperCase()}${here.slice(1)} giải quyết những vấn đề gì, bằng phương pháp nào?`,
    "So sánh phương pháp và kết quả của các bài cùng chủ đề.",
    "Những dataset và metric nào được dùng nhiều nhất?",
    `Từ ${here}, còn những khoảng trống nghiên cứu nào?`,
  ];
}

/** Giữ bộ điều khiển của từng phạm vi để chuyển qua lại không mất câu trả lời đang chạy. */
const controllers = new Map<string, LibraryChatController>();

function scopeKey(scope: LibraryScope): string {
  return scope.kind === "folder" ? `folder:${scope.path.toLowerCase()}` : scope.kind;
}

function controllerFor(scope: LibraryScope): LibraryChatController {
  const key = scopeKey(scope);
  let chat = controllers.get(key);
  if (!chat) {
    chat = new LibraryChatController(scope);
    controllers.set(key, chat);
  }
  return chat;
}

function tokens(chars: number): string {
  return `~${Math.max(100, Math.round(chars / 3.5 / 100) * 100).toLocaleString("vi-VN")} token`;
}

function formatDuration(ms?: number): string {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} giây` : `${Math.floor(s / 60)} phút ${s % 60} giây`;
}

/** Dòng nhỏ dưới câu hỏi: ghi chú nào đã được gửi kèm. */
function contextLine(turn: LibraryTurn): string {
  if (turn.status === "pending" && !turn.papers.length && !turn.contextChars) return "Đang tìm ghi chú liên quan…";
  if (turn.fallback) return `Câu hỏi chung: gửi phần chính trong ghi chú của ${turn.papers.length} bài mở gần đây (${tokens(turn.contextChars ?? 0)})`;
  if (turn.contextChars) return `Gửi kèm ghi chú của ${turn.papers.length} bài (${tokens(turn.contextChars)}), không gửi PDF`;
  if (turn.papers.length) return "Dùng lại ghi chú đã gửi trong cuộc trò chuyện";
  return "Không có ghi chú liên quan";
}

function LibraryAnswer({ turn, titles }: { turn: LibraryTurn; titles: ReadonlyMap<string, string> }) {
  const ref = useRef<HTMLDivElement>(null);
  const rendered = useMemo(() => renderAnswerHtml(turn.answer), [turn.answer]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = rendered.html;
    decoratePaperRefs(el, titles);
  }, [rendered, titles]);
  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const chip = target.closest<HTMLElement>(".pr-paper-ref");
    if (chip?.dataset.paper) {
      e.preventDefault();
      const page = Number(chip.dataset.page) || undefined;
      openPaper(chip.dataset.paper, { ...(page ? { page } : {}), title: titles.get(chip.dataset.paper) });
      return;
    }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (link) {
      e.preventDefault();
      if (/^https?:/i.test(link.href)) window.open(link.href, "_blank", "noopener,noreferrer");
    }
  };
  return <div class="pr-answer markdown" ref={ref} onClick={onClick} />;
}

interface TurnViewProps {
  turn: LibraryTurn;
  isLast: boolean;
  liveStatus: LiveStatus;
  busy: boolean;
  titles: ReadonlyMap<string, string>;
  onRetry(question: string): void;
}

function TurnView({ turn, isLast, liveStatus, busy, titles, onRetry }: TurnViewProps) {
  const pending = turn.status === "pending";
  const [copied, setCopied] = useState(false);
  const text = turn.answer.map((b) => b.text).join("");
  const cited = referencedPaperIds(text, (id) => titles.has(id));
  const related = [
    ...cited.map((id) => ({ id, title: titles.get(id) ?? id, cited: true })),
    ...turn.papers.filter((p) => !cited.includes(p.id)).map((p) => ({ id: p.id, title: titles.get(p.id) ?? p.title, cited: false })),
  ];
  const copy = async () => {
    await navigator.clipboard.writeText(answerToMarkdown(turn.answer));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div class={`pr-turn is-${turn.status}`}>
      <div class="pr-turn-q">
        <Icon name="message-circle-question-mark" size={16} class="pr-turn-icon" />
        <div class="pr-turn-qbody">
          <div class="pr-turn-title">{turn.question}</div>
          <div class="ask-context">{contextLine(turn)}</div>
        </div>
      </div>
      <div class="pr-turn-a">
        {turn.answer.length > 0 && <LibraryAnswer turn={turn} titles={titles} />}
        {pending && isLast && (liveStatus ? STATUS_TEXT[liveStatus] : turn.answer.length === 0) && (
          <div class="pr-thinking">
            <Spinner /> {liveStatus ? STATUS_TEXT[liveStatus] : "Đang chờ…"}
          </div>
        )}
        {turn.status === "cancelled" && <div class="pr-muted">Đã dừng.</div>}
        {turn.error && turn.error.kind !== "cancelled" && (
          <div class="pr-error">
            <div>{turn.error.message}</div>
            <div class="pr-error-actions">
              {(turn.error.kind === "claude-missing" || turn.error.kind === "auth" || turn.error.kind === "limit") && (
                <button class="btn is-small" onClick={openSettings}>
                  Mở cài đặt
                </button>
              )}
              {turn.error.kind !== "claude-missing" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn.question ?? "")}>
                  <Icon name="rotate-ccw" size={14} /> Thử lại
                </button>
              )}
            </div>
          </div>
        )}
        {!pending && turn.answer.length > 0 && (
          <>
            {related.length > 0 && (
              <div class="ask-related">
                <div class="ask-related-title">Bài liên quan</div>
                {related.map((p) => (
                  <div key={p.id} class="ask-related-row">
                    <button class="link ask-related-open" title="Mở bài" onClick={() => openPaper(p.id, { title: p.title })}>
                      <Icon name="file-text" size={14} />
                      <span>{p.title}</span>
                    </button>
                    {p.cited && <span class="tag">được nhắc tới</span>}
                    <button
                      class="link ask-related-ask"
                      title="Mở bài và điền sẵn câu hỏi này: Claude đọc cả bài để trả lời chi tiết hơn"
                      onClick={() => openPaper(p.id, { ask: turn.question, title: p.title })}
                    >
                      Hỏi sâu trong bài này
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div class="pr-turn-footer">
              <button class="link" onClick={() => void copy()}>
                <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? "Đã chép" : "Sao chép"}
              </button>
              <span class="pr-meta">
                {[shortModelName(turn.model), formatDuration(turn.durationMs), turn.usage?.cacheReadTokens ? "đọc lại từ cache" : "", turn.stopReason === "max_tokens" ? "bị cắt vì quá dài" : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Dòng xem trước dưới ô nhập: ghi chú của những bài nào sẽ được gửi kèm. */
function PreviewLine({ preview, titles }: { preview: LibraryContextPreview | null; titles: ReadonlyMap<string, string> }) {
  if (!preview) return null;
  const names = preview.papers.map((p) => titles.get(p.id) ?? p.title);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} và ${names.length - 3} bài khác` : names.join(", ");
  let text: string;
  if (preview.fallback) text = `Câu hỏi chung: sẽ gửi phần chính trong ghi chú của ${names.length} bài mở gần đây (${tokens(preview.chars)}).`;
  else if (names.length && preview.chars) text = `Sẽ gửi kèm ghi chú của: ${list} (${tokens(preview.chars)}).`;
  else if (names.length) text = `Ghi chú của ${list} đã có trong cuộc trò chuyện: không gửi lại.`;
  else if (preview.followUp) text = "Không thấy ghi chú mới liên quan: Claude dùng ghi chú đã gửi trong cuộc trò chuyện.";
  else text = "Không thấy ghi chú liên quan.";
  return (
    <div class="ask-preview" title="App tìm ghi chú liên quan ngay trên máy (không tốn token)">
      <Icon name="scan-search" size={13} /> {text}
    </div>
  );
}

export function AskPanel({ scope }: { scope: LibraryScope }) {
  const chat = useMemo(() => controllerFor(scope), [scopeKey(scope)]);
  useSubscribe(chat);
  const { info } = useStore(library);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<LibraryContextPreview | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const turns = chat.turns;

  useEffect(() => {
    setConfirmReset(false);
    stickToBottom.current = true;
    void chat.load();
  }, [chat]);

  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of info?.papers ?? []) map.set(p.id, p.title);
    for (const t of turns) for (const p of t.papers) if (!map.has(p.id)) map.set(p.id, p.title);
    return map;
  }, [info, turns]);

  // Xem trước ghi chú sẽ gửi (tìm trên máy, không gọi Claude).
  useEffect(() => {
    const question = text.trim();
    if (!question || chat.busy) {
      setPreview(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.libraryPreview(chat.scope, question, controller.signal).then(setPreview, () => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, chat, chat.busy, turns.length]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const ask = (question: string) => {
    if (!question.trim() || chat.busy) return;
    stickToBottom.current = true;
    void chat.send(question.trim());
  };

  const submit = () => {
    const question = text.trim();
    if (!question || chat.busy) return;
    setText("");
    setPreview(null);
    ask(question);
  };

  const stats = chat.stats;
  const noNotes = chat.loaded && stats !== null && stats.withNotes === 0;
  const empty = chat.loaded && stats !== null && stats.papers === 0;

  return (
    <div class="ask">
      <div class="ask-head">
        <div class="ask-scope">
          <div class="ask-scope-name">Hỏi các bài: {scopeLabel(scope)}</div>
          {stats && (
            <div class="ask-stats">
              {stats.withNotes}/{stats.papers} bài có ghi chú · {stats.withGraph} có đồ thị
            </div>
          )}
        </div>
        {chat.busy ? (
          <button class="btn is-small is-danger" onClick={() => void chat.cancel()}>
            <Icon name="square" size={13} /> Dừng
          </button>
        ) : (
          <button
            class="icon-btn"
            disabled={turns.length === 0}
            title="Cuộc trò chuyện mới"
            aria-label="Cuộc trò chuyện mới"
            onClick={() => setConfirmReset(true)}
          >
            <Icon name="square-pen" size={16} />
          </button>
        )}
      </div>
      {confirmReset && (
        <InlineConfirm
          message="Xóa lịch sử hỏi đáp ở đây và bắt đầu cuộc trò chuyện mới?"
          confirmLabel="Bắt đầu lại"
          onConfirm={async () => {
            await chat.reset();
            setConfirmReset(false);
            inputRef.current?.focus();
          }}
          onCancel={() => setConfirmReset(false)}
        />
      )}
      <div class="ask-list" ref={listRef} onScroll={onScroll}>
        {!chat.loaded && (
          <div class="ask-loading">
            <Spinner label="Đang tải" />
          </div>
        )}
        {chat.loaded && turns.length === 0 && (
          <div class="ask-empty">
            {empty ? (
              <EmptyState icon="inbox" title="Chưa có bài nào ở đây" compact>
                Chọn thư mục khác ở cột bên trái, hoặc thêm bài vào thư mục này ở tab Thư viện.
              </EmptyState>
            ) : (
              <>
                <p>
                  Claude trả lời từ <b>đồ thị</b> và <b>ghi chú đã lưu</b> (tóm tắt, hỏi đáp, đoạn đánh dấu) của các bài ở đây. App tự tìm ghi chú liên
                  quan và chỉ gửi phần đó, <b>không gửi lại PDF</b>. Chip tên bài trong câu trả lời mở đúng bài.
                </p>
                {noNotes && <div class="notice">Các bài ở đây chưa có ghi chú. Hãy mở vài bài, tóm tắt hoặc hỏi Claude vài câu, rồi quay lại.</div>}
                <div class="quick">
                  {quickQuestions(scope).map((q) => (
                    <button key={q} class="chip-btn" disabled={chat.busy || noNotes} onClick={() => ask(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {turns.length >= LONG_CONVERSATION && <div class="notice">Cuộc trò chuyện đã dài: mỗi câu hỏi Claude đọc lại toàn bộ. Bắt đầu cuộc mới để tiết kiệm hạn mức.</div>}
        {turns.map((turn, i) => (
          <TurnView key={turn.id} turn={turn} isLast={i === turns.length - 1} liveStatus={chat.liveStatus} busy={chat.busy} titles={titles} onRetry={ask} />
        ))}
        {chat.error && (
          <div class="pr-error">
            {chat.error}{" "}
            <button class="link" onClick={() => chat.clearError()}>
              Đóng
            </button>
          </div>
        )}
      </div>
      <div class="ask-input">
        {/* Dòng xem trước nằm trên ô nhập: hiện ra thì danh sách tin nhắn co lại, ô nhập không nhảy. */}
        <PreviewLine preview={preview} titles={titles} />
        <div class="pr-input-row">
          <textarea
            ref={inputRef}
            class="pr-input"
            rows={2}
            placeholder="Hỏi về các bài ở đây… (Enter để gửi)"
            aria-label="Câu hỏi về các bài"
            value={text}
            disabled={empty}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button class="btn is-primary pr-send" disabled={chat.busy || !text.trim()} onClick={submit} title="Gửi" aria-label="Gửi câu hỏi">
            <Icon name="send-horizontal" size={17} />
          </button>
        </div>
        <div class="pr-model-row">
          <ModelPicker disabled={chat.busy} showHint={false} />
        </div>
      </div>
    </div>
  );
}

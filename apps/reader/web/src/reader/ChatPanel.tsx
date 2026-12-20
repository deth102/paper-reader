import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type AnswerBlock, type ChatTurn, type DocMode, formatMegabytes, MODEL_OPTIONS, sameModel, shortModelName } from "../../../shared/types.ts";
import { Icon } from "../Icon.tsx";
import type { IconName } from "../icons.ts";
import { ModelPicker } from "../ModelPicker.tsx";
import { PlanBadge } from "../settings/ClaudeStatus.tsx";
import { appStatus, useStore, useSubscribe } from "../store.ts";
import { InlineConfirm, Spinner } from "../ui.tsx";
import type { ChatController, LiveStatus, RetryMode } from "./chat.ts";
import { turnTitle } from "./exportMarkdown.ts";
import { answerToMarkdown, decorateAnswer, renderAnswerHtml } from "./markdown.ts";

const STATUS_TEXT: Record<NonNullable<LiveStatus>, string> = {
  starting: "Đang khởi động Claude Code…",
  reading: "Đang gửi bài báo cho Claude (lần đầu có thể mất vài chục giây)…",
  thinking: "Claude đang suy nghĩ…",
  writing: "",
};

const QUICK_QUESTIONS = [
  "Đóng góp chính của bài là gì?",
  "Giải thích phương pháp đề xuất như cho người mới vào ngành.",
  "Thí nghiệm dùng dataset, metric và baseline nào? Kết quả chính ra sao?",
  "Hạn chế của bài và hướng phát triển tiếp theo?",
];

interface AnswerViewProps {
  blocks: readonly AnswerBlock[];
  docMode?: DocMode;
  onCite(page: number, citedText?: string): void;
}

export function AnswerView({ blocks, docMode, onCite }: AnswerViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const rendered = useMemo(() => renderAnswerHtml(blocks, docMode), [blocks, docMode]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = rendered.html;
    decorateAnswer(el, rendered.citations);
  }, [rendered]);
  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const chip = target.closest<HTMLElement>(".pr-cite");
    if (chip?.dataset.page) {
      e.preventDefault();
      const cite = chip.dataset.cite !== undefined ? rendered.citations[Number(chip.dataset.cite)] : undefined;
      onCite(Number(chip.dataset.page), cite?.citedText);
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

function formatDuration(ms?: number): string {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} giây` : `${Math.floor(s / 60)} phút ${s % 60} giây`;
}

interface TurnViewProps {
  turn: ChatTurn;
  isLast: boolean;
  liveStatus: LiveStatus;
  busy: boolean;
  onCite(page: number, citedText?: string): void;
  onSaveAsNote(turn: ChatTurn): void;
  onRetry(turn: ChatTurn, mode?: RetryMode): void;
  onOpenSettings(): void;
}

function TurnView({ turn, isLast, liveStatus, busy, onCite, onSaveAsNote, onRetry, onOpenSettings }: TurnViewProps) {
  const pending = turn.status === "pending";
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(answerToMarkdown(turn.answer, turn.docMode));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const icon: IconName =
    turn.kind === "summary"
      ? "file-text"
      : turn.kind === "explain"
        ? turn.mode === "math"
          ? "sigma"
          : turn.mode === "translate-explain"
            ? "languages"
            : "lightbulb"
        : turn.kind === "annotations"
          ? "highlighter"
          : "message-circle-question-mark";
  return (
    <div class={`pr-turn is-${turn.status}`}>
      <div class="pr-turn-q">
        <Icon name={icon} size={16} class="pr-turn-icon" />
        <div class="pr-turn-qbody">
          <div class="pr-turn-title">{turnTitle(turn)}</div>
          {turn.selection && (
            <button class="pr-quote" type="button" title="Đến đoạn này" onClick={() => onCite(turn.selection!.page, turn.selection!.text)}>
              «{turn.selection.text}»
            </button>
          )}
          {turn.kind === "ask" && turn.selection && <div class="pr-turn-question">{turn.question}</div>}
        </div>
      </div>
      <div class="pr-turn-a">
        {turn.answer.length > 0 && <AnswerView blocks={turn.answer} docMode={turn.docMode} onCite={onCite} />}
        {pending && isLast && liveStatus && STATUS_TEXT[liveStatus] && (
          <div class="pr-thinking">
            <Spinner /> {STATUS_TEXT[liveStatus]}
          </div>
        )}
        {pending && isLast && !liveStatus && turn.answer.length === 0 && (
          <div class="pr-thinking">
            <Spinner /> Đang chờ…
          </div>
        )}
        {turn.status === "cancelled" && <div class="pr-muted">Đã dừng.</div>}
        {turn.error && turn.error.kind !== "cancelled" && (
          <div class="pr-error">
            <div>{turn.error.message}</div>
            <div class="pr-error-actions">
              {turn.error.kind === "pdf" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn, "pages")}>
                  Thử lại với chữ + ảnh các trang
                </button>
              )}
              {turn.error.kind === "too-long" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn, "text")}>
                  Thử lại chỉ với phần chữ
                </button>
              )}
              {(turn.error.kind === "claude-missing" || turn.error.kind === "auth" || turn.error.kind === "limit") && (
                <button class="btn is-small" onClick={onOpenSettings}>
                  Mở cài đặt
                </button>
              )}
              {turn.error.kind !== "claude-missing" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn)}>
                  <Icon name="rotate-ccw" size={14} /> Thử lại
                </button>
              )}
            </div>
          </div>
        )}
        {!pending && turn.answer.length > 0 && (
          <div class="pr-turn-footer">
            <button class="link" onClick={() => onSaveAsNote(turn)} title="Lưu câu trả lời thành chú thích trên trang PDF">
              <Icon name="notebook-pen" size={14} /> Lưu vào ghi chú
            </button>
            <button class="link" onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? "Đã chép" : "Sao chép"}
            </button>
            <span class="pr-meta">
              {[
                shortModelName(turn.model),
                formatDuration(turn.durationMs),
                turn.usage?.cacheReadTokens ? "đọc lại từ cache" : "",
                turn.docMode === "text" ? "chế độ văn bản" : turn.docMode === "pages" ? "chữ + ảnh trang" : "",
                turn.stopReason === "max_tokens" ? "bị cắt vì quá dài" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

interface ChatPanelProps {
  chat: ChatController;
  onCite(page: number, citedText?: string): void;
  onSaveAsNote(turn: ChatTurn): void;
  onOpenSettings(): void;
}

/**
 * Đổi model giữa cuộc trò chuyện: model mới phải đọc lại cả bài (bộ nhớ đệm của Claude tính riêng từng model).
 * Trả về câu nhắc, hoặc null nếu không cần.
 */
function modelSwitchNote(turns: readonly ChatTurn[], selected: string): string | null {
  if (!selected) return null;
  const last = [...turns].reverse().find((t) => t.status === "done" && t.model);
  if (!last || sameModel(last.model, selected)) return null;
  const name = MODEL_OPTIONS.find((m) => m.value === selected)?.short.split(" · ")[0] ?? shortModelName(selected);
  const cheap = selected.includes("haiku") ? " Với Haiku việc này vẫn rẻ." : "";
  return `Lượt tới ${name} phải đọc lại cả bài, vì mỗi model có bộ nhớ đệm riêng.${cheap}`;
}

export function ChatPanel({ chat, onCite, onSaveAsNote, onOpenSettings }: ChatPanelProps) {
  useSubscribe(chat);
  const status = useStore(appStatus);
  const switchNote = modelSwitchNote(chat.turns, status?.settings.model ?? "");
  const [text, setText] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const turns = chat.turns;
  const hasSummary = turns.some((t) => t.kind === "summary" && t.status === "done");

  useEffect(() => {
    if (chat.prefillText !== null) {
      setText(chat.prefillText);
      chat.prefillText = null;
    }
    if (chat.focusRequest) inputRef.current?.focus();
  }, [chat.focusRequest]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = listRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const submit = () => {
    const question = text.trim();
    if ((!question && !chat.attachment) || chat.busy) return;
    stickToBottom.current = true;
    setText("");
    void chat.ask(question);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const summarize = () => {
    stickToBottom.current = true;
    void chat.send({ kind: "summary" });
  };

  return (
    <div class="pr-chat">
      <div class="pr-chat-toolbar">
        <button class="btn is-primary" disabled={chat.busy} onClick={summarize}>
          <Icon name="file-text" size={16} /> {hasSummary ? "Tóm tắt lại" : "Tóm tắt bài báo"}
        </button>
        <button class="btn" disabled={chat.busy || turns.length === 0} onClick={() => setConfirmReset(true)} title="Xóa lịch sử hỏi đáp của bài này, bắt đầu lại">
          <Icon name="square-pen" size={16} /> Cuộc trò chuyện mới
        </button>
        {chat.busy && (
          <button class="btn is-danger" onClick={() => void chat.cancel()}>
            <Icon name="square" size={13} /> Dừng
          </button>
        )}
      </div>
      {confirmReset && (
        <div class="pr-chat-confirm">
          <InlineConfirm
            message="Xóa lịch sử hỏi đáp của bài này và bắt đầu cuộc trò chuyện mới? Chú thích và đồ thị vẫn giữ."
            confirmLabel="Bắt đầu lại"
            onConfirm={async () => {
              await chat.reset();
              setConfirmReset(false);
              inputRef.current?.focus();
            }}
            onCancel={() => setConfirmReset(false)}
          />
        </div>
      )}
      <div class="pr-chat-status">
        <PlanBadge />
      </div>
      {chat.pdfTooLarge && (
        <div class="pr-notice" title="Claude Code không gửi được file PDF lớn hơn khoảng 18 MB">
          {chat.docMode === "text" && chat.pagesTooLong ? (
            <>
              Bài báo nặng {formatMegabytes(chat.paperSize ?? 0)}, quá lớn để gửi nguyên file; bản kèm ảnh các trang lại vượt giới hạn độ dài, nên
              Claude chỉ đọc <b>phần chữ trích từ PDF</b> (không nhìn thấy hình vẽ).
            </>
          ) : (
            <>
              Bài báo nặng {formatMegabytes(chat.paperSize ?? 0)}, quá lớn để gửi nguyên file, nên Claude đọc <b>phần chữ trích từ PDF kèm ảnh chụp
              các trang</b> để xem hình vẽ, bảng, công thức. Lần hỏi đầu tiên phải chụp ảnh các trang nên chậm hơn một chút.
            </>
          )}
        </div>
      )}
      <div class="pr-chat-list" ref={listRef} onScroll={onScroll}>
        {!chat.loaded && <div class="pr-muted pr-pad">Đang tải…</div>}
        {chat.loaded && turns.length === 0 && (
          <div class="pr-empty">
            <p>
              Bấm <b>Tóm tắt bài báo</b> để Claude đọc toàn bộ bài và tóm tắt: bài giải quyết vấn đề gì, làm thế nào, đạt kết quả gì.
            </p>
            <p>
              Bôi đen một đoạn trong PDF để <b>giải thích</b>, <b>dịch</b> hoặc <b>giải thích công thức</b>. Chip <span class="pr-cite is-demo">tr. 3</span> trong
              câu trả lời đưa bạn tới đúng trang.
            </p>
            <div class="pr-quick">
              {QUICK_QUESTIONS.map((q) => (
                <button class="pr-chip-btn" disabled={chat.busy} onClick={() => void chat.send({ kind: "ask", question: q })}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn, i) => (
          <TurnView
            key={turn.id}
            turn={turn}
            isLast={i === turns.length - 1}
            liveStatus={chat.liveStatus}
            busy={chat.busy}
            onCite={onCite}
            onSaveAsNote={onSaveAsNote}
            onRetry={(t, mode) => void chat.retry(t, mode)}
            onOpenSettings={onOpenSettings}
          />
        ))}
        {chat.preparing && (
          <div class="pr-thinking">
            <Spinner /> Đang chụp ảnh các trang để Claude xem hình vẽ… {chat.preparing.done}/{chat.preparing.total}
          </div>
        )}
        {chat.error && (
          <div class="pr-error">
            {chat.error}{" "}
            <button class="link" onClick={() => chat.clearError()}>
              Đóng
            </button>
          </div>
        )}
      </div>
      <div class="pr-chat-input">
        {chat.draftSelection && (
          <div class="pr-draft">
            <span class="pr-draft-label">Hỏi về đoạn (tr. {chat.draftSelection.page}):</span>
            <span class="pr-draft-text">«{chat.draftSelection.text}»</span>
            <button class="pr-x" title="Bỏ đoạn này" aria-label="Bỏ đoạn này" onClick={() => chat.setDraftSelection(null)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
        {chat.attachment && (
          <div class="pr-draft">
            <span class="pr-draft-label">
              <Icon name="highlighter" size={14} /> {chat.attachment.label}
            </span>
            <button class="pr-x" title="Bỏ đính kèm" aria-label="Bỏ đính kèm" onClick={() => chat.setAttachment(null)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
        <div class="pr-input-row">
          <textarea
            ref={inputRef}
            class="pr-input"
            rows={2}
            placeholder={
              chat.attachment
                ? "Hỏi gì về các chú thích này? (để trống = giải thích và tóm tắt)"
                : chat.draftSelection
                  ? "Bạn muốn hỏi gì về đoạn này?"
                  : "Hỏi về bài báo… (Enter để gửi, Shift+Enter xuống dòng)"
            }
            value={text}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={onKeyDown}
          />
          <button class="btn is-primary pr-send" disabled={chat.busy || (!text.trim() && !chat.attachment)} onClick={submit} title="Gửi" aria-label="Gửi câu hỏi">
            <Icon name="send-horizontal" size={17} />
          </button>
        </div>
        <div class="pr-model-row">
          <ModelPicker disabled={chat.busy} showHint={!switchNote} />
          {switchNote && <span class="pr-model-note">{switchNote}</span>}
        </div>
      </div>
    </div>
  );
}

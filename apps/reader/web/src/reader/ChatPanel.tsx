import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import {
  type AnswerBlock,
  type ChatTurn,
  type DocMode,
  formatMegabytes,
  type Provider,
  providerName,
  sameModel,
  shortModelName,
} from "../../../shared/types.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import type { IconName } from "../icons.ts";
import { ModelPicker } from "../ModelPicker.tsx";
import { modelDisplayName } from "../models.tsx";
import { PlanBadge } from "../settings/ClaudeStatus.tsx";
import { appStatus, useStore, useSubscribe } from "../store.ts";
import { useTouchFirst } from "../touch.ts";
import { copyText, InlineConfirm, Spinner } from "../ui.tsx";
import type { ChatController, LiveStatus, RetryMode } from "./chat.ts";
import { turnTitle } from "./exportMarkdown.ts";
import { answerToMarkdown, decorateAnswer, renderAnswerHtml } from "./markdown.ts";

/** Dòng trạng thái khi đang chờ câu trả lời (Codex gửi cả câu trả lời một lần, nên thường dừng ở "đang suy nghĩ"). */
export function liveStatusText(status: NonNullable<LiveStatus>, provider: Provider): string {
  const name = providerName(provider);
  switch (status) {
    case "starting":
      return provider === "codex" ? t("Đang khởi động Codex…") : t("Đang khởi động Claude Code…");
    case "reading":
      return t("Đang gửi bài báo cho {name} (lần đầu có thể mất vài chục giây)…", { name });
    case "thinking":
      return t("{name} đang suy nghĩ…", { name });
    case "writing":
      return "";
  }
}

/** Lỗi do thiếu chương trình (Claude Code hay Codex): sửa trong Cài đặt, gửi lại ngay cũng vô ích. */
function isMissingProgram(kind: string): boolean {
  return kind === "claude-missing" || kind === "codex-missing";
}

const QUICK_QUESTIONS = [
  t("Đóng góp chính của bài là gì?"),
  t("Giải thích phương pháp đề xuất như cho người mới vào ngành."),
  t("Thí nghiệm dùng dataset, metric và baseline nào? Kết quả chính ra sao?"),
  t("Hạn chế của bài và hướng phát triển tiếp theo?"),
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
  return s < 60 ? t("{s} giây", { s }) : t("{m} phút {s} giây", { m: Math.floor(s / 60), s: s % 60 });
}

interface TurnViewProps {
  turn: ChatTurn;
  isLast: boolean;
  liveStatus: LiveStatus;
  /** Chương trình đang trả lời lượt đang chạy. */
  liveProvider: Provider;
  busy: boolean;
  onCite(page: number, citedText?: string): void;
  onSaveAsNote(turn: ChatTurn): void;
  onRetry(turn: ChatTurn, mode?: RetryMode): void;
  onOpenSettings(): void;
}

function TurnView({ turn, isLast, liveStatus, liveProvider, busy, onCite, onSaveAsNote, onRetry, onOpenSettings }: TurnViewProps) {
  const pending = turn.status === "pending";
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyText(answerToMarkdown(turn.answer, turn.docMode)))) return;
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
            <button class="pr-quote" type="button" title={t("Đến đoạn này")} onClick={() => onCite(turn.selection!.page, turn.selection!.text)}>
              «{turn.selection.text}»
            </button>
          )}
          {turn.kind === "ask" && turn.selection && <div class="pr-turn-question">{turn.question}</div>}
        </div>
      </div>
      <div class="pr-turn-a">
        {turn.answer.length > 0 && <AnswerView blocks={turn.answer} docMode={turn.docMode} onCite={onCite} />}
        {pending && isLast && liveStatus && liveStatusText(liveStatus, liveProvider) && (
          <div class="pr-thinking">
            <Spinner /> {liveStatusText(liveStatus, liveProvider)}
          </div>
        )}
        {pending && isLast && !liveStatus && turn.answer.length === 0 && (
          <div class="pr-thinking">
            <Spinner /> {t("Đang chờ…")}
          </div>
        )}
        {turn.status === "cancelled" && <div class="pr-muted">{t("Đã dừng.")}</div>}
        {turn.error && turn.error.kind !== "cancelled" && (
          <div class="pr-error">
            <div>{turn.error.message}</div>
            <div class="pr-error-actions">
              {turn.error.kind === "pdf" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn, "pages")}>
                  {t("Thử lại với chữ + ảnh các trang")}
                </button>
              )}
              {turn.error.kind === "too-long" && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn, "text")}>
                  {t("Thử lại chỉ với phần chữ")}
                </button>
              )}
              {(isMissingProgram(turn.error.kind) || turn.error.kind === "auth" || turn.error.kind === "limit") && (
                <button class="btn is-small" onClick={onOpenSettings}>
                  {t("Mở cài đặt")}
                </button>
              )}
              {!isMissingProgram(turn.error.kind) && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn)}>
                  <Icon name="rotate-ccw" size={14} /> {t("Thử lại")}
                </button>
              )}
            </div>
          </div>
        )}
        {!pending && turn.answer.length > 0 && (
          <div class="pr-turn-footer">
            <button class="link" onClick={() => onSaveAsNote(turn)} title={t("Lưu câu trả lời thành chú thích trên trang PDF")}>
              <Icon name="notebook-pen" size={14} /> {t("Lưu vào ghi chú")}
            </button>
            <button class="link" onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? t("Đã chép") : t("Sao chép")}
            </button>
            <span class="pr-meta">
              {[
                shortModelName(turn.model),
                formatDuration(turn.durationMs),
                turn.usage?.cacheReadTokens ? t("đọc lại từ cache") : "",
                turn.docMode === "text" ? t("chế độ văn bản") : turn.docMode === "pages" ? t("chữ + ảnh trang") : "",
                turn.stopReason === "max_tokens" ? t("bị cắt vì quá dài") : "",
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
 * Đổi model giữa cuộc trò chuyện: model mới phải đọc lại cả bài (bộ nhớ đệm tính riêng từng model);
 * đổi giữa Claude và Codex thì bên mới mở phiên mới, đọc lại bài kèm lịch sử hỏi đáp.
 * Trả về câu nhắc, hoặc null nếu không cần.
 */
function modelSwitchNote(chat: ChatController, selected: string): string | null {
  const next = chat.nextProvider(selected);
  // Model mặc định: gọi theo bên sẽ trả lời (máy chỉ có Codex thì mặc định là Codex).
  const name = selected ? modelDisplayName(selected) : providerName(next);
  if (chat.switchesProvider(selected)) {
    const from = providerName(chat.sessionProvider!);
    return t("Lượt tới {name} phải đọc lại cả bài kèm lịch sử hỏi đáp, vì {from} và {next} không dùng chung phiên.", { name, from, next: providerName(next) });
  }
  if (!selected) return null;
  const last = [...chat.turns].reverse().find((turn) => turn.status === "done" && turn.model);
  if (!last || sameModel(last.model, selected)) return null;
  const note = t("Lượt tới {name} phải đọc lại cả bài, vì mỗi model có bộ nhớ đệm riêng.", { name });
  return selected.includes("haiku") ? `${note} ${t("Với Haiku việc này vẫn rẻ.")}` : note;
}

/** Bài báo được đưa cho AI thế nào, khi khác cách thường (gửi nguyên file PDF cho Claude). */
function DocNotice({ chat, provider }: { chat: ChatController; provider: Provider }) {
  const size = formatMegabytes(chat.paperSize ?? 0);
  if (provider === "codex") {
    if (chat.sessionProvider === "codex") {
      if (chat.docMode !== "text") return null;
      return (
        <div class="pr-notice">
          {chat.pagesTooLong
            ? rich(t("Codex chỉ đọc <b>phần chữ trích từ PDF</b> (không nhìn thấy hình vẽ), vì bản kèm ảnh các trang vượt giới hạn độ dài."))
            : rich(t("Codex chỉ đọc <b>phần chữ trích từ PDF</b> (không nhìn thấy hình vẽ), vì không chụp được ảnh các trang."))}
        </div>
      );
    }
    // Lượt mở phiên đang chạy: đã có dòng tiến độ chụp ảnh các trang.
    if (chat.busy) return null;
    return (
      <div class="pr-notice" title={t("Codex không đọc thẳng file PDF")}>
        {chat.pagesTooLong
          ? rich(t("Codex không đọc thẳng file PDF; bản kèm ảnh các trang từng vượt giới hạn độ dài, nên lượt tới app chỉ gửi <b>phần chữ trích từ PDF</b>."))
          : rich(
              t(
                "Codex không đọc thẳng file PDF, nên lượt tới app gửi <b>phần chữ trích từ PDF kèm ảnh chụp các trang</b> để Codex xem hình vẽ, bảng, công thức. Lần đầu phải chụp ảnh các trang nên chậm hơn một chút.",
              ),
            )}
      </div>
    );
  }
  if (!chat.pdfTooLarge) return null;
  return (
    <div class="pr-notice" title={t("Claude Code không gửi được file PDF lớn hơn khoảng 18 MB")}>
      {chat.docMode === "text" && chat.pagesTooLong
        ? rich(
            t(
              "Bài báo nặng {size}, quá lớn để gửi nguyên file; bản kèm ảnh các trang lại vượt giới hạn độ dài, nên Claude chỉ đọc <b>phần chữ trích từ PDF</b> (không nhìn thấy hình vẽ).",
              { size },
            ),
          )
        : rich(
            t(
              "Bài báo nặng {size}, quá lớn để gửi nguyên file, nên Claude đọc <b>phần chữ trích từ PDF kèm ảnh chụp các trang</b> để xem hình vẽ, bảng, công thức. Lần hỏi đầu tiên phải chụp ảnh các trang nên chậm hơn một chút.",
              { size },
            ),
          )}
    </div>
  );
}

export function ChatPanel({ chat, onCite, onSaveAsNote, onOpenSettings }: ChatPanelProps) {
  useSubscribe(chat);
  const status = useStore(appStatus);
  const remote = status?.remote === true;
  // Bàn phím ảo của iPad không có Shift+Enter: bỏ phần hướng dẫn phím.
  const touch = useTouchFirst();
  const model = status?.settings.model ?? "";
  const switchNote = modelSwitchNote(chat, model);
  // Bên sẽ trả lời: lượt đang chạy, hoặc lượt tới theo model đang chọn.
  const provider = chat.liveProvider ?? chat.nextProvider(model);
  const name = providerName(provider);
  const [text, setText] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const turns = chat.turns;
  const hasSummary = turns.some((turn) => turn.kind === "summary" && turn.status === "done");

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
          <Icon name="file-text" size={16} /> {hasSummary ? t("Tóm tắt lại") : t("Tóm tắt bài báo")}
        </button>
        <button class="btn" disabled={chat.busy || turns.length === 0} onClick={() => setConfirmReset(true)} title={t("Xóa lịch sử hỏi đáp của bài này, bắt đầu lại")}>
          <Icon name="square-pen" size={16} /> {t("Cuộc trò chuyện mới")}
        </button>
        {chat.busy && (
          <button class="btn is-danger" onClick={() => void chat.cancel()}>
            <Icon name="square" size={13} /> {t("Dừng")}
          </button>
        )}
      </div>
      {confirmReset && (
        <div class="pr-chat-confirm">
          <InlineConfirm
            message={t("Xóa lịch sử hỏi đáp của bài này và bắt đầu cuộc trò chuyện mới? Chú thích và đồ thị vẫn giữ.")}
            confirmLabel={t("Bắt đầu lại")}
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
      {chat.loaded && <DocNotice chat={chat} provider={provider} />}
      <div class="pr-chat-list" ref={listRef} onScroll={onScroll}>
        {!chat.loaded && <div class="pr-muted pr-pad">{t("Đang tải…")}</div>}
        {chat.loaded && turns.length === 0 && (
          <div class="pr-empty">
            <p>{rich(t("Bấm <b>Tóm tắt bài báo</b> để {name} đọc toàn bộ bài và tóm tắt: bài giải quyết vấn đề gì, làm thế nào, đạt kết quả gì.", { name }))}</p>
            <p>
              {rich(
                t(
                  "Bôi đen một đoạn trong PDF để <b>giải thích</b>, <b>dịch</b> hoặc <b>giải thích công thức</b>. Chip <cite>tr. 3</cite> trong câu trả lời đưa bạn tới đúng trang.",
                ),
                { cite: (c) => <span class="pr-cite is-demo">{c}</span> },
              )}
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
            liveProvider={provider}
            busy={chat.busy}
            onCite={onCite}
            onSaveAsNote={onSaveAsNote}
            onRetry={(target, mode) => void chat.retry(target, mode)}
            onOpenSettings={onOpenSettings}
          />
        ))}
        {chat.preparing && (
          <div class="pr-thinking">
            <Spinner /> {t("Đang chụp ảnh các trang để {name} xem hình vẽ… {done}/{total}", { name, done: chat.preparing.done, total: chat.preparing.total })}
            {remote && ` ${t("(trên iPad ảnh nhỏ hơn một chút để gửi lên máy tính nhanh hơn)")}`}
          </div>
        )}
        {chat.error && (
          <div class="pr-error">
            {chat.error}{" "}
            <button class="link" onClick={() => chat.clearError()}>
              {t("Đóng")}
            </button>
          </div>
        )}
      </div>
      <div class="pr-chat-input">
        {chat.draftSelection && (
          <div class="pr-draft">
            <span class="pr-draft-label">{t("Hỏi về đoạn (tr. {page}):", { page: chat.draftSelection.page })}</span>
            <span class="pr-draft-text">«{chat.draftSelection.text}»</span>
            <button class="pr-x" title={t("Bỏ đoạn này")} aria-label={t("Bỏ đoạn này")} onClick={() => chat.setDraftSelection(null)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
        {chat.attachment && (
          <div class="pr-draft">
            <span class="pr-draft-label">
              <Icon name="highlighter" size={14} /> {chat.attachment.label}
            </span>
            <button class="pr-x" title={t("Bỏ đính kèm")} aria-label={t("Bỏ đính kèm")} onClick={() => chat.setAttachment(null)}>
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
                ? t("Hỏi gì về các chú thích này? (để trống = giải thích và tóm tắt)")
                : chat.draftSelection
                  ? t("Bạn muốn hỏi gì về đoạn này?")
                  : touch
                    ? t("Hỏi về bài báo…")
                    : t("Hỏi về bài báo… (Enter để gửi, Shift+Enter xuống dòng)")
            }
            value={text}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={onKeyDown}
          />
          <button class="btn is-primary pr-send" disabled={chat.busy || (!text.trim() && !chat.attachment)} onClick={submit} title={t("Gửi")} aria-label={t("Gửi câu hỏi")}>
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

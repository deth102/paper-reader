/*
 * Khung "Hỏi" ở màn hình Đồ thị: hỏi AI (Claude hoặc Codex) về các bài trong phạm vi đang chọn (một thư mục, bài chưa xếp,
 * hay cả thư viện). Mỗi phạm vi là một cuộc trò chuyện riêng. App tìm ghi chú liên quan ngay trên máy
 * và chỉ gửi phần đó (không gửi lại PDF), nên tốn rất ít hạn mức.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { dateLocale, t } from "../../../shared/i18n.ts";
import { referencedPaperIds } from "../../../shared/paperRefs.ts";
import { type LibraryContextPreview, type LibraryScope, type LibraryTurn, type Provider, providerName, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { ModelPicker } from "../ModelPicker.tsx";
import type { LiveStatus } from "../reader/chat.ts";
import { answerToMarkdown, decoratePaperRefs, renderAnswerHtml } from "../reader/markdown.ts";
import { appStatus, useStore, useSubscribe } from "../store.ts";
import { useTouchFirst } from "../touch.ts";
import { copyText, EmptyState, InlineConfirm, Spinner } from "../ui.tsx";
import { openPaper, openSettings } from "../workspace.ts";
import { LibraryChatController } from "./libraryChat.ts";
import { library, scopeLabel } from "./libraryStore.ts";

function statusText(status: NonNullable<LiveStatus>, provider: Provider): string {
  const name = providerName(provider);
  switch (status) {
    case "starting":
      return provider === "codex" ? t("Đang khởi động Codex…") : t("Đang khởi động Claude Code…");
    case "reading":
      return t("Đang gửi ghi chú cho {name}…", { name });
    case "thinking":
      return t("{name} đang suy nghĩ…", { name });
    case "writing":
      return "";
  }
}

/** Cuộc trò chuyện dài hơn mức này thì nhắc bắt đầu cuộc mới (mỗi lượt AI đọc lại cả cuộc trò chuyện). */
const LONG_CONVERSATION = 12;

function quickQuestions(scope: LibraryScope): string[] {
  const all = scope.kind === "all";
  return [
    all ? t("Các bài tôi đã đọc giải quyết những vấn đề gì, bằng phương pháp nào?") : t("Các bài ở đây giải quyết những vấn đề gì, bằng phương pháp nào?"),
    t("So sánh phương pháp và kết quả của các bài cùng chủ đề."),
    t("Những dataset và metric nào được dùng nhiều nhất?"),
    all ? t("Từ các bài tôi đã đọc, còn những khoảng trống nghiên cứu nào?") : t("Từ các bài ở đây, còn những khoảng trống nghiên cứu nào?"),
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
  return t("~{n} token", { n: Math.max(100, Math.round(chars / 3.5 / 100) * 100).toLocaleString(dateLocale()) });
}

function formatDuration(ms?: number): string {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? t("{s} giây", { s }) : t("{m} phút {s} giây", { m: Math.floor(s / 60), s: s % 60 });
}

/** Dòng nhỏ dưới câu hỏi: ghi chú nào đã được gửi kèm. */
function contextLine(turn: LibraryTurn): string {
  if (turn.status === "pending" && !turn.papers.length && !turn.contextChars) return t("Đang tìm ghi chú liên quan…");
  if (turn.fallback) return t("Câu hỏi chung: gửi phần chính trong ghi chú của {n} bài mở gần đây ({tokens})", { n: turn.papers.length, tokens: tokens(turn.contextChars ?? 0) });
  if (turn.contextChars) return t("Gửi kèm ghi chú của {n} bài ({tokens}), không gửi PDF", { n: turn.papers.length, tokens: tokens(turn.contextChars) });
  if (turn.papers.length) return t("Dùng lại ghi chú đã gửi trong cuộc trò chuyện");
  return t("Không có ghi chú liên quan");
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
  /** Chương trình đang trả lời lượt đang chạy. */
  liveProvider: Provider;
  busy: boolean;
  titles: ReadonlyMap<string, string>;
  onRetry(question: string): void;
}

function TurnView({ turn, isLast, liveStatus, liveProvider, busy, titles, onRetry }: TurnViewProps) {
  const pending = turn.status === "pending";
  const [copied, setCopied] = useState(false);
  const status = liveStatus ? statusText(liveStatus, liveProvider) : "";
  const missingProgram = turn.error?.kind === "claude-missing" || turn.error?.kind === "codex-missing";
  const text = turn.answer.map((b) => b.text).join("");
  const cited = referencedPaperIds(text, (id) => titles.has(id));
  const related = [
    ...cited.map((id) => ({ id, title: titles.get(id) ?? id, cited: true })),
    ...turn.papers.filter((p) => !cited.includes(p.id)).map((p) => ({ id: p.id, title: titles.get(p.id) ?? p.title, cited: false })),
  ];
  const copy = async () => {
    if (!(await copyText(answerToMarkdown(turn.answer)))) return;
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
        {pending && isLast && (liveStatus ? status : turn.answer.length === 0) && (
          <div class="pr-thinking">
            <Spinner /> {liveStatus ? status : t("Đang chờ…")}
          </div>
        )}
        {turn.status === "cancelled" && <div class="pr-muted">{t("Đã dừng.")}</div>}
        {turn.error && turn.error.kind !== "cancelled" && (
          <div class="pr-error">
            <div>{turn.error.message}</div>
            <div class="pr-error-actions">
              {(missingProgram || turn.error.kind === "auth" || turn.error.kind === "limit") && (
                <button class="btn is-small" onClick={openSettings}>
                  {t("Mở cài đặt")}
                </button>
              )}
              {!missingProgram && (
                <button class="btn is-small" disabled={busy} onClick={() => onRetry(turn.question ?? "")}>
                  <Icon name="rotate-ccw" size={14} /> {t("Thử lại")}
                </button>
              )}
            </div>
          </div>
        )}
        {!pending && turn.answer.length > 0 && (
          <>
            {related.length > 0 && (
              <div class="ask-related">
                <div class="ask-related-title">{t("Bài liên quan")}</div>
                {related.map((p) => (
                  <div key={p.id} class="ask-related-row">
                    <button class="link ask-related-open" title={t("Mở bài")} onClick={() => openPaper(p.id, { title: p.title })}>
                      <Icon name="file-text" size={14} />
                      <span>{p.title}</span>
                    </button>
                    {p.cited && <span class="tag">{t("được nhắc tới")}</span>}
                    <button
                      class="link ask-related-ask"
                      title={t("Mở bài và điền sẵn câu hỏi này: AI đọc cả bài để trả lời chi tiết hơn")}
                      onClick={() => openPaper(p.id, { ask: turn.question, title: p.title })}
                    >
                      {t("Hỏi sâu trong bài này")}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div class="pr-turn-footer">
              <button class="link" onClick={() => void copy()}>
                <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? t("Đã chép") : t("Sao chép")}
              </button>
              <span class="pr-meta">
                {[shortModelName(turn.model), formatDuration(turn.durationMs), turn.usage?.cacheReadTokens ? t("đọc lại từ cache") : "", turn.stopReason === "max_tokens" ? t("bị cắt vì quá dài") : ""]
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
function PreviewLine({ preview, titles, name }: { preview: LibraryContextPreview | null; titles: ReadonlyMap<string, string>; name: string }) {
  if (!preview) return null;
  const names = preview.papers.map((p) => titles.get(p.id) ?? p.title);
  const list = names.length > 3 ? t("{names} và {n} bài khác", { names: names.slice(0, 3).join(", "), n: names.length - 3 }) : names.join(", ");
  let text: string;
  if (preview.fallback) text = t("Câu hỏi chung: sẽ gửi phần chính trong ghi chú của {n} bài mở gần đây ({tokens}).", { n: names.length, tokens: tokens(preview.chars) });
  else if (names.length && preview.chars) text = t("Sẽ gửi kèm ghi chú của: {list} ({tokens}).", { list, tokens: tokens(preview.chars) });
  else if (names.length) text = t("Ghi chú của {list} đã có trong cuộc trò chuyện: không gửi lại.", { list });
  else if (preview.followUp) text = t("Không thấy ghi chú mới liên quan: {name} dùng ghi chú đã gửi trong cuộc trò chuyện.", { name });
  else text = t("Không thấy ghi chú liên quan.");
  return (
    <div class="ask-preview" title={t("App tìm ghi chú liên quan ngay trên máy (không tốn token)")}>
      <Icon name="scan-search" size={13} /> {text}
    </div>
  );
}

export function AskPanel({ scope }: { scope: LibraryScope }) {
  const chat = useMemo(() => controllerFor(scope), [scopeKey(scope)]);
  useSubscribe(chat);
  const { info } = useStore(library);
  const model = useStore(appStatus)?.settings.model ?? "";
  const touch = useTouchFirst();
  // Bên sẽ trả lời: lượt đang chạy, hoặc lượt tới theo model đang chọn.
  const provider = chat.liveProvider ?? chat.nextProvider(model);
  const name = providerName(provider);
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

  // Xem trước ghi chú sẽ gửi (tìm trên máy, không gọi AI). Đổi model sang bên kia thì phiên mới phải nhận lại đủ ghi chú.
  useEffect(() => {
    const question = text.trim();
    if (!question || chat.busy) {
      setPreview(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.libraryPreview(chat.scope, question, model, controller.signal).then(setPreview, () => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, chat, chat.busy, turns.length, model]);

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
          <div class="ask-scope-name">{t("Hỏi các bài: {name}", { name: scopeLabel(scope) })}</div>
          {stats && (
            <div class="ask-stats">{t("{notes}/{n} bài có ghi chú · {graphs} có đồ thị", { notes: stats.withNotes, n: stats.papers, graphs: stats.withGraph })}</div>
          )}
        </div>
        {chat.busy ? (
          <button class="btn is-small is-danger" onClick={() => void chat.cancel()}>
            <Icon name="square" size={13} /> {t("Dừng")}
          </button>
        ) : (
          <button
            class="icon-btn"
            disabled={turns.length === 0}
            title={t("Cuộc trò chuyện mới")}
            aria-label={t("Cuộc trò chuyện mới")}
            onClick={() => setConfirmReset(true)}
          >
            <Icon name="square-pen" size={16} />
          </button>
        )}
      </div>
      {confirmReset && (
        <InlineConfirm
          message={t("Xóa lịch sử hỏi đáp ở đây và bắt đầu cuộc trò chuyện mới?")}
          confirmLabel={t("Bắt đầu lại")}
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
            <Spinner label={t("Đang tải")} />
          </div>
        )}
        {chat.loaded && turns.length === 0 && (
          <div class="ask-empty">
            {empty ? (
              <EmptyState icon="inbox" title={t("Chưa có bài nào ở đây")} compact>
                {t("Chọn thư mục khác ở cột bên trái, hoặc thêm bài vào thư mục này ở tab Thư viện.")}
              </EmptyState>
            ) : (
              <>
                <p>
                  {rich(
                    t(
                      "{name} trả lời từ <b>đồ thị</b> và <b>ghi chú đã lưu</b> (tóm tắt, hỏi đáp, đoạn đánh dấu) của các bài ở đây. App tự tìm ghi chú liên quan và chỉ gửi phần đó, <b>không gửi lại PDF</b>. Chip tên bài trong câu trả lời mở đúng bài.",
                      { name },
                    ),
                  )}
                </p>
                {noNotes && <div class="notice">{t("Các bài ở đây chưa có ghi chú. Hãy mở vài bài, tóm tắt hoặc hỏi AI vài câu, rồi quay lại.")}</div>}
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
        {turns.length >= LONG_CONVERSATION && (
          <div class="notice">{t("Cuộc trò chuyện đã dài: mỗi câu hỏi {name} đọc lại toàn bộ. Bắt đầu cuộc mới để tiết kiệm hạn mức.", { name })}</div>
        )}
        {turns.map((turn, i) => (
          <TurnView key={turn.id} turn={turn} isLast={i === turns.length - 1} liveStatus={chat.liveStatus} liveProvider={provider} busy={chat.busy} titles={titles} onRetry={ask} />
        ))}
        {chat.error && (
          <div class="pr-error">
            {chat.error}{" "}
            <button class="link" onClick={() => chat.clearError()}>
              {t("Đóng")}
            </button>
          </div>
        )}
      </div>
      <div class="ask-input">
        {/* Dòng xem trước nằm trên ô nhập: hiện ra thì danh sách tin nhắn co lại, ô nhập không nhảy. */}
        <PreviewLine preview={preview} titles={titles} name={name} />
        <div class="pr-input-row">
          <textarea
            ref={inputRef}
            class="pr-input"
            rows={2}
            placeholder={touch ? t("Hỏi về các bài ở đây…") : t("Hỏi về các bài ở đây… (Enter để gửi)")}
            aria-label={t("Câu hỏi về các bài")}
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
          <button class="btn is-primary pr-send" disabled={chat.busy || !text.trim()} onClick={submit} title={t("Gửi")} aria-label={t("Gửi câu hỏi")}>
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

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { t } from "../../../shared/i18n.ts";
import { type Annotation, type AnnotationColor, COLOR_ORDER, COLORS, type ExplainMode } from "../../../shared/types.ts";
import { Icon } from "../Icon.tsx";
import { clamp } from "../util.ts";
import { describeAnnotation } from "./annotations.ts";
import type { Anchor } from "./overlay.ts";
import type { PageSelection } from "./selection.ts";

/**
 * Khung nổi đặt ngay dưới một điểm trên màn hình, tự né mép cửa sổ. Không đủ chỗ bên dưới thì
 * lật lên trên `anchor.flipY` (mặc định chính điểm đó).
 */
function Floating({ anchor, children, className, onClose }: { anchor: Anchor; children: ComponentChildren; className: string; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: anchor.x, top: anchor.y + 12 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let top = anchor.y + 14;
    if (top + height > window.innerHeight - 8) top = (anchor.flipY ?? anchor.y) - height - 14;
    setPos({ left: clamp(anchor.x - width / 2, 8, window.innerWidth - width - 8), top: clamp(top, 8, window.innerHeight - height - 8) });
  }, [anchor.x, anchor.y, anchor.flipY]);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // Đăng ký sau một nhịp để cú bấm vừa mở popup không đóng nó ngay.
    const timer = setTimeout(() => {
      document.addEventListener("pointerdown", onDown, true);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div ref={ref} class={`pr-floating ${className}`} style={{ left: `${pos.left}px`, top: `${pos.top}px` }}>
      {children}
    </div>
  );
}

function ColorDots({ value, onPick, title }: { value?: AnnotationColor; onPick(c: AnnotationColor): void; title?: string }) {
  return (
    <div class="pr-dots">
      {COLOR_ORDER.map((c) => (
        <button
          key={c}
          class={`pr-color-dot${value === c ? " is-active" : ""}`}
          style={{ background: COLORS[c].hex }}
          title={`${title ?? t("Bôi màu")} ${COLORS[c].label.toLowerCase()}`}
          aria-label={`${title ?? t("Bôi màu")} ${COLORS[c].label.toLowerCase()}`}
          aria-pressed={value === c}
          onClick={() => onPick(c)}
        />
      ))}
    </div>
  );
}

interface SelectionPopupProps {
  anchor: Anchor;
  selections: PageSelection[];
  onHighlight(color: AnnotationColor, withNote: boolean): void;
  onExplain(mode: ExplainMode): void;
  onAsk(): void;
  onCopy(): void;
  onClose(): void;
  color: AnnotationColor;
}

export function SelectionPopup({ anchor, onHighlight, onExplain, onAsk, onCopy, onClose, color }: SelectionPopupProps) {
  return (
    <Floating anchor={anchor} className="pr-selpop" onClose={onClose}>
      <div class="pr-selpop-row">
        <ColorDots onPick={(c) => onHighlight(c, false)} />
        <button class="pr-pop-btn" title={t("Bôi màu và viết ghi chú")} onClick={() => onHighlight(color, true)}>
          <Icon name="sticky-note" size={15} /> {t("Ghi chú")}
        </button>
        <button class="pr-pop-btn is-icon" title={t("Sao chép")} aria-label={t("Sao chép")} onClick={onCopy}>
          <Icon name="copy" size={15} />
        </button>
      </div>
      <div class="pr-selpop-row">
        <span class="pr-ai-label">
          <Icon name="sparkles" size={14} /> AI
        </span>
        <button class="pr-pop-btn" onClick={() => onExplain("explain")}>
          <Icon name="lightbulb" size={15} /> {t("Giải thích")}
        </button>
        <button class="pr-pop-btn" onClick={() => onExplain("translate-explain")}>
          <Icon name="languages" size={15} /> {t("Dịch & giải thích")}
        </button>
        <button class="pr-pop-btn" onClick={() => onExplain("math")}>
          <Icon name="sigma" size={15} /> {t("Công thức")}
        </button>
        <button class="pr-pop-btn" onClick={onAsk}>
          <Icon name="message-circle-question-mark" size={15} /> {t("Hỏi…")}
        </button>
      </div>
    </Floating>
  );
}

interface AnnotationPopoverProps {
  anchor: Anchor;
  annotation: Annotation;
  autoFocus: boolean;
  onChange(patch: Record<string, unknown>): void;
  onDelete(): void;
  onAskAi(): void;
  onEditText(): void;
  onClose(): void;
}

export function AnnotationPopover({ anchor, annotation: a, autoFocus, onChange, onDelete, onAskAi, onEditText, onClose }: AnnotationPopoverProps) {
  const [note, setNote] = useState(a.note);
  const noteRef = useRef(note);
  noteRef.current = note;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Focus ngay khi khung hiện ra (trước khi vẽ), để không mất phím nào người dùng gõ ngay sau cú bấm.
  useLayoutEffect(() => {
    if (autoFocus) textareaRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  // Lưu ghi chú khi đóng popup.
  useEffect(
    () => () => {
      if (noteRef.current !== a.note) onChange({ note: noteRef.current });
    },
    [a.id],
  );
  return (
    <Floating anchor={anchor} className="pr-annpop" onClose={onClose}>
      <div class="pr-annpop-head">
        <span>
          {describeAnnotation(a)} · {t("tr. {page}", { page: a.page })}
        </span>
        <button class="icon-btn is-small is-danger" title={t("Xóa (Delete)")} aria-label={t("Xóa chú thích")} onClick={onDelete}>
          <Icon name="trash" size={15} />
        </button>
      </div>
      <ColorDots value={a.color} title={t("Đổi sang màu")} onPick={(c) => onChange({ color: c })} />
      {a.type === "highlight" && <div class="pr-annpop-text">«{a.text.length > 280 ? `${a.text.slice(0, 280)}…` : a.text}»</div>}
      {a.type === "textbox" && (
        <div class="pr-annpop-row">
          <button class="pr-pop-btn" onClick={onEditText}>
            <Icon name="pencil" size={15} /> {t("Sửa chữ")}
          </button>
          <button class="pr-pop-btn is-icon" title={t("Chữ nhỏ hơn")} aria-label={t("Chữ nhỏ hơn")} onClick={() => onChange({ fontSize: Math.max(6, a.fontSize - 1) })}>
            <Icon name="a-arrow-down" size={16} />
          </button>
          <button class="pr-pop-btn is-icon" title={t("Chữ to hơn")} aria-label={t("Chữ to hơn")} onClick={() => onChange({ fontSize: Math.min(36, a.fontSize + 1) })}>
            <Icon name="a-arrow-up" size={16} />
          </button>
          <button class="pr-pop-btn is-icon" title={t("Ô chữ hẹp hơn")} aria-label={t("Ô chữ hẹp hơn")} onClick={() => onChange({ w: Math.max(0.08, a.w - 0.04) })}>
            <Icon name="chevrons-right-left" size={16} />
          </button>
          <button class="pr-pop-btn is-icon" title={t("Ô chữ rộng hơn")} aria-label={t("Ô chữ rộng hơn")} onClick={() => onChange({ w: Math.min(1 - a.x, a.w + 0.04) })}>
            <Icon name="chevrons-left-right" size={16} />
          </button>
        </div>
      )}
      <textarea
        ref={textareaRef}
        class="pr-annpop-note"
        rows={a.type === "note" ? 6 : 3}
        placeholder={a.type === "note" ? t("Nội dung ghi chú…") : t("Thêm ghi chú…")}
        value={note}
        onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
        onBlur={() => {
          if (note !== a.note) onChange({ note });
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
        }}
      />
      {a.type === "highlight" && (
        <div class="pr-annpop-row">
          <button class="pr-pop-btn" onClick={onAskAi}>
            <Icon name="sparkles" size={15} /> {t("Hỏi AI về đoạn này")}
          </button>
        </div>
      )}
    </Floating>
  );
}

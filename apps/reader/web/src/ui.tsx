/*
 * Thành phần giao diện dùng chung: menu, xác nhận tại chỗ, màn hình trống, cờ thư mục.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../../shared/i18n.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";

// ---------- Cờ màu của thư mục ----------

export function Flag({ color, small, faded }: { color: string; small?: boolean; faded?: boolean }) {
  return <span class={`flag${small ? " is-small" : ""}${faded ? " is-faded" : ""}`} style={{ "--c": color }} aria-hidden="true" />;
}

export function Spinner({ label }: { label?: string }) {
  return <span class="spinner" role={label ? "status" : undefined} aria-label={label} />;
}

// ---------- Màn hình trống ----------

interface EmptyStateProps {
  icon: IconName;
  title: string;
  children?: ComponentChildren;
  actions?: ComponentChildren;
  compact?: boolean;
}

export function EmptyState({ icon, title, children, actions, compact }: EmptyStateProps) {
  return (
    <div class={`empty${compact ? " is-compact" : ""}`}>
      <div class="empty-icon">
        <Icon name={icon} size={compact ? 20 : 24} />
      </div>
      <div class="empty-title">{title}</div>
      {children && <div class="empty-body">{children}</div>}
      {actions && <div class="empty-actions">{actions}</div>}
    </div>
  );
}

// ---------- Xác nhận ngay tại chỗ (thay cho hộp confirm) ----------

interface InlineConfirmProps {
  message: ComponentChildren;
  confirmLabel: string;
  onConfirm(): void | Promise<void>;
  onCancel(): void;
  /** Nút xác nhận màu cảnh báo (xóa, gỡ...). */
  danger?: boolean;
}

export function InlineConfirm({ message, confirmLabel, onConfirm, onCancel, danger = true }: InlineConfirmProps) {
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Focus vào "Hủy" để lỡ bấm Enter cũng không xóa.
    cancelRef.current?.focus();
  }, []);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      class={`confirm${danger ? " is-danger" : ""}`}
      role="alertdialog"
      aria-live="polite"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div class="confirm-msg">{message}</div>
      <div class="confirm-actions">
        <button class="btn is-small" ref={cancelRef} disabled={busy} onClick={onCancel}>
          {t("Hủy")}
        </button>
        <button class={`btn is-small ${danger ? "is-danger-solid" : "is-primary"}`} disabled={busy} onClick={() => void confirm()}>
          {busy && <Spinner />}
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

// ---------- Menu ----------

/** Gợi ý là một phím tắt (F2, Enter, Delete…): ẩn khi dùng cảm ứng, vì iPad thường không có bàn phím. */
const KEY_HINT = /^(F\d{1,2}|Enter|Delete|Esc|Tab|(Ctrl|Shift|Alt)\+.+)$/;

export type MenuEntry =
  | {
      kind?: "item";
      label: string;
      icon?: IconName;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onSelect?: () => void;
      /** Mở danh sách con thay cho menu hiện tại (ví dụ "Chuyển tới thư mục"). */
      submenu?: { title: string; entries: MenuEntry[] };
    }
  | { kind: "separator" }
  | { kind: "swatches"; label: string; colors: readonly { value: string; label: string }[]; value?: string; onPick(color: string): void };

interface MenuProps {
  entries: MenuEntry[];
  onClose(): void;
  /** Canh menu theo mép phải (mặc định) hay mép trái của nút. */
  align?: "left" | "right";
  /** Vị trí cố định trên màn hình (menu chuột phải); bỏ trống thì đặt dưới nút. */
  at?: { x: number; y: number };
  label: string;
}

export function Menu({ entries, onClose, align = "right", at, label }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [stack, setStack] = useState<{ title: string; entries: MenuEntry[] }[]>([]);
  const current = stack.at(-1);
  const list = current?.entries ?? entries;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (at) {
      const { width, height } = el.getBoundingClientRect();
      setPos({ left: Math.min(at.x, window.innerWidth - width - 8), top: Math.min(at.y, window.innerHeight - height - 8) });
    }
    el.querySelector<HTMLElement>("[role=menuitem]:not([disabled]), .swatch")?.focus();
  }, [stack.length, at?.x, at?.y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const timer = setTimeout(() => document.addEventListener("pointerdown", onDown, true), 0);
    const onBlur = () => onClose();
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([disabled]), .swatch") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
      next?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (stack.length) setStack(stack.slice(0, -1));
      else onClose();
    } else if (e.key === "ArrowLeft" && stack.length) {
      e.preventDefault();
      setStack(stack.slice(0, -1));
    } else if (e.key === "Tab") {
      onClose();
    }
  };

  return (
    <div
      ref={ref}
      class={`menu${at ? " is-fixed" : ` is-${align}`}`}
      role="menu"
      aria-label={current?.title ?? label}
      style={at ? { left: `${pos?.left ?? at.x}px`, top: `${pos?.top ?? at.y}px` } : undefined}
      onKeyDown={onKeyDown}
    >
      {current && (
        <button class="menu-item is-back" role="menuitem" onClick={() => setStack(stack.slice(0, -1))}>
          <Icon name="chevron-left" size={15} />
          <span class="menu-label">{current.title}</span>
        </button>
      )}
      <div class="menu-scroll">
        {list.map((entry, i) => {
          if (entry.kind === "separator") return <div key={i} class="menu-sep" role="separator" />;
          if (entry.kind === "swatches") {
            return (
              <div key={i} class="menu-swatches" role="group" aria-label={entry.label}>
                <span class="menu-swatches-label">{entry.label}</span>
                <span class="menu-swatches-row">
                  {entry.colors.map((c) => (
                    <button
                      key={c.value}
                      class={`swatch${entry.value === c.value ? " is-active" : ""}`}
                      style={{ "--c": c.value }}
                      title={c.label}
                      aria-label={c.label}
                      aria-pressed={entry.value === c.value}
                      onClick={() => {
                        entry.onPick(c.value);
                        onClose();
                      }}
                    />
                  ))}
                </span>
              </div>
            );
          }
          return (
            <button
              key={i}
              class={`menu-item${entry.danger ? " is-danger" : ""}`}
              role="menuitem"
              disabled={entry.disabled}
              aria-haspopup={entry.submenu ? "menu" : undefined}
              onClick={() => {
                if (entry.submenu) {
                  setStack([...stack, entry.submenu]);
                  return;
                }
                onClose();
                entry.onSelect?.();
              }}
            >
              {entry.icon ? <Icon name={entry.icon} size={15} /> : <span class="menu-icon-space" />}
              <span class="menu-label">
                {entry.label}
                {entry.hint && <span class={KEY_HINT.test(entry.hint) ? "menu-hint is-key" : "menu-hint"}>{entry.hint}</span>}
              </span>
              {entry.checked && <Icon name="check" size={15} />}
              {entry.submenu && <Icon name="chevron-right" size={15} class="menu-chev" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Nút mở menu ("…" hay nút có chữ). */
export function MenuButton({
  entries,
  label,
  icon = "ellipsis",
  text,
  align = "right",
  class: className = "",
  disabled,
}: {
  entries: MenuEntry[] | (() => MenuEntry[]);
  label: string;
  icon?: IconName;
  text?: string;
  align?: "left" | "right";
  class?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  return (
    <span class="menu-wrap">
      <button
        ref={buttonRef}
        class={text ? `btn ${className}` : `icon-btn ${className}`}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Icon name={icon} size={16} />
        {text}
        {text && <Icon name="chevron-down" size={14} class="btn-chev" />}
      </button>
      {open && <Menu entries={typeof entries === "function" ? entries() : entries} onClose={close} align={align} label={label} />}
    </span>
  );
}

/** Chép chữ vào clipboard và báo bằng thông báo nhỏ. */
/**
 * Chép chữ vào bộ nhớ tạm. Trang mở qua http (iPad qua Tailscale) không có Clipboard API của trình duyệt,
 * nên khi đó dùng cách cũ: ô chữ tạm + execCommand("copy"), rồi trả lại vùng chữ đang chọn.
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Thử cách cũ bên dưới.
    }
  }
  const selection = document.getSelection();
  const saved = selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  if (saved && selection) {
    selection.removeAllRanges();
    selection.addRange(saved);
  }
  return ok;
}

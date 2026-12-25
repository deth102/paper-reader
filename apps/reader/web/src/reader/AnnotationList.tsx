import { Fragment } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import {
  ANNOTATION_TYPE_LABELS,
  type Annotation,
  type AnnotationColor,
  type AnnotationType,
  COLOR_ORDER,
  COLORS,
} from "../../../shared/types.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import type { IconName } from "../icons.ts";
import { showToast, useSubscribe } from "../store.ts";
import { EmptyState } from "../ui.tsx";
import { foldText } from "../util.ts";
import type { AnnotationStore } from "./annotations.ts";
import { renderNoteHtml } from "./markdown.ts";

const TYPE_ICONS: Record<AnnotationType, IconName> = { highlight: "highlighter", note: "sticky-note", textbox: "type", ink: "pen-line" };

function NoteHtml({ markdown }: { markdown: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderNoteHtml(markdown), [markdown]);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = html;
  }, [html]);
  return <div class="pr-note-html markdown" ref={ref} />;
}

interface ItemProps {
  a: Annotation;
  selected: boolean;
  store: AnnotationStore;
  onSelect(id: string): void;
}

function AnnotationItem({ a, selected, store, onSelect }: ItemProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(a.note);
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);
  const save = () => {
    setEditing(false);
    if (draft !== a.note) store.update(a.id, { note: draft });
  };
  const body = a.type === "highlight" ? a.text : a.type === "textbox" ? a.text : "";
  const long = a.note.length > 420;
  return (
    <div
      ref={ref}
      class={`pr-ann${selected ? " is-selected" : ""}`}
      style={{ "--c": COLORS[a.color]?.hex }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button, textarea, a")) return;
        onSelect(a.id);
      }}
    >
      <div class="pr-ann-head">
        <Icon name={TYPE_ICONS[a.type]} size={15} class="pr-ann-icon" />
        <span class="pr-ann-type">{t(ANNOTATION_TYPE_LABELS[a.type])}</span>
        {a.source === "ai" && <span class="tag">AI</span>}
        <span class="pr-ann-actions">
          <button
            class="icon-btn is-small"
            title={t("Sửa ghi chú")}
            aria-label={t("Sửa ghi chú")}
            onClick={() => {
              setDraft(a.note);
              setEditing(true);
            }}
          >
            <Icon name="pencil" size={14} />
          </button>
          <button
            class="icon-btn is-small is-danger"
            title={t("Xóa")}
            aria-label={t("Xóa chú thích")}
            onClick={() => {
              if (store.remove(a.id).length) showToast(t("Đã xóa chú thích."), { action: { label: t("Hoàn tác"), run: () => store.undoDelete() } });
            }}
          >
            <Icon name="trash" size={14} />
          </button>
        </span>
      </div>
      {body && <div class="pr-ann-text">{a.type === "highlight" ? `«${body}»` : body}</div>}
      {editing ? (
        <textarea
          class="pr-ann-editor"
          value={draft}
          rows={4}
          autoFocus
          placeholder={t("Viết ghi chú (hỗ trợ Markdown, công thức $...$)")}
          onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onBlur={save}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) (e.target as HTMLTextAreaElement).blur();
          }}
        />
      ) : (
        a.note.trim() && (
          <div class={`pr-ann-note${long && !expanded ? " is-clamped" : ""}`}>
            <NoteHtml markdown={a.note} />
            {long && (
              <button class="link" onClick={() => setExpanded(!expanded)}>
                {expanded ? t("Thu gọn") : t("Xem thêm")}
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}

interface AnnotationListProps {
  store: AnnotationStore;
  selectedId: string | null;
  onSelect(id: string): void;
  onAskAi(items: Annotation[], label: string): void;
}

export function AnnotationList({ store, selectedId, onSelect, onAskAi }: AnnotationListProps) {
  useSubscribe(store);
  const [colors, setColors] = useState<Set<AnnotationColor>>(new Set());
  const [type, setType] = useState<AnnotationType | "all">("all");
  const [query, setQuery] = useState("");

  const all = store.sorted();
  const filtered = useMemo(() => {
    const q = foldText(query.trim());
    return all.filter((a) => {
      if (colors.size && !colors.has(a.color)) return false;
      if (type !== "all" && a.type !== type) return false;
      if (q) {
        const hay = foldText(`${a.type === "highlight" || a.type === "textbox" ? a.text : ""} ${a.note}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [all, colors, type, query]);

  const toggleColor = (c: AnnotationColor) => {
    const next = new Set(colors);
    if (next.has(c)) next.delete(c);
    else next.add(c);
    setColors(next);
  };

  const usedColors = COLOR_ORDER.filter((c) => all.some((a) => a.color === c));
  const filterLabel = () => {
    const parts: string[] = [];
    if (type !== "all") parts.push(t(ANNOTATION_TYPE_LABELS[type]).toLowerCase());
    if (colors.size) parts.push(t("màu {colors}", { colors: [...colors].map((c) => t(COLORS[c].label).toLowerCase()).join(", ") }));
    const count = t("{n} chú thích", { n: filtered.length });
    return parts.length ? `${count} (${parts.join(", ")})` : count;
  };

  let lastPage = 0;
  return (
    <div class="pr-anns">
      <div class="pr-anns-filters">
        <input
          class="input pr-search"
          type="search"
          aria-label={t("Tìm trong chú thích")}
          placeholder={t("Tìm trong chú thích…")}
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <select class="select" aria-label={t("Lọc theo loại")} value={type} onChange={(e) => setType((e.target as HTMLSelectElement).value as AnnotationType | "all")}>
          <option value="all">{t("Tất cả loại")}</option>
          {(Object.keys(ANNOTATION_TYPE_LABELS) as AnnotationType[]).map((kind) => (
            <option key={kind} value={kind}>
              {t(ANNOTATION_TYPE_LABELS[kind])}
            </option>
          ))}
        </select>
      </div>
      {usedColors.length > 1 && (
        <div class="pr-color-filter">
          {usedColors.map((c) => (
            <button
              key={c}
              class={`pr-color-dot${colors.has(c) ? " is-active" : ""}`}
              style={{ background: COLORS[c].hex }}
              title={t("Lọc màu {color}", { color: t(COLORS[c].label).toLowerCase() })}
              aria-label={t("Lọc màu {color}", { color: t(COLORS[c].label).toLowerCase() })}
              aria-pressed={colors.has(c)}
              onClick={() => toggleColor(c)}
            />
          ))}
          {colors.size > 0 && (
            <button class="link" onClick={() => setColors(new Set())}>
              {t("Bỏ lọc")}
            </button>
          )}
        </div>
      )}
      {filtered.length > 0 && (
        <button class="btn pr-ask-ai" onClick={() => onAskAi(filtered, filterLabel())}>
          <Icon name="sparkles" size={15} /> {t("Hỏi AI về {what}", { what: filterLabel() })}
        </button>
      )}
      <div class="pr-anns-list">
        {all.length === 0 && (
          <EmptyState compact icon="highlighter" title={t("Chưa có chú thích nào")}>
            {rich(t("Bôi đen chữ rồi chọn màu để <b>bôi màu</b>, hoặc dùng các công cụ <b>Ghi chú</b>, <b>Ô chữ</b>, <b>Vẽ tay</b> trên thanh công cụ."))}
          </EmptyState>
        )}
        {all.length > 0 && filtered.length === 0 && (
          <EmptyState compact icon="search" title={t("Không có chú thích nào khớp bộ lọc")}>
            <button
              class="link"
              onClick={() => {
                setQuery("");
                setType("all");
                setColors(new Set());
              }}
            >
              {t("Bỏ hết bộ lọc")}
            </button>
          </EmptyState>
        )}
        {filtered.map((a) => {
          const header = a.page !== lastPage ? <div class="pr-page-sep">{t("Trang {page}", { page: a.page })}</div> : null;
          lastPage = a.page;
          return (
            <Fragment key={a.id}>
              {header}
              <AnnotationItem a={a} selected={a.id === selectedId} store={store} onSelect={onSelect} />
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

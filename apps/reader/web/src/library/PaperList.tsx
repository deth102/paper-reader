/*
 * Danh sách bài trong thư mục đang chọn: sắp xếp theo cột, chọn bằng chuột hay phím mũi tên,
 * bấm đúp (hay Enter) để mở bài trong tab mới, kéo bài thả vào thư mục khác để chuyển.
 * Cảm ứng (iPad): chạm hai lần để mở, nút "⋯" cuối dòng thay cho chuột phải
 * (menu có "Chuyển tới thư mục" thay cho kéo thả).
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { dateLocale, t, uiLanguage } from "../../../shared/i18n.ts";
import type { LibraryInfo, LibraryScope, PaperRecord } from "../../../shared/types.ts";
import { Icon } from "../Icon.tsx";
import { useStore } from "../store.ts";
import { Flag, Menu, Spinner } from "../ui.tsx";
import { PAPER_DRAG_TYPE } from "./actions.ts";
import { folderColor, folderColors, folderName } from "./libraryStore.ts";
import { paperMenuEntries, requestPreview } from "./paperMenu.ts";

export type SortKey = "title" | "folder" | "graph" | "recent";
interface SortState {
  key: SortKey;
  desc: boolean;
}

const SORT_KEY = "pr-sort";

function loadSort(): SortState {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_KEY) ?? "null") as SortState | null;
    if (raw && ["title", "folder", "graph", "recent"].includes(raw.key)) return { key: raw.key, desc: !!raw.desc };
  } catch {
    // Bỏ qua.
  }
  return { key: "recent", desc: true };
}

function recentOf(p: PaperRecord): string {
  return p.lastOpenedAt ?? p.addedAt;
}

/** "Hôm nay", "Hôm qua", "3 ngày trước", "12/11", "12/11/2023". */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date();
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(date)) / 86_400_000);
  if (days <= 0) return t("Hôm nay");
  if (days === 1) return t("Hôm qua");
  if (days < 7) return t("{n} ngày trước", { n: days });
  const sameYear = date.getFullYear() === today.getFullYear();
  if (uiLanguage() === "en") return date.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  return sameYear ? `${dd}/${mm}` : `${dd}/${mm}/${date.getFullYear()}`;
}

function graphRank(p: PaperRecord): number {
  if (p.graphJob === "running" || p.graphJob === "queued") return -1;
  return p.concepts ?? -2;
}

export function sortPapers(papers: readonly PaperRecord[], sort: SortState): PaperRecord[] {
  const dir = sort.desc ? -1 : 1;
  const byTitle = (a: PaperRecord, b: PaperRecord) => a.title.localeCompare(b.title, "vi", { sensitivity: "base", numeric: true });
  return [...papers].sort((a, b) => {
    let d = 0;
    if (sort.key === "title") d = byTitle(a, b);
    else if (sort.key === "folder") d = a.folder.localeCompare(b.folder, "vi", { sensitivity: "base", numeric: true });
    else if (sort.key === "graph") d = graphRank(a) - graphRank(b);
    else d = recentOf(a).localeCompare(recentOf(b));
    return d * dir || byTitle(a, b);
  });
}

export function GraphCell({ paper }: { paper: PaperRecord }) {
  if (paper.graphJob === "running") {
    return (
      <span class="g is-building">
        <Spinner /> {t("Đang dựng…")}
      </span>
    );
  }
  if (paper.graphJob === "queued") {
    return (
      <span class="g is-building">
        <Icon name="clock" size={15} /> {t("Đang chờ…")}
      </span>
    );
  }
  if (paper.graphJob === "error") {
    return (
      <span class="g is-error" title={t("Dựng đồ thị bị lỗi. Chọn bài và bấm “Thử lại” ở khung bên phải.")}>
        <Icon name="triangle-exclamation-point" size={15} /> {t("Lỗi")}
      </span>
    );
  }
  if (paper.concepts) {
    return (
      <span class="g is-ok">
        <Icon name="waypoints" size={15} /> {t("{n} khái niệm", { n: paper.concepts })}
      </span>
    );
  }
  return <span class="g is-none">{t("Chưa có")}</span>;
}

/** Dòng phụ dưới tên bài: tác giả và năm, hoặc nhắc tên đang lấy từ tên file. */
export function paperByline(p: PaperRecord): string {
  const parts = [p.authors, p.year].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return p.titleSource === "file" ? t("Tên lấy từ tên file, sẽ tự sửa khi AI đọc bài") : p.fileName;
}

interface PaperListProps {
  info: LibraryInfo;
  papers: PaperRecord[];
  scope: LibraryScope;
  selected: string | null;
  onSelect(id: string): void;
  onOpen(paper: PaperRecord): void;
  /** Có ô tìm kiếm đang lọc (để báo "không có bài nào khớp"). */
  query: string;
}

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "title", label: t("Tên bài") },
  { key: "folder", label: t("Thư mục") },
  { key: "graph", label: t("Đồ thị") },
  { key: "recent", label: t("Mở gần đây") },
];

export function PaperList({ info, papers, scope, selected, onSelect, onOpen, query }: PaperListProps) {
  useStore(folderColors);
  const [sort, setSort] = useState<SortState>(loadSort);
  const [menu, setMenu] = useState<{ paper: PaperRecord; x: number; y: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Loại con trỏ của lần chạm/bấm gần nhất, và lần chạm trước (để nhận "chạm hai lần"). */
  const pointerType = useRef("mouse");
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  const sorted = useMemo(() => sortPapers(papers, sort), [papers, sort]);

  useEffect(() => {
    localStorage.setItem(SORT_KEY, JSON.stringify(sort));
  }, [sort]);

  // Giữ bài đang chọn trong tầm nhìn khi chọn bằng phím.
  useEffect(() => {
    if (!selected) return;
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const toggleSort = (key: SortKey) => {
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === "recent" || key === "graph" }));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!sorted.length) return;
    const index = sorted.findIndex((p) => p.id === selected);
    const go = (i: number) => {
      e.preventDefault();
      onSelect(sorted[Math.max(0, Math.min(sorted.length - 1, i))]!.id);
    };
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 540) / 54) - 1);
    switch (e.key) {
      case "ArrowDown":
        return go(index < 0 ? 0 : index + 1);
      case "ArrowUp":
        return go(index < 0 ? 0 : index - 1);
      case "PageDown":
        return go(index + page);
      case "PageUp":
        return go(index - page);
      case "Home":
        return go(0);
      case "End":
        return go(sorted.length - 1);
      case "Enter": {
        const paper = sorted[index];
        if (paper) {
          e.preventDefault();
          onOpen(paper);
        }
        return;
      }
      case "F2":
      case "Delete": {
        const paper = sorted[index];
        if (paper) {
          e.preventDefault();
          requestPreview(paper.id, e.key === "F2" ? "rename" : "trash");
        }
        return;
      }
      case "F10":
      case "ContextMenu": {
        // Phím Menu hoặc Shift+F10: mở menu chuột phải của bài đang chọn (như ở cây thư mục).
        if (e.key === "F10" && !e.shiftKey) return;
        const paper = sorted[index];
        const row = paper && listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(paper.id)}"]`);
        if (paper && row) {
          e.preventDefault();
          const rect = row.getBoundingClientRect();
          setMenu({ paper, x: rect.left + 48, y: rect.bottom - 6 });
        }
      }
    }
  };

  const folderCell = (p: PaperRecord) => {
    if (!p.folder) return <span class="cell-folder is-unfiled">{t("Chưa xếp")}</span>;
    // Trong một thư mục: bài nằm ngay ở thư mục đó thì ghi tên thư mục, bài ở thư mục con thì ghi thư mục con.
    let label = folderName(p.folder);
    if (scope.kind === "folder" && p.folder.toLowerCase() !== scope.path.toLowerCase()) label = p.folder.slice(scope.path.length + 1).replaceAll("/", " › ");
    return (
      <span class="cell-folder" title={p.folder.replaceAll("/", " › ")}>
        <Flag color={folderColor(p.folder)} small />
        <span class="cell-folder-name">{label}</span>
      </span>
    );
  };

  return (
    <div class="table">
      <div class="tr th" role="presentation">
        {COLUMNS.map((c) => (
          <button
            key={c.key}
            class={`th-cell${sort.key === c.key ? " is-sorted" : ""}`}
            aria-label={t("Sắp xếp theo {column}", { column: c.label.toLowerCase() })}
            aria-pressed={sort.key === c.key}
            onClick={() => toggleSort(c.key)}
          >
            {c.label}
            {sort.key === c.key && <Icon name={sort.desc ? "arrow-down" : "arrow-up"} size={13} />}
          </button>
        ))}
      </div>
      <div
        class="table-body"
        ref={listRef}
        role="listbox"
        aria-label={t("Bài báo")}
        tabIndex={0}
        aria-activedescendant={selected ? `paper-row-${selected}` : undefined}
        onKeyDown={onKeyDown}
      >
        {sorted.map((p) => (
          <div
            key={p.id}
            id={`paper-row-${p.id}`}
            data-id={p.id}
            role="option"
            aria-selected={p.id === selected}
            class={`tr${p.id === selected ? " is-selected" : ""}`}
            draggable
            onDragStart={(e) => {
              if (!e.dataTransfer) return;
              e.dataTransfer.setData(PAPER_DRAG_TYPE, p.id);
              e.dataTransfer.setData("text/plain", p.title);
              e.dataTransfer.effectAllowed = "move";
              onSelect(p.id);
            }}
            onPointerDown={(e) => {
              pointerType.current = e.pointerType;
            }}
            onClick={() => {
              onSelect(p.id);
              listRef.current?.focus({ preventScroll: true });
              // Cảm ứng: chạm hai lần để mở (Safari trên iPad không phải lúc nào cũng báo "bấm đúp").
              if (pointerType.current === "mouse") return;
              const now = Date.now();
              const last = lastTap.current;
              lastTap.current = { id: p.id, at: now };
              if (last && last.id === p.id && now - last.at < 450) {
                lastTap.current = null;
                onOpen(p);
              }
            }}
            onDblClick={() => onOpen(p)}
            onContextMenu={(e) => {
              e.preventDefault();
              onSelect(p.id);
              setMenu({ paper: p, x: e.clientX, y: e.clientY });
            }}
          >
            <div class="cell-title">
              <div class={`ttl${p.titleSource === "file" && !p.authors ? " is-file" : ""}`} title={p.title}>
                {p.title}
              </div>
              <div class="sub">{paperByline(p)}</div>
            </div>
            {folderCell(p)}
            <div>
              <GraphCell paper={p} />
            </div>
            <div
              class="cell-date"
              title={
                p.lastOpenedAt
                  ? t("Mở lần cuối {date}", { date: new Date(p.lastOpenedAt).toLocaleString(dateLocale()) })
                  : t("Thêm vào {date} (chưa mở)", { date: new Date(p.addedAt).toLocaleString(dateLocale()) })
              }
            >
              {p.lastOpenedAt ? formatDay(p.lastOpenedAt) : <span class="is-muted">{formatDay(p.addedAt)}</span>}
            </div>
            {/* Chỉ hiện khi dùng cảm ứng (CSS): menu chuột phải của dòng. */}
            <button
              class="row-more"
              tabIndex={-1}
              aria-label={t("Thao tác với bài {title}", { title: p.title })}
              title={t("Thao tác")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(p.id);
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setMenu({ paper: p, x: rect.right - 8, y: rect.bottom + 2 });
              }}
              onDblClick={(e) => e.stopPropagation()}
            >
              <Icon name="ellipsis" size={18} />
            </button>
          </div>
        ))}
        {!sorted.length && query && (
          <div class="table-empty">{t("Không có bài nào khớp “{query}”. Tìm theo tên bài, tác giả, năm hoặc tên file.", { query })}</div>
        )}
      </div>
      {menu && <Menu entries={paperMenuEntries(menu.paper, info)} at={{ x: menu.x, y: menu.y }} label={t("Thao tác với bài")} onClose={() => setMenu(null)} />}
    </div>
  );
}

/*
 * Danh sách bài trong thư mục đang chọn: sắp xếp theo cột, chọn bằng chuột hay phím mũi tên,
 * bấm đúp (hay Enter) để mở bài trong tab mới, kéo bài thả vào thư mục khác để chuyển.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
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
  if (days <= 0) return "Hôm nay";
  if (days === 1) return "Hôm qua";
  if (days < 7) return `${days} ngày trước`;
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  return date.getFullYear() === today.getFullYear() ? `${dd}/${mm}` : `${dd}/${mm}/${date.getFullYear()}`;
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
        <Spinner /> Đang dựng…
      </span>
    );
  }
  if (paper.graphJob === "queued") {
    return (
      <span class="g is-building">
        <Icon name="clock" size={15} /> Đang chờ…
      </span>
    );
  }
  if (paper.graphJob === "error") {
    return (
      <span class="g is-error" title="Dựng đồ thị bị lỗi. Chọn bài và bấm “Thử lại” ở khung bên phải.">
        <Icon name="triangle-exclamation-point" size={15} /> Lỗi
      </span>
    );
  }
  if (paper.concepts) {
    return (
      <span class="g is-ok">
        <Icon name="waypoints" size={15} /> {paper.concepts} khái niệm
      </span>
    );
  }
  return <span class="g is-none">Chưa có</span>;
}

/** Dòng phụ dưới tên bài: tác giả và năm, hoặc nhắc tên đang lấy từ tên file. */
export function paperByline(p: PaperRecord): string {
  const parts = [p.authors, p.year].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return p.titleSource === "file" ? "Tên lấy từ tên file, sẽ tự sửa khi Claude đọc bài" : p.fileName;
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
  { key: "title", label: "Tên bài" },
  { key: "folder", label: "Thư mục" },
  { key: "graph", label: "Đồ thị" },
  { key: "recent", label: "Mở gần đây" },
];

export function PaperList({ info, papers, scope, selected, onSelect, onOpen, query }: PaperListProps) {
  useStore(folderColors);
  const [sort, setSort] = useState<SortState>(loadSort);
  const [menu, setMenu] = useState<{ paper: PaperRecord; x: number; y: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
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
    if (!p.folder) return <span class="cell-folder is-unfiled">Chưa xếp</span>;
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
            aria-label={`Sắp xếp theo ${c.label.toLowerCase()}`}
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
        aria-label="Bài báo"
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
            onClick={() => {
              onSelect(p.id);
              listRef.current?.focus({ preventScroll: true });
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
            <div class="cell-date" title={p.lastOpenedAt ? `Mở lần cuối ${new Date(p.lastOpenedAt).toLocaleString("vi-VN")}` : `Thêm vào ${new Date(p.addedAt).toLocaleString("vi-VN")} (chưa mở)`}>
              {p.lastOpenedAt ? formatDay(p.lastOpenedAt) : <span class="is-muted">{formatDay(p.addedAt)}</span>}
            </div>
          </div>
        ))}
        {!sorted.length && query && (
          <div class="table-empty">
            Không có bài nào khớp “{query}”. Tìm theo tên bài, tác giả, năm hoặc tên file.
          </div>
        )}
      </div>
      {menu && <Menu entries={paperMenuEntries(menu.paper, info)} at={{ x: menu.x, y: menu.y }} label="Thao tác với bài" onClose={() => setMenu(null)} />}
    </div>
  );
}

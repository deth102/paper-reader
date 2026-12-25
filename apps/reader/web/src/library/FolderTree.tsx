/*
 * Cây thư mục của thư viện (dùng ở tab Thư viện và màn hình Đồ thị).
 * Thư mục ở đây chính là thư mục trên ổ đĩa: tạo, đổi tên, xóa trong app thì ổ đĩa đổi theo.
 * Kéo bài (hay file PDF từ máy) thả vào một thư mục để chuyển (hay chép) vào đó.
 */
import { type ComponentChildren, Fragment } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { folderNameProblem } from "../../../shared/folderName.ts";
import { t } from "../../../shared/i18n.ts";
import type { LibraryInfo, LibraryScope } from "../../../shared/types.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import type { IconName } from "../icons.ts";
import { isRemote, useStore } from "../store.ts";
import { Flag, InlineConfirm, Menu, type MenuEntry } from "../ui.tsx";
import { setExpanded, workspace } from "../workspace.ts";
import { createFolder, deleteFolder, movePaper, PAPER_DRAG_TYPE, renameFolder, revealFolder, uploadFiles } from "./actions.ts";
import { FOLDER_PALETTE, folderColor, folderColors, folderCounts, nextFolderColor, setFolderColor } from "./libraryStore.ts";

interface TreeNode {
  path: string;
  name: string;
  depth: number;
  children: TreeNode[];
}

function buildTree(folders: readonly string[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const index = new Map<string, TreeNode>();
  for (const path of [...folders].sort((a, b) => a.localeCompare(b, "vi", { sensitivity: "base", numeric: true }))) {
    const parts = path.split("/");
    const node: TreeNode = { path, name: parts.at(-1) ?? path, depth: parts.length - 1, children: [] };
    index.set(path.toLowerCase(), node);
    const parent = index.get(parts.slice(0, -1).join("/").toLowerCase());
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function scopeKey(scope: LibraryScope): string {
  return scope.kind === "folder" ? `folder:${scope.path.toLowerCase()}` : scope.kind;
}

/** Thư mục cha của đường dẫn (""= gốc). */
function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

interface Row {
  key: string;
  scope: LibraryScope;
  node?: TreeNode;
  label: string;
  icon?: IconName;
  count: number;
}

interface FolderTreeProps {
  info: LibraryInfo;
  selected: LibraryScope;
  onSelect(scope: LibraryScope): void;
  /** Tạo, đổi tên, xóa thư mục và nhận bài thả vào (tab Thư viện). Màn hình Đồ thị chỉ để chọn. */
  editable?: boolean;
  label: string;
  footer?: ComponentChildren;
  /** Phần thêm ngay dưới cây (màn hình Đồ thị: danh sách bài trong phạm vi). */
  children?: ComponentChildren;
}

export function FolderTree({ info, selected, onSelect, editable = false, label, footer, children }: FolderTreeProps) {
  const { expanded } = useStore(workspace);
  useStore(folderColors);
  const tree = useMemo(() => buildTree(info.folders), [info.folders]);
  const counts = useMemo(() => folderCounts(info), [info]);
  const [focusKey, setFocusKey] = useState<string>(scopeKey(selected));
  const [creating, setCreating] = useState<{ parent: string } | null>(null);
  // Mỗi ô nhập chỉ đóng chính nó: tạo thư mục xong (máy chủ trả lời muộn) không được đóng ô vừa mở cho thư mục khác.
  const closeCreating = (request: { parent: string }) => () => setCreating((current) => (current === request ? null : current));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedKey = scopeKey(selected);
  // Thư mục cha của thư mục đang chọn luôn mở.
  const openSet = useMemo(() => {
    const set = new Set(expanded);
    if (selected.kind === "folder") {
      const parts = selected.path.toLowerCase().split("/");
      for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join("/"));
    }
    if (creating?.parent) set.add(creating.parent.toLowerCase());
    return set;
  }, [expanded, selected, creating]);

  const rows = useMemo(() => {
    const list: Row[] = [
      { key: "all", scope: { kind: "all" }, label: t("Tất cả bài"), icon: "files", count: info.papers.length },
      { key: "unfiled", scope: { kind: "unfiled" }, label: t("Chưa xếp thư mục"), icon: "inbox", count: counts.get("") ?? 0 },
    ];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        list.push({ key: `folder:${node.path.toLowerCase()}`, scope: { kind: "folder", path: node.path }, node, label: node.name, count: counts.get(node.path.toLowerCase()) ?? 0 });
        if (node.children.length && openSet.has(node.path.toLowerCase())) walk(node.children);
      }
    };
    walk(tree);
    return list;
  }, [tree, counts, openSet, info.papers.length]);

  useEffect(() => {
    if (!rows.some((r) => r.key === focusKey)) setFocusKey(selectedKey);
  }, [rows, focusKey, selectedKey]);

  /**
   * Đưa focus tới một dòng. `onlyIfLost` (lúc menu vừa đóng): chỉ làm khi focus sắp bị mất, vì mục vừa
   * chọn trong menu có thể đã mở ô nhập tên (thư mục con mới, đổi tên) đang giữ focus; giật focus đi
   * thì ô đó tự đóng mà không tạo gì.
   */
  const focusRow = (key: string, onlyIfLost = false) => {
    setFocusKey(key);
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (onlyIfLost && active && active !== document.body && !active.closest(".menu")) return;
      listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
    });
  };

  const hasSubfolders = (path: string) => info.folders.some((f) => f.toLowerCase().startsWith(`${path.toLowerCase()}/`));

  const menuEntries = (path: string): MenuEntry[] => {
    const empty = (counts.get(path.toLowerCase()) ?? 0) === 0 && !hasSubfolders(path);
    return [
      { label: t("Thư mục con mới"), icon: "folder-plus", onSelect: () => setCreating({ parent: path }), disabled: path.split("/").length >= 6 },
      { label: t("Đổi tên"), icon: "folder-pen", hint: "F2", onSelect: () => setRenaming(path) },
      {
        kind: "swatches",
        label: t("Màu cờ"),
        colors: FOLDER_PALETTE,
        value: folderColor(path),
        onPick: (color) => setFolderColor(path, color),
      },
      ...(isRemote() ? [] : [{ label: t("Mở trong File Explorer"), icon: "folder-open" as const, onSelect: () => void revealFolder(path) }]),
      { kind: "separator" },
      {
        label: t("Xóa thư mục"),
        icon: "folder-x",
        danger: true,
        disabled: !empty,
        hint: empty ? undefined : t("Chỉ xóa được thư mục trống"),
        onSelect: () => setConfirmDelete(path),
      },
    ];
  };

  const onRowKeyDown = (e: KeyboardEvent, row: Row, index: number) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const node = row.node;
    const open = node ? openSet.has(node.path.toLowerCase()) : false;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (rows[index + 1]) focusRow(rows[index + 1]!.key);
        break;
      case "ArrowUp":
        e.preventDefault();
        if (rows[index - 1]) focusRow(rows[index - 1]!.key);
        break;
      case "Home":
        e.preventDefault();
        focusRow(rows[0]!.key);
        break;
      case "End":
        e.preventDefault();
        focusRow(rows.at(-1)!.key);
        break;
      case "ArrowRight":
        if (node?.children.length) {
          e.preventDefault();
          if (!open) setExpanded(node.path, true);
          else focusRow(`folder:${node.children[0]!.path.toLowerCase()}`);
        }
        break;
      case "ArrowLeft":
        if (node) {
          e.preventDefault();
          if (open && node.children.length) setExpanded(node.path, false);
          else if (node.depth > 0) focusRow(`folder:${parentOf(node.path).toLowerCase()}`);
        }
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        onSelect(row.scope);
        break;
      case "F2":
        if (editable && node) {
          e.preventDefault();
          setRenaming(node.path);
        }
        break;
      case "Delete":
        if (editable && node) {
          e.preventDefault();
          setConfirmDelete(node.path);
        }
        break;
      case "ContextMenu":
      case "F10":
        if (editable && node && (e.key === "ContextMenu" || e.shiftKey)) {
          e.preventDefault();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu({ path: node.path, x: rect.left + 40, y: rect.bottom });
        }
        break;
    }
  };

  // ---------- Kéo thả ----------
  const dropFolder = (row: Row): string | null => (row.scope.kind === "folder" ? row.scope.path : row.scope.kind === "unfiled" ? "" : null);

  const onDragOver = (e: DragEvent, row: Row) => {
    if (!editable || dropFolder(row) === null) return;
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes(PAPER_DRAG_TYPE) && !types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = types.includes(PAPER_DRAG_TYPE) ? "move" : "copy";
    if (dropKey !== row.key) setDropKey(row.key);
  };

  const onDrop = (e: DragEvent, row: Row) => {
    const folder = dropFolder(row);
    setDropKey(null);
    if (!editable || folder === null || !e.dataTransfer) return;
    e.preventDefault();
    e.stopPropagation();
    const paperId = e.dataTransfer.getData(PAPER_DRAG_TYPE);
    if (paperId) {
      const paper = info.papers.find((p) => p.id === paperId);
      if (paper && paper.folder.toLowerCase() !== folder.toLowerCase()) void movePaper(paperId, folder);
      return;
    }
    const files = [...e.dataTransfer.files];
    if (files.length) void uploadFiles(files, folder);
  };

  const renderRow = (row: Row, index: number) => {
    const node = row.node;
    const isSelected = row.key === selectedKey;
    const open = node ? openSet.has(node.path.toLowerCase()) : false;
    const color = node ? folderColor(node.path) : "";
    if (node && renaming === node.path) {
      return <NameInput depth={node.depth} color={color} initial={node.name} label={t("Tên mới")} onSubmit={(name) => renameFolder(node.path, name)} onDone={() => setRenaming(null)} />;
    }
    return (
      <>
        <div
          data-key={row.key}
          role="treeitem"
          aria-level={node ? node.depth + 1 : 1}
          aria-selected={isSelected}
          aria-expanded={node?.children.length ? open : undefined}
          tabIndex={row.key === focusKey ? 0 : -1}
          class={`tree-item${isSelected ? " is-selected" : ""}${dropKey === row.key ? " is-drop" : ""}${node ? "" : " is-plain"}`}
          style={{ "--depth": node?.depth ?? 0 }}
          onClick={() => {
            setFocusKey(row.key);
            onSelect(row.scope);
          }}
          onDblClick={() => node?.children.length && setExpanded(node.path, !open)}
          onKeyDown={(e) => onRowKeyDown(e, row, index)}
          onFocus={() => setFocusKey(row.key)}
          onContextMenu={(e) => {
            if (!editable || !node) return;
            e.preventDefault();
            setMenu({ path: node.path, x: e.clientX, y: e.clientY });
          }}
          onDragOver={(e) => onDragOver(e, row)}
          onDragLeave={(e) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropKey((k) => (k === row.key ? null : k));
          }}
          onDrop={(e) => onDrop(e, row)}
        >
          {node ? (
            <span
              class={`tree-chev${node.children.length ? "" : " is-empty"}`}
              onClick={(e) => {
                e.stopPropagation();
                if (node.children.length) setExpanded(node.path, !open);
              }}
            >
              {node.children.length > 0 && <Icon name={open ? "chevron-down" : "chevron-right"} size={15} />}
            </span>
          ) : (
            <Icon name={row.icon!} size={17} class="tree-icon" />
          )}
          {node && <Flag color={color} faded={node.depth > 0} />}
          <span class="tree-name" title={node ? node.path.replaceAll("/", " › ") : undefined}>
            {row.label}
          </span>
          <span class="tree-count">{row.count || ""}</span>
          {editable && node && (
            <button
              class="tree-more"
              tabIndex={-1}
              aria-label={t("Thao tác với thư mục {name}", { name: node.name })}
              title={t("Thao tác")}
              onClick={(e) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setMenu({ path: node.path, x: rect.left, y: rect.bottom + 2 });
              }}
            >
              <Icon name="ellipsis" size={15} />
            </button>
          )}
        </div>
        {node && confirmDelete === node.path && (
          <div class="tree-confirm" style={{ "--depth": node.depth }}>
            <InlineConfirm
              message={<>{rich(t("Xóa thư mục <name/>? Thư mục trống sẽ bị xóa khỏi ổ đĩa."), { name: () => <b>{node.name}</b> })}</>}
              confirmLabel={t("Xóa")}
              onConfirm={async () => {
                await deleteFolder(node.path);
                setConfirmDelete(null);
              }}
              onCancel={() => {
                setConfirmDelete(null);
                focusRow(row.key);
              }}
            />
          </div>
        )}
        {node && creating && creating.parent.toLowerCase() === node.path.toLowerCase() && (
          <NameInput
            depth={node.depth + 1}
            color={color}
            label={t("Tên thư mục con")}
            onSubmit={(name) => createFolder(node.path, name)}
            onDone={closeCreating(creating)}
          />
        )}
      </>
    );
  };

  return (
    <aside class="tree" aria-label={label}>
      <div class="tree-scroll">
        <div role="tree" aria-label={label} ref={listRef} class="tree-list">
          {rows.slice(0, 2).map((row, i) => (
            <Fragment key={row.key}>{renderRow(row, i)}</Fragment>
          ))}
          <div class="tree-sep" role="none" />
          {rows.slice(2).map((row, i) => (
            <Fragment key={row.key}>{renderRow(row, i + 2)}</Fragment>
          ))}
        </div>
        {editable && info.folders.length === 0 && !creating && (
          <p class="tree-hint">
            {isRemote()
              ? t("Tạo thư mục để xếp bài theo chủ đề. Thư mục tạo trong File Explorer trên máy tính cũng tự hiện ở đây.")
              : t("Tạo thư mục để xếp bài theo chủ đề. Thư mục tạo trong File Explorer cũng tự hiện ở đây.")}
          </p>
        )}
        {editable &&
          (creating && creating.parent === "" ? (
            <NameInput depth={0} color={nextFolderColor()} label={t("Tên thư mục")} onSubmit={(name) => createFolder("", name)} onDone={closeCreating(creating)} />
          ) : (
            <button class="tree-new" onClick={() => setCreating({ parent: "" })}>
              <Icon name="folder-plus" size={17} />
              {t("Thư mục mới")}
            </button>
          ))}
        {children}
      </div>
      {footer && <div class="tree-foot">{footer}</div>}
      {menu && (
        <Menu
          entries={menuEntries(menu.path)}
          at={{ x: menu.x, y: menu.y }}
          label={t("Thao tác với thư mục")}
          onClose={() => {
            const key = `folder:${menu.path.toLowerCase()}`;
            setMenu(null);
            focusRow(key, true);
          }}
        />
      )}
    </aside>
  );
}

/** Ô nhập tên thư mục (tạo mới hay đổi tên) ngay trong cây. Lỗi từ máy chủ hiện ngay bên dưới. */
function NameInput({
  depth,
  color,
  initial = "",
  label,
  onSubmit,
  onDone,
}: {
  depth: number;
  color: string;
  initial?: string;
  label: string;
  onSubmit(name: string): Promise<unknown>;
  onDone(): void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const submit = async () => {
    if (done.current || busy) return;
    const name = value.trim();
    if (!name || name === initial) {
      done.current = true;
      onDone();
      return;
    }
    // Tên không hợp lệ trên Windows: báo ngay, không cần hỏi máy chủ.
    const problem = folderNameProblem(name);
    if (problem) {
      setError(problem);
      ref.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(name);
      done.current = true;
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      ref.current?.focus();
    }
  };
  return (
    <div class="tree-input" style={{ "--depth": depth }}>
      <div class="tree-input-row">
        <Flag color={color} faded={depth > 0} />
        <input
          ref={ref}
          value={value}
          aria-label={label}
          placeholder={label}
          maxLength={120}
          disabled={busy}
          aria-invalid={!!error}
          onInput={(e) => {
            setValue((e.target as HTMLInputElement).value);
            setError(null);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") void submit();
            if (e.key === "Escape") {
              done.current = true;
              onDone();
            }
          }}
          onBlur={() => {
            if (!error) void submit();
          }}
        />
      </div>
      {error && (
        <div class="tree-input-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

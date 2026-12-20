/*
 * Tab "Thư viện": cây thư mục | danh sách bài | khung xem trước.
 * Lần đầu mở app (chưa có thư mục thư viện) thì mời chọn nơi cất thư viện.
 */
import { Fragment } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryInfo, LibraryScope } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { Icon } from "../Icon.tsx";
import { PlanFooter } from "../settings/ClaudeStatus.tsx";
import { appStatus, showToast, useStore } from "../store.ts";
import { copyText, EmptyState, Flag, InlineConfirm, Spinner } from "../ui.tsx";
import { foldText } from "../util.ts";
import { openPaper, selectPaper, setFolder, workspace } from "../workspace.ts";
import { addPapersWithPicker, cleanupMissing, PAPER_DRAG_TYPE, revealFolder, setupLibrary, uploadFiles } from "./actions.ts";
import { FolderTree } from "./FolderTree.tsx";
import { folderAbsPath, folderColor, library, papersIn, refreshLibrary, scopeLabel } from "./libraryStore.ts";
import { PaperList } from "./PaperList.tsx";
import { PreviewPane } from "./PreviewPane.tsx";

// ---------- Lần đầu: chọn nơi cất thư viện ----------

function SetupScreen({ info }: { info: LibraryInfo }) {
  const status = useStore(appStatus);
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState("");

  const create = async (dir?: string) => {
    setBusy(true);
    const ok = await setupLibrary(dir);
    setBusy(false);
    if (ok) showToast("Đã tạo thư viện. Lưu PDF vào thư mục này là bài tự hiện ra.", { timeout: 5000 });
  };

  const pick = async () => {
    try {
      const result = await api.pickLibraryFolder();
      if (result.path) await create(result.path);
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    }
  };

  return (
    <div class="setup">
      <div class="setup-card">
        <div class="setup-mark">
          <Icon name="library-big" size={26} />
        </div>
        <h1>Chọn nơi cất thư viện</h1>
        <p>
          Paper Reader cất bài báo trong một thư mục trên máy bạn. Thư mục con trong đó chính là thư mục trong app: tạo ở app thì có trên ổ đĩa, tạo
          trong File Explorer thì app cũng thấy. Lưu PDF tải về vào đó là bài tự hiện ra.
        </p>
        <div class="setup-path">
          <Icon name="folder" size={17} />
          <code>{info.root}</code>
        </div>
        <div class="setup-actions">
          <button class="btn is-primary is-large" disabled={busy} onClick={() => void create()}>
            {busy ? <Spinner /> : <Icon name="folder-plus" size={17} />}
            Tạo thư viện ở đây
          </button>
          {status?.folderPicker && (
            <button class="btn is-large" disabled={busy} onClick={() => void pick()}>
              <Icon name="folder-open" size={17} /> Chọn thư mục khác…
            </button>
          )}
        </div>
        <details class="setup-custom">
          <summary>Dán đường dẫn thư mục khác</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (custom.trim()) void create(custom.trim());
            }}
          >
            <input value={custom} placeholder="Ví dụ: D:\Bài báo" aria-label="Đường dẫn thư mục thư viện" onInput={(e) => setCustom((e.target as HTMLInputElement).value)} />
            <button class="btn" disabled={busy || !custom.trim()} type="submit">
              Dùng thư mục này
            </button>
          </form>
        </details>
        <p class="setup-note">Chỉ tạo thư mục khi bạn bấm nút. Đổi lại được trong Cài đặt. Bài đã mở ở bản cũ không hiện ở đây, nhưng dữ liệu của chúng vẫn còn trên máy.</p>
      </div>
    </div>
  );
}

// ---------- Thanh tiêu đề danh sách ----------

function Breadcrumbs({ info, scope }: { info: LibraryInfo; scope: LibraryScope }) {
  const rootParts = info.root.split(/[\\/]/).filter(Boolean);
  const base = rootParts.slice(-2);
  const crumbs: { label: string; scope?: LibraryScope }[] = base.map((label, i) => ({ label, scope: i === base.length - 1 ? { kind: "all" } : undefined }));
  if (scope.kind === "folder") {
    const parts = scope.path.split("/");
    parts.forEach((label, i) => crumbs.push({ label, scope: { kind: "folder", path: parts.slice(0, i + 1).join("/") } }));
  } else if (scope.kind === "unfiled") {
    crumbs.push({ label: "Chưa xếp thư mục" });
  }
  return (
    <nav class="crumbs" aria-label="Vị trí" title={folderAbsPath(info, scope.kind === "folder" ? scope.path : "")}>
      {crumbs.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && <Icon name="chevron-right" size={12} />}
          {c.scope && i < crumbs.length - 1 ? (
            <button class="crumb" onClick={() => setFolder(c.scope!)}>
              {c.label}
            </button>
          ) : (
            <span class={i === crumbs.length - 1 ? "crumb is-current" : "crumb"}>{c.label}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

function EmptyFolder({ info, scope }: { info: LibraryInfo; scope: LibraryScope }) {
  const folder = scope.kind === "folder" ? scope.path : "";
  const path = folderAbsPath(info, folder);
  const copy = async () => showToast((await copyText(path)) ? "Đã chép đường dẫn. Dán vào ô “Lưu vào” khi tải PDF." : "Không chép được.", { timeout: 3000 });
  if (scope.kind === "unfiled") {
    return (
      <EmptyState icon="inbox" title="Mọi bài đều đã nằm trong thư mục">
        Bài lưu thẳng vào thư mục gốc của thư viện sẽ hiện ở đây cho tới khi bạn kéo chúng vào một thư mục.
      </EmptyState>
    );
  }
  const whole = scope.kind === "all";
  return (
    <EmptyState
      icon="file-plus"
      title={whole ? "Thư viện chưa có bài nào" : `Thư mục “${scopeLabel(scope)}” chưa có bài nào`}
      actions={
        <>
          <button class="btn" onClick={() => void copy()}>
            <Icon name="copy" size={15} /> Chép đường dẫn
          </button>
          <button class="btn" onClick={() => void revealFolder(folder)}>
            <Icon name="folder-open" size={15} /> Mở trong File Explorer
          </button>
        </>
      }
    >
      <p>Lưu PDF tải về vào thư mục này là bài tự hiện ra ở đây:</p>
      <code class="empty-path">{path}</code>
      <p>
        Hoặc kéo thả file PDF vào đây, hay bấm <b>Thêm PDF</b>.{whole ? " Tạo thư mục theo chủ đề ở cột bên trái để xếp bài." : ""}
      </p>
    </EmptyState>
  );
}

function MissingBanner({ count }: { count: number }) {
  const [confirm, setConfirm] = useState(false);
  if (confirm) {
    return (
      <div class="banner">
        <InlineConfirm
          message={`Xóa hẳn dữ liệu (hỏi đáp, chú thích, đồ thị) của ${count} bài có file đã bị xóa? Không hoàn tác được.`}
          confirmLabel="Dọn dữ liệu"
          onConfirm={async () => {
            await cleanupMissing();
            setConfirm(false);
          }}
          onCancel={() => setConfirm(false)}
        />
      </div>
    );
  }
  return (
    <div class="banner">
      <Icon name="info" size={16} />
      <span>
        {count} bài không còn file trong thư viện (đã xóa hay chuyển ra ngoài). Dữ liệu hỏi đáp, chú thích của chúng vẫn giữ; chuyển file về lại là bài
        hiện lại.
      </span>
      <button class="btn is-small" onClick={() => setConfirm(true)}>
        Dọn dữ liệu
      </button>
    </div>
  );
}

// ---------- Tab Thư viện ----------

export function LibraryTab({ visible }: { visible: boolean }) {
  const { info, error } = useStore(library);
  const w = useStore(workspace);
  const status = useStore(appStatus);
  const [query, setQuery] = useState("");
  const [dropping, setDropping] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  const scope = w.folder;
  const scopePapers = useMemo(() => (info ? papersIn(info, scope) : []), [info, scope]);
  const filtered = useMemo(() => {
    const q = foldText(query.trim());
    if (!q) return scopePapers;
    return scopePapers.filter((p) => foldText(`${p.title} ${p.authors ?? ""} ${p.year ?? ""} ${p.fileName}`).includes(q));
  }, [scopePapers, query]);
  const selectedPaper = w.selected ? (scopePapers.find((p) => p.id === w.selected) ?? null) : null;

  useEffect(() => setQuery(""), [scope.kind, scope.kind === "folder" ? scope.path : ""]);

  // Ctrl+F: tìm trong thư mục (khi đang xem tab Thư viện).
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && searchRef.current) {
        e.preventDefault();
        searchRef.current.focus();
        searchRef.current.select();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [visible]);

  if (!info) {
    return (
      <div class="lib-loading">
        {error ? (
          <EmptyState
            icon="triangle-exclamation-point"
            title="Không tải được thư viện"
            actions={
              <button class="btn" onClick={() => void refreshLibrary()}>
                <Icon name="refresh-cw" size={15} /> Thử lại
              </button>
            }
          >
            {error}
          </EmptyState>
        ) : (
          <Spinner label="Đang tải thư viện" />
        )}
      </div>
    );
  }
  if (!info.exists) return <SetupScreen info={info} />;

  const targetFolder = scope.kind === "folder" ? scope.path : "";
  const withGraph = scopePapers.filter((p) => p.concepts).length;

  const add = () => {
    if (status?.filePicker) void addPapersWithPicker(targetFolder);
    else fileInputRef.current?.click();
  };

  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files") && ![...e.dataTransfer.types].includes(PAPER_DRAG_TYPE);

  return (
    <div class="lib">
      <FolderTree info={info} selected={scope} onSelect={setFolder} editable label="Thư mục" footer={<PlanFooter />} />
      <section
        class="list"
        aria-label={scopeLabel(scope)}
        onDragEnter={(e) => {
          if (!hasFiles(e)) return;
          dragDepth.current++;
          setDropping(true);
        }}
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(e) => {
          if (!hasFiles(e)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDropping(false);
        }}
        onDrop={(e) => {
          dragDepth.current = 0;
          setDropping(false);
          if (!hasFiles(e)) return;
          e.preventDefault();
          void uploadFiles([...(e.dataTransfer?.files ?? [])], targetFolder);
        }}
      >
        <header class="list-head">
          <Breadcrumbs info={info} scope={scope} />
          <div class="title-row">
            <div class="title-block">
              <h1>
                {scope.kind === "folder" && <Flag color={folderColor(scope.path)} />}
                {scopeLabel(scope)}
              </h1>
              <div class="meta">
                {scopePapers.length} bài · {withGraph} có đồ thị
              </div>
            </div>
            <div class="actions">
              <label class="search">
                <Icon name="search" size={16} />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  placeholder={scope.kind === "all" ? "Tìm trong thư viện" : "Tìm trong thư mục"}
                  aria-label="Tìm bài"
                  onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setQuery("");
                    if (e.key === "ArrowDown" && filtered[0]) {
                      e.preventDefault();
                      selectPaper(filtered[0].id);
                      document.querySelector<HTMLElement>(".table-body")?.focus();
                    }
                  }}
                />
              </label>
              <button class="btn" onClick={() => void revealFolder(targetFolder)} title="Mở thư mục này trong File Explorer">
                <Icon name="folder-open" size={16} /> Mở thư mục
              </button>
              <button class="btn is-primary" onClick={add} title={`Chép file PDF vào ${targetFolder ? `“${scopeLabel(scope)}”` : "thư viện"}`}>
                <Icon name="file-plus" size={16} /> Thêm PDF
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                multiple
                hidden
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  const files = [...(input.files ?? [])];
                  input.value = "";
                  if (files.length) void uploadFiles(files, targetFolder);
                }}
              />
            </div>
          </div>
        </header>
        {info.missing > 0 && <MissingBanner count={info.missing} />}
        {scopePapers.length ? (
          <PaperList
            info={info}
            papers={filtered}
            scope={scope}
            selected={w.selected}
            onSelect={selectPaper}
            onOpen={(p) => openPaper(p.id, { title: p.title })}
            query={query.trim()}
          />
        ) : (
          <EmptyFolder info={info} scope={scope} />
        )}
        {dropping && (
          <div class="drop-overlay" aria-hidden="true">
            <div class="drop-card">
              <Icon name="file-plus" size={26} />
              <div>
                Thả để chép vào <b>{targetFolder ? scopeLabel(scope) : "thư viện"}</b>
              </div>
              <div class="drop-sub">File gốc vẫn giữ nguyên ở chỗ cũ.</div>
            </div>
          </div>
        )}
      </section>
      <PreviewPane info={info} paper={selectedPaper} scope={scope} scopePapers={scopePapers} />
    </div>
  );
}

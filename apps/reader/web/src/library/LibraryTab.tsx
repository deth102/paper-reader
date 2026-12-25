/*
 * Tab "Thư viện": cây thư mục | danh sách bài | khung xem trước.
 * Lần đầu mở app (chưa có thư mục thư viện) thì mời chọn nơi cất thư viện.
 * Màn hình hẹp (iPad dựng đứng): cây thư mục thành ngăn kéo, mở bằng nút ở đầu danh sách.
 */
import { Fragment } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import type { LibraryInfo, LibraryScope } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { PlanFooter } from "../settings/ClaudeStatus.tsx";
import { appStatus, showToast, useRemote, useStore } from "../store.ts";
import { useNarrow } from "../touch.ts";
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

  if (status?.remote) {
    return (
      <div class="setup">
        <div class="setup-card">
          <div class="setup-mark">
            <Icon name="library-big" size={26} />
          </div>
          <h1>{t("Thư viện chưa được tạo")}</h1>
          <p>{t("Thư viện nằm trên máy tính. Mở Paper Reader trên máy tính để chọn nơi cất thư viện; xong thì trang này tự cập nhật.")}</p>
        </div>
      </div>
    );
  }

  const create = async (dir?: string) => {
    setBusy(true);
    const ok = await setupLibrary(dir);
    setBusy(false);
    if (ok) showToast(t("Đã tạo thư viện. Lưu PDF vào thư mục này là bài tự hiện ra."), { timeout: 5000 });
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
        <h1>{t("Chọn nơi cất thư viện")}</h1>
        <p>
          {t("Paper Reader cất bài báo trong một thư mục trên máy bạn. Thư mục con trong đó chính là thư mục trong app: tạo ở app thì có trên ổ đĩa, tạo trong File Explorer thì app cũng thấy. Lưu PDF tải về vào đó là bài tự hiện ra.")}
        </p>
        <div class="setup-path">
          <Icon name="folder" size={17} />
          <code>{info.root}</code>
        </div>
        <div class="setup-actions">
          <button class="btn is-primary is-large" disabled={busy} onClick={() => void create()}>
            {busy ? <Spinner /> : <Icon name="folder-plus" size={17} />}
            {t("Tạo thư viện ở đây")}
          </button>
          {status?.folderPicker && (
            <button class="btn is-large" disabled={busy} onClick={() => void pick()}>
              <Icon name="folder-open" size={17} /> {t("Chọn thư mục khác…")}
            </button>
          )}
        </div>
        <details class="setup-custom">
          <summary>{t("Dán đường dẫn thư mục khác")}</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (custom.trim()) void create(custom.trim());
            }}
          >
            <input value={custom} placeholder={t("Ví dụ: D:\\Bài báo")} aria-label={t("Đường dẫn thư mục thư viện")} onInput={(e) => setCustom((e.target as HTMLInputElement).value)} />
            <button class="btn" disabled={busy || !custom.trim()} type="submit">
              {t("Dùng thư mục này")}
            </button>
          </form>
        </details>
        <p class="setup-note">{t("Chỉ tạo thư mục khi bạn bấm nút. Đổi lại được trong Cài đặt. Bài đã mở ở bản cũ không hiện ở đây, nhưng dữ liệu của chúng vẫn còn trên máy.")}</p>
      </div>
    </div>
  );
}

// ---------- Thanh tiêu đề danh sách ----------

function Breadcrumbs({ info, scope }: { info: LibraryInfo; scope: LibraryScope }) {
  // Trên iPad chỉ hiện tên thư viện, không hiện thư mục chứa nó trên máy tính.
  const remote = useRemote();
  const rootParts = info.root.split(/[\\/]/).filter(Boolean);
  const base = rootParts.slice(remote ? -1 : -2);
  const crumbs: { label: string; scope?: LibraryScope }[] = base.map((label, i) => ({ label, scope: i === base.length - 1 ? { kind: "all" } : undefined }));
  if (scope.kind === "folder") {
    const parts = scope.path.split("/");
    parts.forEach((label, i) => crumbs.push({ label, scope: { kind: "folder", path: parts.slice(0, i + 1).join("/") } }));
  } else if (scope.kind === "unfiled") {
    crumbs.push({ label: t("Chưa xếp thư mục") });
  }
  return (
    <nav class="crumbs" aria-label={t("Vị trí")} title={remote ? undefined : folderAbsPath(info, scope.kind === "folder" ? scope.path : "")}>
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
  const remote = useRemote();
  const folder = scope.kind === "folder" ? scope.path : "";
  const path = folderAbsPath(info, folder);
  const copy = async () => showToast((await copyText(path)) ? t("Đã chép đường dẫn. Dán vào ô “Lưu vào” khi tải PDF.") : t("Không chép được."), { timeout: 3000 });
  if (scope.kind === "unfiled") {
    return (
      <EmptyState icon="inbox" title={t("Mọi bài đều đã nằm trong thư mục")}>
        {t("Bài lưu thẳng vào thư mục gốc của thư viện sẽ hiện ở đây cho tới khi bạn kéo chúng vào một thư mục.")}
      </EmptyState>
    );
  }
  const whole = scope.kind === "all";
  if (remote) {
    return (
      <EmptyState icon="file-plus" title={whole ? t("Thư viện chưa có bài nào") : t("Thư mục “{name}” chưa có bài nào", { name: scopeLabel(scope) })}>
        <p>
          {whole
            ? rich(t("Bấm <b>Thêm PDF</b> để chép file PDF (từ app Tệp) vào thư viện. PDF lưu vào thư mục này trên máy tính cũng tự hiện ra ở đây."))
            : rich(t("Bấm <b>Thêm PDF</b> để chép file PDF (từ app Tệp) vào thư mục này. PDF lưu vào thư mục này trên máy tính cũng tự hiện ra ở đây."))}
        </p>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon="file-plus"
      title={whole ? t("Thư viện chưa có bài nào") : t("Thư mục “{name}” chưa có bài nào", { name: scopeLabel(scope) })}
      actions={
        <>
          <button class="btn" onClick={() => void copy()}>
            <Icon name="copy" size={15} /> {t("Chép đường dẫn")}
          </button>
          <button class="btn" onClick={() => void revealFolder(folder)}>
            <Icon name="folder-open" size={15} /> {t("Mở trong File Explorer")}
          </button>
        </>
      }
    >
      <p>{t("Lưu PDF tải về vào thư mục này là bài tự hiện ra ở đây:")}</p>
      <code class="empty-path">{path}</code>
      <p>
        {rich(t("Hoặc kéo thả file PDF vào đây, hay bấm <b>Thêm PDF</b>."))}
        {whole ? ` ${t("Tạo thư mục theo chủ đề ở cột bên trái để xếp bài.")}` : ""}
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
          message={t("Xóa hẳn dữ liệu (hỏi đáp, chú thích, đồ thị) của {n} bài có file đã bị xóa? Không hoàn tác được.", { n: count })}
          confirmLabel={t("Dọn dữ liệu")}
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
        {t(
          "{n} bài không còn file trong thư viện (đã xóa hay chuyển ra ngoài). Dữ liệu hỏi đáp, chú thích của chúng vẫn giữ; chuyển file về lại là bài hiện lại.",
          { n: count },
        )}
      </span>
      <button class="btn is-small" onClick={() => setConfirm(true)}>
        {t("Dọn dữ liệu")}
      </button>
    </div>
  );
}

// ---------- Tab Thư viện ----------

export function LibraryTab({ visible }: { visible: boolean }) {
  const { info, error } = useStore(library);
  const w = useStore(workspace);
  const status = useStore(appStatus);
  const narrow = useNarrow();
  const [treeOpen, setTreeOpen] = useState(false);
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
  // Màn hình rộng ra (xoay ngang) thì cây thư mục là cột cố định, không còn ngăn kéo.
  useEffect(() => {
    if (!narrow) setTreeOpen(false);
  }, [narrow]);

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
            title={t("Không tải được thư viện")}
            actions={
              <button class="btn" onClick={() => void refreshLibrary()}>
                <Icon name="refresh-cw" size={15} /> {t("Thử lại")}
              </button>
            }
          >
            {error}
          </EmptyState>
        ) : (
          <Spinner label={t("Đang tải thư viện")} />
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
    <div class={`lib${narrow && treeOpen ? " is-tree-open" : ""}`}>
      <FolderTree
        info={info}
        selected={scope}
        onSelect={(s) => {
          setFolder(s);
          setTreeOpen(false);
        }}
        editable
        label={t("cây thư mục|Thư mục")}
        footer={<PlanFooter />}
      />
      {narrow && treeOpen && <div class="drawer-scrim" aria-hidden="true" onClick={() => setTreeOpen(false)} />}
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
            <div class="title-lead">
              {narrow && (
                <button
                  class="icon-btn drawer-toggle"
                  title={t("cây thư mục|Thư mục")}
                  aria-label={t("Hiện cây thư mục")}
                  aria-expanded={treeOpen}
                  onClick={() => setTreeOpen((open) => !open)}
                >
                  <Icon name="panel-left-open" size={18} />
                </button>
              )}
              <div class="title-block">
                <h1>
                  {scope.kind === "folder" && <Flag color={folderColor(scope.path)} />}
                  {scopeLabel(scope)}
                </h1>
                <div class="meta">{t("{n} bài · {graphs} có đồ thị", { n: scopePapers.length, graphs: withGraph })}</div>
              </div>
            </div>
            <div class="actions">
              <label class="search">
                <Icon name="search" size={16} />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  placeholder={scope.kind === "all" ? t("Tìm trong thư viện") : t("Tìm trong thư mục")}
                  aria-label={t("Tìm bài")}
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
              {!status?.remote && (
                <button class="btn" onClick={() => void revealFolder(targetFolder)} title={t("Mở thư mục này trong File Explorer")}>
                  <Icon name="folder-open" size={16} /> {t("Mở thư mục")}
                </button>
              )}
              <button class="btn is-primary" onClick={add} title={targetFolder ? t("Chép file PDF vào “{name}”", { name: scopeLabel(scope) }) : t("Chép file PDF vào thư viện")}>
                <Icon name="file-plus" size={16} /> {t("Thêm PDF")}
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
                {targetFolder
                  ? rich(t("Thả để chép vào <name/>"), { name: () => <b>{scopeLabel(scope)}</b> })
                  : rich(t("Thả để chép vào <b>thư viện</b>"))}
              </div>
              <div class="drop-sub">{t("File gốc vẫn giữ nguyên ở chỗ cũ.")}</div>
            </div>
          </div>
        )}
      </section>
      <PreviewPane info={info} paper={selectedPaper} scope={scope} scopePapers={scopePapers} />
    </div>
  );
}

/*
 * Khung bên phải tab Thư viện: bài đang chọn (tên, tác giả, tóm tắt một câu, đồ thị nhỏ, số liệu, thao tác)
 * hoặc, khi chưa chọn bài, tóm tắt thư mục đang xem.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import { type LibraryInfo, type LibraryScope, type PaperRecord, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { MiniGraph } from "../graph/MiniGraph.tsx";
import { graphModelSetting, usePaperGraph } from "../graph/paperGraph.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { appStatus, showToast, useRemote, useStore } from "../store.ts";
import { useTouchFirst } from "../touch.ts";
import { copyText, EmptyState, Flag, InlineConfirm, MenuButton, Spinner } from "../ui.tsx";
import { formatSize } from "../util.ts";
import { openGraph, openPaper } from "../workspace.ts";
import { renamePaper, revealFolder, trashPaper } from "./actions.ts";
import { folderAbsPath, folderColor, scopeLabel } from "./libraryStore.ts";
import { paperByline } from "./PaperList.tsx";
import { paperMenuEntries, previewRequest } from "./paperMenu.ts";

function GraphBox({ paper }: { paper: PaperRecord }) {
  const { info, error, set } = usePaperGraph(paper.id);
  const [sending, setSending] = useState(false);
  const job = info?.job.state ?? (paper.graphJob === "running" || paper.graphJob === "queued" ? paper.graphJob : "idle");

  const build = async () => {
    setSending(true);
    try {
      set(await api.buildGraph(paper.id, info?.hasNotes && !info.hasSession ? "notes" : "pdf", graphModelSetting()));
    } catch (e) {
      showToast((e as Error).message, { kind: "error", timeout: 7000 });
    } finally {
      setSending(false);
    }
  };

  if (error) return <div class="pv-graph is-empty">{error}</div>;
  if (!info) {
    return (
      <div class="pv-graph is-empty">
        <Spinner label={t("Đang tải đồ thị")} />
      </div>
    );
  }
  const graph = info.graph;
  if (job === "queued" || job === "running") {
    return (
      <div class="pv-graph is-empty">
        <Spinner />
        <span>{job === "queued" ? t("Đang chờ tới lượt dựng đồ thị nhỏ…") : t("AI đang trích khái niệm của bài…")}</span>
      </div>
    );
  }
  if (job === "error") {
    return (
      <div class="pv-graph is-error">
        <div class="pv-graph-msg">
          <Icon name="triangle-exclamation-point" size={16} />
          <span>{info.job.message ?? t("Chưa dựng được đồ thị nhỏ.")}</span>
        </div>
        <button class="btn is-small" disabled={sending} onClick={() => void build()}>
          <Icon name="rotate-ccw" size={14} /> {t("Thử lại")}
        </button>
      </div>
    );
  }
  if (!graph) {
    return (
      <div class="pv-graph is-empty is-none">
        <span>{rich(t("Chưa có đồ thị. Đồ thị nhỏ <b>tự dựng sau câu trả lời đầu tiên</b> khi bạn hỏi về bài này."))}</span>
        <button class="btn is-small" disabled={sending} onClick={() => void build()} title={t("AI đọc bài và trích các khái niệm chính")}>
          <Icon name="waypoints" size={14} /> {t("Dựng ngay")}
        </button>
      </div>
    );
  }
  return (
    <button class="pv-graph" onClick={() => openGraph({ kind: "paper", id: paper.id }, "details")} title={t("Mở trong màn hình Đồ thị")}>
      <MiniGraph graph={graph} title={paper.title} />
      <span class="pv-cap">
        {t("Đồ thị nhỏ · {n} khái niệm", { n: graph.concepts.length })}
        {graph.model ? ` · ${t("dựng bằng {model}", { model: shortModelName(graph.model) })}` : ""}
      </span>
    </button>
  );
}

function TitleEditor({ paper, onDone }: { paper: PaperRecord; onDone(): void }) {
  const [value, setValue] = useState(paper.title);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const save = async () => {
    const title = value.replace(/\s+/g, " ").trim();
    if (!title || title === paper.title) return onDone();
    setBusy(true);
    await renamePaper(paper.id, title);
    setBusy(false);
    onDone();
  };
  return (
    <div class="pv-title-edit">
      <textarea
        ref={ref}
        rows={3}
        value={value}
        disabled={busy}
        aria-label={t("Tên bài")}
        maxLength={300}
        onInput={(e) => setValue((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") onDone();
        }}
        onBlur={() => void save()}
      />
      <div class="pv-title-hint">{t("Enter để lưu, Esc để hủy. Tên bạn đặt sẽ không bị AI đổi lại.")}</div>
    </div>
  );
}

function PaperPreview({ info, paper }: { info: LibraryInfo; paper: PaperRecord }) {
  const [editing, setEditing] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const request = useStore(previewRequest);

  useEffect(() => {
    setEditing(false);
    setConfirmTrash(false);
  }, [paper.id]);

  useEffect(() => {
    if (!request || request.id !== paper.id) return;
    previewRequest.set(null);
    if (request.action === "rename") {
      setConfirmTrash(false);
      setEditing(true);
    } else {
      setEditing(false);
      setConfirmTrash(true);
    }
  }, [request, paper.id]);

  const folderPath = paper.folder ? paper.folder.replaceAll("/", " › ") : t("Chưa xếp thư mục");
  const byline = [paper.authors, paper.year].filter(Boolean).join(" — ");

  return (
    <aside class="preview" aria-label={t("Bài đang chọn")}>
      <div class="pv-head">
        <div class="pv-folder">
          <Flag color={folderColor(paper.folder)} small />
          <span>{folderPath}</span>
        </div>
        {editing ? (
          <TitleEditor paper={paper} onDone={() => setEditing(false)} />
        ) : (
          <h2 class="pv-title">
            <span>{paper.title}</span>
            <button class="icon-btn pv-rename" title={t("Đổi tên (F2)")} aria-label={t("Đổi tên bài")} onClick={() => setEditing(true)}>
              <Icon name="pencil" size={14} />
            </button>
          </h2>
        )}
        <div class="pv-authors">{byline || paperByline(paper)}</div>
      </div>
      <div class="pv-scroll">
        {paper.oneLiner && <p class="pv-oneliner">{paper.oneLiner}</p>}
        <GraphBox paper={paper} />
        <dl class="pv-stats">
          <dt>{t("Hỏi đáp")}</dt>
          <dd>{paper.turns ? t("{n} lượt", { n: paper.turns }) : t("Chưa hỏi")}</dd>
          <dt>{t("Chú thích")}</dt>
          <dd>{paper.annotations ? paper.annotations : t("Chưa có")}</dd>
          <dt>File</dt>
          <dd class="pv-file" title={paper.fileName}>
            {paper.fileName} · {formatSize(paper.size)}
          </dd>
        </dl>
      </div>
      {confirmTrash ? (
        <InlineConfirm
          message={<>{rich(t("Đưa file <name/> vào Thùng rác? Hỏi đáp và chú thích vẫn giữ cho tới khi bạn dọn dữ liệu."), { name: () => <b>{paper.fileName}</b> })}</>}
          confirmLabel={t("Đưa vào Thùng rác")}
          onConfirm={async () => {
            await trashPaper(paper);
            setConfirmTrash(false);
          }}
          onCancel={() => setConfirmTrash(false)}
        />
      ) : (
        <div class="pv-actions">
          <button class="btn is-primary" onClick={() => openPaper(paper.id, { title: paper.title })}>
            <Icon name="book-open" size={16} /> {t("Đọc")}
          </button>
          <button class="btn" onClick={() => openGraph({ kind: "paper", id: paper.id }, "details")}>
            <Icon name="waypoints" size={16} /> {t("Xem trong Đồ thị")}
          </button>
          <MenuButton entries={() => paperMenuEntries(paper, info)} label={t("Thao tác khác với bài")} align="right" />
        </div>
      )}
    </aside>
  );
}

function ScopeSummary({ info, scope, papers }: { info: LibraryInfo; scope: LibraryScope; papers: PaperRecord[] }) {
  const remote = useRemote();
  const touch = useTouchFirst();
  const withGraph = papers.filter((p) => p.concepts).length;
  const asked = papers.filter((p) => p.turns).length;
  const folder = scope.kind === "folder" ? scope.path : "";
  const path = folderAbsPath(info, folder);
  return (
    <aside class="preview is-summary" aria-label={t("Thư mục đang xem")}>
      <div class="pv-head">
        <div class="pv-folder">
          {scope.kind === "folder" ? <Flag color={folderColor(scope.path)} small /> : <Icon name={scope.kind === "all" ? "files" : "inbox"} size={15} />}
          <span>{scope.kind === "folder" ? scope.path.replaceAll("/", " › ") : t("Thư viện")}</span>
        </div>
        <h2 class="pv-title">
          <span>{scopeLabel(scope)}</span>
        </h2>
      </div>
      <div class="pv-scroll">
        <dl class="pv-stats">
          <dt>{t("Bài báo")}</dt>
          <dd>{papers.length}</dd>
          <dt>{t("Có đồ thị")}</dt>
          <dd>{withGraph}</dd>
          <dt>{t("Đã hỏi đáp")}</dt>
          <dd>{asked}</dd>
        </dl>
        {/* Đường dẫn trên ổ đĩa máy tính: trên iPad không chép hay mở được. */}
        {scope.kind !== "unfiled" && !remote && (
          <div class="pv-path">
            <div class="pv-path-label">{t("Trên ổ đĩa")}</div>
            <code title={path}>{path}</code>
            <div class="pv-path-actions">
              <button
                class="btn is-small"
                onClick={async () => showToast((await copyText(path)) ? t("Đã chép đường dẫn.") : t("Không chép được."), { timeout: 2000 })}
              >
                <Icon name="copy" size={14} /> {t("Chép đường dẫn")}
              </button>
              <button class="btn is-small" onClick={() => void revealFolder(folder)}>
                <Icon name="folder-open" size={14} /> {t("Mở")}
              </button>
            </div>
          </div>
        )}
        <EmptyState icon="mouse-pointer-2" title={t("Chọn một bài")} compact>
          {touch
            ? t("Chạm vào một bài để xem tóm tắt một câu và đồ thị nhỏ của bài. Chạm hai lần (hay nút Đọc) để mở bài trong tab mới; nút ⋯ ở cuối dòng có thêm thao tác.")
            : t("Bấm vào một bài để xem tóm tắt một câu và đồ thị nhỏ của bài. Bấm đúp (hay Enter) để mở bài trong tab mới.")}
        </EmptyState>
      </div>
      <div class="pv-actions">
        <button class="btn" disabled={!papers.length} onClick={() => openGraph(scope, "details")}>
          <Icon name="waypoints" size={16} /> {scope.kind === "folder" ? t("Đồ thị thư mục") : t("Đồ thị chung")}
        </button>
        <button class="btn" disabled={!papers.length} onClick={() => openGraph(scope, "ask")} title={t("Hỏi AI về các bài ở đây (dựa vào ghi chú và đồ thị, không gửi lại PDF)")}>
          <Icon name="messages-square" size={16} /> {t("Hỏi các bài")}
        </button>
      </div>
    </aside>
  );
}

export function PreviewPane({ info, paper, scope, scopePapers }: { info: LibraryInfo; paper: PaperRecord | null; scope: LibraryScope; scopePapers: PaperRecord[] }) {
  if (paper) return <PaperPreview info={info} paper={paper} />;
  return <ScopeSummary info={info} scope={scope} papers={scopePapers} />;
}

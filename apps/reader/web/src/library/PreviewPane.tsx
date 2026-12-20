/*
 * Khung bên phải tab Thư viện: bài đang chọn (tên, tác giả, tóm tắt một câu, đồ thị nhỏ, số liệu, thao tác)
 * hoặc, khi chưa chọn bài, tóm tắt thư mục đang xem.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { type LibraryInfo, type LibraryScope, type PaperRecord, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { MiniGraph } from "../graph/MiniGraph.tsx";
import { graphModelSetting, usePaperGraph } from "../graph/paperGraph.ts";
import { Icon } from "../Icon.tsx";
import { appStatus, showToast, useStore } from "../store.ts";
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
        <Spinner label="Đang tải đồ thị" />
      </div>
    );
  }
  const graph = info.graph;
  if (job === "queued" || job === "running") {
    return (
      <div class="pv-graph is-empty">
        <Spinner />
        <span>{job === "queued" ? "Đang chờ tới lượt dựng đồ thị nhỏ…" : "Claude đang trích khái niệm của bài…"}</span>
      </div>
    );
  }
  if (job === "error") {
    return (
      <div class="pv-graph is-error">
        <div class="pv-graph-msg">
          <Icon name="triangle-exclamation-point" size={16} />
          <span>{info.job.message ?? "Chưa dựng được đồ thị nhỏ."}</span>
        </div>
        <button class="btn is-small" disabled={sending} onClick={() => void build()}>
          <Icon name="rotate-ccw" size={14} /> Thử lại
        </button>
      </div>
    );
  }
  if (!graph) {
    return (
      <div class="pv-graph is-empty is-none">
        <span>
          Chưa có đồ thị. Đồ thị nhỏ <b>tự dựng sau câu trả lời đầu tiên</b> khi bạn hỏi về bài này.
        </span>
        <button class="btn is-small" disabled={sending} onClick={() => void build()} title="Claude đọc bài và trích các khái niệm chính">
          <Icon name="waypoints" size={14} /> Dựng ngay
        </button>
      </div>
    );
  }
  return (
    <button class="pv-graph" onClick={() => openGraph({ kind: "paper", id: paper.id }, "details")} title="Mở trong màn hình Đồ thị">
      <MiniGraph graph={graph} title={paper.title} />
      <span class="pv-cap">
        Đồ thị nhỏ · {graph.concepts.length} khái niệm{graph.model ? ` · dựng bằng ${shortModelName(graph.model)}` : ""}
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
        aria-label="Tên bài"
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
      <div class="pv-title-hint">Enter để lưu, Esc để hủy. Tên bạn đặt sẽ không bị Claude đổi lại.</div>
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

  const folderPath = paper.folder ? paper.folder.replaceAll("/", " › ") : "Chưa xếp thư mục";
  const byline = [paper.authors, paper.year].filter(Boolean).join(" — ");

  return (
    <aside class="preview" aria-label="Bài đang chọn">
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
            <button class="icon-btn pv-rename" title="Đổi tên (F2)" aria-label="Đổi tên bài" onClick={() => setEditing(true)}>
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
          <dt>Hỏi đáp</dt>
          <dd>{paper.turns ? `${paper.turns} lượt` : "Chưa hỏi"}</dd>
          <dt>Chú thích</dt>
          <dd>{paper.annotations ? paper.annotations : "Chưa có"}</dd>
          <dt>File</dt>
          <dd class="pv-file" title={paper.fileName}>
            {paper.fileName} · {formatSize(paper.size)}
          </dd>
        </dl>
      </div>
      {confirmTrash ? (
        <InlineConfirm
          message={
            <>
              Đưa file <b>{paper.fileName}</b> vào Thùng rác? Hỏi đáp và chú thích vẫn giữ cho tới khi bạn dọn dữ liệu.
            </>
          }
          confirmLabel="Đưa vào Thùng rác"
          onConfirm={async () => {
            await trashPaper(paper);
            setConfirmTrash(false);
          }}
          onCancel={() => setConfirmTrash(false)}
        />
      ) : (
        <div class="pv-actions">
          <button class="btn is-primary" onClick={() => openPaper(paper.id, { title: paper.title })}>
            <Icon name="book-open" size={16} /> Đọc
          </button>
          <button class="btn" onClick={() => openGraph({ kind: "paper", id: paper.id }, "details")}>
            <Icon name="waypoints" size={16} /> Xem trong Đồ thị
          </button>
          <MenuButton entries={() => paperMenuEntries(paper, info)} label="Thao tác khác với bài" align="right" />
        </div>
      )}
    </aside>
  );
}

function ScopeSummary({ info, scope, papers }: { info: LibraryInfo; scope: LibraryScope; papers: PaperRecord[] }) {
  const withGraph = papers.filter((p) => p.concepts).length;
  const asked = papers.filter((p) => p.turns).length;
  const folder = scope.kind === "folder" ? scope.path : "";
  const path = folderAbsPath(info, folder);
  return (
    <aside class="preview is-summary" aria-label="Thư mục đang xem">
      <div class="pv-head">
        <div class="pv-folder">
          {scope.kind === "folder" ? <Flag color={folderColor(scope.path)} small /> : <Icon name={scope.kind === "all" ? "files" : "inbox"} size={15} />}
          <span>{scope.kind === "folder" ? scope.path.replaceAll("/", " › ") : "Thư viện"}</span>
        </div>
        <h2 class="pv-title">
          <span>{scopeLabel(scope)}</span>
        </h2>
      </div>
      <div class="pv-scroll">
        <dl class="pv-stats">
          <dt>Bài báo</dt>
          <dd>{papers.length}</dd>
          <dt>Có đồ thị</dt>
          <dd>{withGraph}</dd>
          <dt>Đã hỏi đáp</dt>
          <dd>{asked}</dd>
        </dl>
        {scope.kind !== "unfiled" && (
          <div class="pv-path">
            <div class="pv-path-label">Trên ổ đĩa</div>
            <code title={path}>{path}</code>
            <div class="pv-path-actions">
              <button
                class="btn is-small"
                onClick={async () => showToast((await copyText(path)) ? "Đã chép đường dẫn." : "Không chép được.", { timeout: 2000 })}
              >
                <Icon name="copy" size={14} /> Chép đường dẫn
              </button>
              <button class="btn is-small" onClick={() => void revealFolder(folder)}>
                <Icon name="folder-open" size={14} /> Mở
              </button>
            </div>
          </div>
        )}
        <EmptyState icon="mouse-pointer-2" title="Chọn một bài" compact>
          Bấm vào một bài để xem tóm tắt một câu và đồ thị nhỏ của bài. Bấm đúp (hay Enter) để mở bài trong tab mới.
        </EmptyState>
      </div>
      <div class="pv-actions">
        <button class="btn" disabled={!papers.length} onClick={() => openGraph(scope, "details")}>
          <Icon name="waypoints" size={16} /> Đồ thị {scope.kind === "folder" ? "thư mục" : "chung"}
        </button>
        <button class="btn" disabled={!papers.length} onClick={() => openGraph(scope, "ask")} title="Hỏi Claude về các bài ở đây (dựa vào ghi chú và đồ thị, không gửi lại PDF)">
          <Icon name="messages-square" size={16} /> Hỏi các bài
        </button>
      </div>
    </aside>
  );
}

export function PreviewPane({ info, paper, scope, scopePapers }: { info: LibraryInfo; paper: PaperRecord | null; scope: LibraryScope; scopePapers: PaperRecord[] }) {
  if (paper) return <PaperPreview info={info} paper={paper} />;
  return <ScopeSummary info={info} scope={scope} papers={scopePapers} />;
}

/*
 * Màn hình Đồ thị: chọn phạm vi ở bên trái (cả thư viện, một thư mục, một bài), đồ thị tương tác ở giữa,
 * bên phải là "Chi tiết" (bài hay khái niệm đang chọn) và "Hỏi" (hỏi các bài trong thư mục).
 * Màn hình hẹp (iPad dựng đứng): hai cột bên thành ngăn kéo, mở bằng nút trên thanh đồ thị.
 */
import type { Ref } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { GraphOverviewResponse } from "../../../shared/graph.ts";
import { CONCEPT_KIND_LABELS } from "../../../shared/graph.ts";
import { type GraphView as GraphViewData, VIEW_RELATION_LABELS, type ViewNode } from "../../../shared/graphView.ts";
import { t } from "../../../shared/i18n.ts";
import { type LibraryInfo, type LibraryScope, type PaperRecord, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { onServerEvent } from "../events.ts";
import { Icon } from "../Icon.tsx";
import { FolderTree } from "../library/FolderTree.tsx";
import { AskPanel } from "../library/LibraryChat.tsx";
import { folderColor, library, papersIn, scopeLabel } from "../library/libraryStore.ts";
import { GraphCell } from "../library/PaperList.tsx";
import { graphModelSetting } from "./paperGraph.ts";
import { PlanFooter } from "../settings/ClaudeStatus.tsx";
import { showToast, useStore } from "../store.ts";
import { useNarrow, useTouchFirst } from "../touch.ts";
import { EmptyState, Flag, Spinner } from "../ui.tsx";
import { foldText } from "../util.ts";
import { type GraphScope, openPaper, selectPaper, setFolder, setGraphPanel, setGraphScope, showLibrary, workspace } from "../workspace.ts";
import { KIND_COLORS, KIND_ORDER, kindColor } from "./colors.ts";
import { ForceGraph } from "./ForceGraph.ts";

function graphScopeKey(scope: GraphScope): string {
  if (scope.kind === "paper") return `paper:${scope.id}`;
  return scope.kind === "folder" ? `folder:${scope.path.toLowerCase()}` : scope.kind;
}

/** Phạm vi thư viện chứa phạm vi đồ thị (một bài thì là thư mục của bài). */
function treeScopeOf(scope: GraphScope, info: LibraryInfo | null): LibraryScope {
  if (scope.kind !== "paper") return scope;
  const paper = info?.papers.find((p) => p.id === scope.id);
  if (!paper) return { kind: "all" };
  return paper.folder ? { kind: "folder", path: paper.folder } : { kind: "unfiled" };
}

// ---------- Khung chi tiết ----------

function PaperDetails({ node, paper, inPaperScope }: { node: ViewNode; paper?: PaperRecord; inPaperScope: boolean }) {
  const id = node.paperId!;
  const folder = paper?.folder ?? node.folder ?? "";
  return (
    <div class="detail">
      <div class="detail-kicker">
        <Flag color={folderColor(folder)} small /> {folder ? folder.replaceAll("/", " › ") : t("Chưa xếp thư mục")}
      </div>
      <h2 class="detail-title">{paper?.title ?? node.label}</h2>
      {(node.authors || node.year) && <div class="detail-sub">{[node.authors, node.year].filter(Boolean).join(" — ")}</div>}
      {node.oneLiner && <p class="detail-text">{node.oneLiner}</p>}
      <dl class="pv-stats">
        <dt>{t("Đồ thị")}</dt>
        <dd>{paper ? <GraphCell paper={paper} /> : node.hasGraph ? t("Có") : t("Chưa có")}</dd>
        <dt>{t("Nối với")}</dt>
        <dd>{t("{n} điểm", { n: node.degree })}</dd>
        {paper?.turns ? (
          <>
            <dt>{t("Hỏi đáp")}</dt>
            <dd>{t("{n} lượt", { n: paper.turns })}</dd>
          </>
        ) : null}
      </dl>
      <div class="detail-actions">
        <button class="btn is-primary" onClick={() => openPaper(id, { title: paper?.title ?? node.label })}>
          <Icon name="book-open" size={16} /> {t("Đọc")}
        </button>
        {!inPaperScope && (
          <button class="btn" onClick={() => setGraphScope({ kind: "paper", id })}>
            <Icon name="crosshair" size={16} /> {t("Chỉ bài này")}
          </button>
        )}
        <button
          class="btn"
          title={t("Hiện bài trong tab Thư viện")}
          onClick={() => {
            setFolder(folder ? { kind: "folder", path: folder } : { kind: "unfiled" });
            selectPaper(id);
            showLibrary();
          }}
        >
          <Icon name="library" size={16} /> {t("Trong thư viện")}
        </button>
      </div>
    </div>
  );
}

function ConceptDetails({ node, view, onPick }: { node: ViewNode; view: GraphViewData; onPick(id: string): void }) {
  const byId = useMemo(() => new Map(view.nodes.map((n) => [n.id, n])), [view]);
  const links = view.edges
    .filter((e) => e.source === node.id || e.target === node.id)
    .map((e) => {
      const other = byId.get(e.source === node.id ? e.target : e.source);
      const outgoing = e.source === node.id;
      return other ? { other, relation: t(VIEW_RELATION_LABELS[e.relation]), outgoing, inferred: e.inferred } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const papers = links.filter((l) => l.other.type === "paper");
  const concepts = links.filter((l) => l.other.type === "concept");
  return (
    <div class="detail">
      <div class="detail-kicker">
        <span class="kind-dot" style={{ "--c": kindColor(node.kind) }} /> {node.kind ? t(CONCEPT_KIND_LABELS[node.kind]) : t("Khái niệm")}
        {node.papers ? ` · ${t("{n} bài", { n: node.papers })}` : ""}
      </div>
      <h2 class="detail-title">{node.label}</h2>
      {node.aliases?.length ? <div class="detail-sub">{t("Còn gọi là: {aliases}", { aliases: node.aliases.join(", ") })}</div> : null}
      {node.definition && <p class="detail-text">{node.definition}</p>}
      {papers.length > 0 && (
        <div class="detail-group">
          <div class="detail-group-title">{t("Bài có khái niệm này")}</div>
          {papers.map((l) => (
            <button class="detail-link" onClick={() => onPick(l.other.id)} onDblClick={() => openPaper(l.other.paperId!, { title: l.other.label })} title={t("Bấm để chọn, bấm đúp để mở bài")}>
              <Icon name="file-text" size={14} />
              <span class="detail-link-label">{l.other.label}</span>
              <span class="detail-link-rel">{l.relation}</span>
            </button>
          ))}
        </div>
      )}
      {concepts.length > 0 && (
        <div class="detail-group">
          <div class="detail-group-title">{t("Liên quan")}</div>
          {concepts.map((l) => (
            <button class={`detail-link${l.inferred ? " is-inferred" : ""}`} onClick={() => onPick(l.other.id)} title={l.inferred ? t("Suy ra (bài không viết thẳng ra)") : undefined}>
              <span class="kind-dot" style={{ "--c": kindColor(l.other.kind) }} />
              <span class="detail-link-rel">{l.outgoing ? l.relation : `← ${l.relation}`}</span>
              <span class="detail-link-label">{l.other.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ScopeDetails({ scope, view, overview, onBuilt }: { scope: LibraryScope; view: GraphViewData | null; overview: GraphOverviewResponse | null; onBuilt(): void }) {
  const touch = useTouchFirst();
  const [sending, setSending] = useState(false);
  const buildAll = async () => {
    setSending(true);
    try {
      const { count } = await api.buildAllGraphs(graphModelSetting(), scope);
      showToast(count ? t("Đã xếp {n} bài vào hàng đợi dựng đồ thị.", { n: count }) : t("Không có bài nào cần dựng."));
      onBuilt();
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    } finally {
      setSending(false);
    }
  };
  return (
    <div class="detail">
      <div class="detail-kicker">
        {scope.kind === "folder" ? <Flag color={folderColor(scope.path)} small /> : <Icon name={scope.kind === "all" ? "files" : "inbox"} size={14} />}
        {scope.kind === "folder" ? t("Đồ thị thư mục") : t("Đồ thị")}
      </div>
      <h2 class="detail-title">{scopeLabel(scope)}</h2>
      {view && (
        <dl class="pv-stats">
          <dt>{t("tiêu đề|Bài báo")}</dt>
          <dd>{view.papers}</dd>
          <dt>{t("Có đồ thị")}</dt>
          <dd>{view.papersWithGraph}</dd>
          <dt>{t("tiêu đề|Khái niệm")}</dt>
          <dd>
            {view.concepts}
            {view.hiddenConcepts > 0 && <span class="is-muted"> ({t("{n} đang ẩn", { n: view.hiddenConcepts })})</span>}
          </dd>
        </dl>
      )}
      {overview?.running && (
        <div class="detail-job">
          <Spinner /> {t("Đang dựng: {title}", { title: overview.running.title })}
          {overview.queued > 0 && ` (${t("còn {n} bài chờ", { n: overview.queued })})`}
          <button class="btn is-small" onClick={() => void api.cancelGraphs().then(onBuilt)}>
            {t("Hủy")}
          </button>
        </div>
      )}
      {!overview?.running && (overview?.candidates ?? 0) > 0 && (
        <div class="detail-build">
          <p class="detail-text">
            {t("{n} bài đã tóm tắt hoặc hỏi đáp nhưng chưa có đồ thị. AI dựng từ ghi chú đã lưu (không gửi lại PDF).", { n: overview!.candidates })}
          </p>
          <div class="detail-actions">
            <button class="btn" disabled={sending} onClick={() => void buildAll()} title={t("Model dựng đồ thị đổi được trong Cài đặt")}>
              <Icon name="waypoints" size={16} /> {t("Dựng cho {n} bài", { n: overview!.candidates })}
            </button>
            <span class="detail-note">{t("bằng {model}", { model: shortModelName(graphModelSetting()) || t("model mặc định") })}</span>
          </div>
        </div>
      )}
      {overview && overview.topics.length > 0 && (
        <div class="detail-group">
          <div class="detail-group-title">{t("Chủ đề")}</div>
          <div class="topics">
            {overview.topics.slice(0, 14).map((topic) => (
              <span class="topic">
                {topic.label} <span class="topic-count">{topic.papers}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <p class="detail-hint">
        {touch
          ? t("Chạm vào một điểm để xem chi tiết, chạm hai lần vào bài để mở. Chụm hai ngón để phóng to, kéo nền để di chuyển.")
          : t("Bấm vào một điểm để xem chi tiết, bấm đúp vào bài để mở. Lăn chuột để phóng to, kéo nền để di chuyển.")}
      </p>
    </div>
  );
}

function Legend({ view, boxRef }: { view: GraphViewData; boxRef: Ref<HTMLDivElement> }) {
  const kinds = new Set(view.nodes.filter((n) => n.type === "concept").map((n) => n.kind ?? "concept"));
  const inferred = view.edges.some((e) => e.inferred);
  const ungraphed = view.nodes.some((n) => n.type === "paper" && !n.hasGraph);
  return (
    <div class="legend" aria-label={t("Chú giải")} ref={boxRef}>
      <span class="legend-item">
        <span class="legend-dot is-paper" /> {t("Bài báo")}
      </span>
      {ungraphed && (
        <span class="legend-item">
          <span class="legend-dot is-paper is-hollow" /> {t("Chưa có đồ thị")}
        </span>
      )}
      {KIND_ORDER.filter((k) => kinds.has(k)).map((k) => (
        <span class="legend-item" key={k}>
          <span class="legend-dot" style={{ "--c": KIND_COLORS[k] }} /> {t(CONCEPT_KIND_LABELS[k])}
        </span>
      ))}
      {inferred && (
        <span class="legend-item">
          <span class="legend-line" /> {t("suy ra")}
        </span>
      )}
    </div>
  );
}

// ---------- Màn hình ----------

export function GraphView({ visible }: { visible: boolean }) {
  const w = useStore(workspace);
  const { info } = useStore(library);
  const scope = w.graphScope;
  const key = graphScopeKey(scope);
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<ForceGraph | null>(null);
  const [view, setView] = useState<GraphViewData | null>(null);
  const [overview, setOverview] = useState<GraphOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [shared, setShared] = useState<boolean | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tick, setTick] = useState(0);
  const viewKey = useRef("");
  const legendRef = useRef<HTMLDivElement>(null);
  const hasLegend = !!view && view.nodes.length > 0;
  const narrow = useNarrow();
  const [treeOpen, setTreeOpen] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);

  const treeScope = treeScopeOf(scope, info);
  const scopePaper = scope.kind === "paper" ? info?.papers.find((p) => p.id === scope.id) : undefined;
  const listPapers = useMemo(() => (info ? papersIn(info, treeScope).sort((a, b) => a.title.localeCompare(b.title, "vi")) : []), [info, graphScopeKey(treeScope)]);

  // Tạo đồ thị canvas một lần.
  useEffect(() => {
    const graph = new ForceGraph(containerRef.current!, {
      onSelect: (node) => setSelectedId(node?.id ?? null),
      onOpen: (node) => {
        if (node.type === "paper" && node.paperId) openPaper(node.paperId, { title: node.label });
        else graph.centerOn(node.id);
      },
    });
    graphRef.current = graph;
    return () => {
      graph.destroy();
      graphRef.current = null;
    };
  }, []);

  useEffect(() => {
    graphRef.current?.setActive(visible);
    if (visible) document.title = t("Đồ thị · Paper Reader");
  }, [visible]);

  // Màn hình rộng ra (xoay ngang): hai cột bên cố định, không còn ngăn kéo.
  useEffect(() => {
    if (narrow) return;
    setTreeOpen(false);
    setSideOpen(false);
  }, [narrow]);
  // Màn hình hẹp: chọn một điểm thì mở ngăn kéo chi tiết; mở màn hình để hỏi thì mở ngăn kéo hỏi đáp.
  useEffect(() => {
    if (narrow && selectedId) setSideOpen(true);
  }, [selectedId]);
  useEffect(() => {
    if (narrow && w.graphPanel === "ask") setSideOpen(true);
  }, [w.graphPanel]);

  // Đổi phạm vi: bỏ chọn, về chế độ "tự động" của bộ lọc khái niệm dùng chung.
  useEffect(() => {
    setShared(undefined);
    setSelectedId(null);
    setQuery("");
  }, [key]);

  // Tải đồ thị của phạm vi.
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const target = scope.kind === "paper" ? { paperId: scope.id } : { scope };
    setLoading(true);
    api.graphView(target, scope.kind === "paper" ? undefined : shared, controller.signal).then(
      (next) => {
        setView(next);
        setError(null);
        setLoading(false);
      },
      (e: Error) => {
        if (controller.signal.aborted) return;
        setError(e.message);
        setLoading(false);
      },
    );
    if (scope.kind !== "paper") api.graphOverview(scope).then(setOverview, () => setOverview(null));
    else setOverview(null);
    return () => controller.abort();
  }, [key, shared, visible, tick]);

  // Máy chủ báo đồ thị hay thư viện đổi: tải lại (gom các sự kiện liền nhau).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onServerEvent((event) => {
      // Chỉ thư viện và đồ thị đổi mới cần tải lại (cài đặt, "Dùng trên iPad"… thì không).
      if (event.type !== "graph" && event.type !== "library") return;
      if (event.type === "graph" && scope.kind === "paper" && event.paperId !== scope.id) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setTick((n) => n + 1), 500);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [key]);

  // Đưa dữ liệu vào canvas. Phạm vi khác (hay đổi bộ lọc) thì căn lại khung nhìn; bản cập nhật của phạm vi đang xem thì giữ nguyên.
  useEffect(() => {
    const graph = graphRef.current;
    if (!graph || !view) return;
    const k = `${key}|${view.sharedOnly}`;
    const fresh = viewKey.current !== k;
    viewKey.current = k;
    graph.setData(view, fresh);
    if (selectedId && !view.nodes.some((n) => n.id === selectedId)) setSelectedId(null);
  }, [view]);

  useEffect(() => {
    graphRef.current?.setSelected(selectedId);
  }, [selectedId]);

  // Chú giải nổi ở đáy khung: tự căn thì chừa chỗ cho nó.
  useLayoutEffect(() => {
    const graph = graphRef.current;
    const el = legendRef.current;
    if (!graph) return;
    if (!hasLegend || !el) {
      graph.setInsets({ bottom: 0 });
      return;
    }
    const update = () => graph.setInsets({ bottom: el.offsetHeight + 20 });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasLegend]);

  // Tìm điểm theo tên.
  const matches = useMemo(() => {
    const q = foldText(query.trim());
    if (!q || !view) return [];
    return view.nodes.filter((n) => foldText(`${n.label} ${(n.aliases ?? []).join(" ")}`).includes(q));
  }, [query, view]);
  useEffect(() => {
    graphRef.current?.setHighlight(matches.length ? new Set(matches.map((n) => n.id)) : null);
  }, [matches]);

  const pick = (id: string) => {
    setSelectedId(id);
    graphRef.current?.centerOn(id);
  };

  const selectedNode = selectedId ? view?.nodes.find((n) => n.id === selectedId) : undefined;
  // Đồ thị một bài: chưa chọn điểm nào thì khung Chi tiết hiện chính bài đó.
  const scopePaperNode = scope.kind === "paper" ? view?.nodes.find((n) => n.id === `p:${scope.id}`) : undefined;
  const papersById = useMemo(() => new Map((info?.papers ?? []).map((p) => [p.id, p])), [info]);

  let overlay = null;
  if (error) {
    overlay = (
      <EmptyState
        icon="triangle-exclamation-point"
        title={t("Không tải được đồ thị")}
        actions={
          <button class="btn" onClick={() => setTick((n) => n + 1)}>
            <Icon name="refresh-cw" size={15} /> {t("Thử lại")}
          </button>
        }
      >
        {error}
      </EmptyState>
    );
  } else if (view && view.papers === 0) {
    overlay = (
      <EmptyState icon="inbox" title={t("Chưa có bài nào ở đây")}>
        {t("Chọn thư mục khác ở cột bên trái, hoặc thêm bài ở tab Thư viện.")}
      </EmptyState>
    );
  } else if (view && view.papersWithGraph === 0) {
    overlay =
      scope.kind === "paper" ? (
        <EmptyState
          icon="waypoints"
          title={t("Bài này chưa có đồ thị")}
          actions={
            <button class="btn is-primary" onClick={() => openPaper(scope.id, { title: scopePaper?.title })}>
              <Icon name="book-open" size={16} /> {t("Mở bài để hỏi")}
            </button>
          }
        >
          {t("Đồ thị nhỏ tự dựng sau câu trả lời đầu tiên khi bạn hỏi về bài (tắt được trong Cài đặt).")}
        </EmptyState>
      ) : (
        <EmptyState icon="waypoints" title={t("Chưa bài nào ở đây có đồ thị")}>
          {t("Mở một bài và hỏi AI: đồ thị nhỏ của bài tự dựng sau câu trả lời đầu tiên. Các bài dùng chung khái niệm sẽ nối với nhau thành đồ thị lớn của thư mục.")}
        </EmptyState>
      );
  }

  const title = scope.kind === "paper" ? (scopePaper?.title ?? t("Bài báo")) : scopeLabel(scope);

  return (
    <div class={`graph-screen${narrow && treeOpen ? " is-tree-open" : ""}${narrow && sideOpen ? " is-side-open" : ""}`}>
      {info && (
        <FolderTree
          info={info}
          selected={treeScope}
          onSelect={(s) => {
            setGraphScope(s);
            setTreeOpen(false);
          }}
          label={t("Phạm vi đồ thị")}
          footer={<PlanFooter />}
        >
          {listPapers.length > 0 && (
            <div class="scope-papers">
              <div class="scope-papers-title">{treeScope.kind === "all" ? t("Bài trong thư viện") : t("Bài trong “{name}”", { name: scopeLabel(treeScope) })}</div>
              {listPapers.map((p) => (
                <button
                  key={p.id}
                  data-id={p.id}
                  class={`scope-paper${scope.kind === "paper" && scope.id === p.id ? " is-selected" : ""}`}
                  title={p.title}
                  onClick={() => {
                    setGraphScope(scope.kind === "paper" && scope.id === p.id ? treeScope : { kind: "paper", id: p.id });
                    setTreeOpen(false);
                  }}
                >
                  <Icon name={p.concepts ? "waypoints" : "file-text"} size={14} />
                  <span>{p.title}</span>
                </button>
              ))}
            </div>
          )}
        </FolderTree>
      )}
      {narrow && treeOpen && <div class="drawer-scrim" aria-hidden="true" onClick={() => setTreeOpen(false)} />}
      <section class="graph-main" aria-label={t("Đồ thị: {title}", { title })}>
        <div class="graph-bar">
          <div class="graph-title">
            {narrow && (
              <button class="icon-btn drawer-toggle" title={t("Phạm vi đồ thị")} aria-label={t("Hiện phạm vi đồ thị")} aria-expanded={treeOpen} onClick={() => setTreeOpen((open) => !open)}>
                <Icon name="panel-left-open" size={18} />
              </button>
            )}
            {scope.kind === "paper" && (
              <button class="icon-btn" title={t("Về đồ thị thư mục")} aria-label={t("Về đồ thị thư mục")} onClick={() => setGraphScope(treeScope)}>
                <Icon name="chevron-left" size={17} />
              </button>
            )}
            <div>
              <h1>{title}</h1>
              {view && (
                <div class="meta">
                  {scope.kind === "paper"
                    ? t("{n} khái niệm", { n: view.concepts })
                    : t("{papers} · {graphs} có đồ thị · {concepts}", {
                        papers: t("{n} bài", { n: view.papers }),
                        graphs: view.papersWithGraph,
                        concepts: t("{n} khái niệm", { n: view.concepts }),
                      })}
                  {loading && ` · ${t("đang tải…")}`}
                </div>
              )}
            </div>
          </div>
          <div class="graph-tools">
            <label class="search is-compact">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={query}
                placeholder={t("Tìm khái niệm, bài")}
                aria-label={t("Tìm trong đồ thị")}
                onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && matches[0]) pick(matches[0].id);
                  if (e.key === "Escape") setQuery("");
                }}
              />
              {query && <span class="search-count">{matches.length}</span>}
            </label>
            {scope.kind !== "paper" && view && view.papersWithGraph > 1 && (
              <label class="toggle is-compact" title={t("Chỉ giữ các khái niệm có ở từ 2 bài trở lên (thư mục lớn tự bật)")}>
                <input type="checkbox" role="switch" checked={view.sharedOnly} onChange={(e) => setShared((e.target as HTMLInputElement).checked)} />
                <span class="toggle-track" aria-hidden="true">
                  <span class="toggle-thumb" />
                </span>
                <span>{t("Chỉ khái niệm dùng chung")}</span>
              </label>
            )}
            <div class="btn-group" role="group" aria-label={t("Thu phóng")}>
              <button class="icon-btn" title={t("Thu nhỏ (−)")} aria-label={t("Thu nhỏ")} onClick={() => graphRef.current?.zoomBy(0.8)}>
                <Icon name="zoom-out" size={16} />
              </button>
              <button class="icon-btn" title={t("Phóng to (+)")} aria-label={t("Phóng to")} onClick={() => graphRef.current?.zoomBy(1.25)}>
                <Icon name="zoom-in" size={16} />
              </button>
              <button class="icon-btn" title={t("Vừa màn hình (0)")} aria-label={t("Vừa màn hình")} onClick={() => graphRef.current?.fit(true)}>
                <Icon name="maximize" size={16} />
              </button>
            </div>
            {narrow && (
              <button
                class="icon-btn drawer-toggle"
                title={t("Chi tiết và hỏi đáp")}
                aria-label={t("Hiện chi tiết và hỏi đáp")}
                aria-expanded={sideOpen}
                onClick={() => setSideOpen((open) => !open)}
              >
                <Icon name="panel-right-open" size={18} />
              </button>
            )}
          </div>
        </div>
        <div class="graph-stage">
          <div class="graph-canvas-wrap" ref={containerRef} />
          {loading && !view && (
            <div class="graph-overlay is-plain">
              <Spinner label={t("Đang tải đồ thị")} />
            </div>
          )}
          {overlay && <div class="graph-overlay">{overlay}</div>}
          {view && hasLegend && <Legend view={view} boxRef={legendRef} />}
        </div>
      </section>
      <aside class="graph-side" aria-label={t("Chi tiết và hỏi đáp")}>
        <div class="graph-side-head">
          <div class="seg" role="tablist" aria-label={t("Khung bên phải")}>
            <button role="tab" aria-selected={w.graphPanel === "details"} class={w.graphPanel === "details" ? "is-active" : ""} onClick={() => setGraphPanel("details")}>
              <Icon name="info" size={15} /> {t("Chi tiết")}
            </button>
            <button role="tab" aria-selected={w.graphPanel === "ask"} class={w.graphPanel === "ask" ? "is-active" : ""} onClick={() => setGraphPanel("ask")}>
              <Icon name="messages-square" size={15} /> {t("Hỏi")}
            </button>
          </div>
          {narrow && (
            <button class="icon-btn drawer-close" title={t("Đóng")} aria-label={t("Đóng chi tiết và hỏi đáp")} onClick={() => setSideOpen(false)}>
              <Icon name="x" size={17} />
            </button>
          )}
        </div>
        <div class="graph-side-body">
          {w.graphPanel === "details" ? (
            <div class="graph-details">
              {selectedNode && view ? (
                selectedNode.type === "paper" ? (
                  <PaperDetails node={selectedNode} paper={papersById.get(selectedNode.paperId ?? "")} inPaperScope={scope.kind === "paper"} />
                ) : (
                  <ConceptDetails node={selectedNode} view={view} onPick={pick} />
                )
              ) : scope.kind === "paper" && scopePaperNode ? (
                <PaperDetails node={scopePaperNode} paper={papersById.get(scope.id)} inPaperScope />
              ) : scope.kind === "paper" ? (
                <div class="detail">
                  <p class="detail-hint">{t("Bấm vào một điểm để xem chi tiết.")}</p>
                </div>
              ) : (
                <ScopeDetails scope={scope} view={view} overview={overview} onBuilt={() => setTick((n) => n + 1)} />
              )}
            </div>
          ) : scope.kind === "paper" ? (
            <div class="graph-details">
              <EmptyState
                icon="message-circle-question-mark"
                title={t("Hỏi về một bài")}
                compact
                actions={
                  <>
                    <button class="btn is-primary" onClick={() => openPaper(scope.id, { title: scopePaper?.title })}>
                      <Icon name="book-open" size={16} /> {t("Mở bài để hỏi")}
                    </button>
                    <button class="btn" onClick={() => setGraphScope(treeScope)}>
                      <Icon name="messages-square" size={16} /> {t("Hỏi cả “{name}”", { name: scopeLabel(treeScope) })}
                    </button>
                  </>
                }
              >
                {t("Câu hỏi về riêng một bài nên hỏi trong tab đọc của bài: AI đọc cả bài và trích dẫn đúng trang.")}
              </EmptyState>
            </div>
          ) : (
            <AskPanel scope={scope} />
          )}
        </div>
      </aside>
    </div>
  );
}

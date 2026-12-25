/*
 * Tab "Đồ thị" ở thanh bên trình đọc: đồ thị nhỏ của bài (tự dựng sau câu trả lời đầu tiên),
 * chủ đề, danh sách khái niệm và quan hệ, dựng lại hoặc xóa.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import {
  CONCEPT_KIND_LABELS,
  CONCEPT_KINDS,
  effectiveTopics,
  type GraphConcept,
  type GraphSource,
  normalizeKey,
  PAPER_NODE,
  type PaperGraph,
  type PaperGraphInfo,
  RELATION_LABELS,
} from "../../../shared/graph.ts";
import { dateLocale, t } from "../../../shared/i18n.ts";
import { providerName, sameModel, shortModelName } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { kindColor } from "../graph/colors.ts";
import { MiniGraph } from "../graph/MiniGraph.tsx";
import { graphModelSetting, type PaperGraphState } from "../graph/paperGraph.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { providerFor } from "../models.tsx";
import { appStatus, showToast, useStore, useSubscribe } from "../store.ts";
import { EmptyState, InlineConfirm, Spinner } from "../ui.tsx";
import { openGraph, openSettings } from "../workspace.ts";
import type { ChatController } from "./chat.ts";

function PageChips({ pages, onGoToPage }: { pages: number[]; onGoToPage: (page: number) => void }) {
  if (!pages.length) return null;
  return (
    <>
      {pages.map((p) => (
        <button key={p} class="pr-cite" title={t("Tới trang {page}", { page: p })} onClick={() => onGoToPage(p)}>
          {t("tr. {page}", { page: p })}
        </button>
      ))}
    </>
  );
}

function TopicEditor({ info, paperId, onChange }: { info: PaperGraphInfo; paperId: string; onChange: (next: PaperGraphInfo) => void }) {
  const graph = info.graph!;
  const topics = effectiveTopics(graph);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async (next: string[] | null) => {
    setSaving(true);
    try {
      onChange(await api.setGraphTopics(paperId, next));
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    } finally {
      setSaving(false);
    }
  };
  const add = () => {
    const label = draft.trim();
    if (!label) return;
    // Gõ gần giống một chủ đề đã có thì dùng đúng tên đó, để các bài gom về cùng một cụm.
    const known = info.knownTopics.find((topic) => normalizeKey(topic) === normalizeKey(label));
    setDraft("");
    void save([...topics, known ?? label]);
  };

  return (
    <div class="gp-topics">
      {topics.map((topic) => (
        <span key={topic} class="topic">
          {topic}
          <button
            class="topic-x"
            title={t("Bỏ chủ đề này")}
            aria-label={t("Bỏ chủ đề {topic}", { topic })}
            disabled={saving}
            onClick={() => void save(topics.filter((x) => x !== topic))}
          >
            <Icon name="x" size={12} />
          </button>
        </span>
      ))}
      {!topics.length && <span class="gp-muted">{t("Chưa thuộc chủ đề nào.")}</span>}
      <input
        class="gp-topic-input"
        list={`gp-known-topics-${paperId}`}
        placeholder={t("Thêm chủ đề…")}
        aria-label={t("Thêm chủ đề")}
        value={draft}
        disabled={saving}
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape") setDraft("");
        }}
        onBlur={add}
      />
      <datalist id={`gp-known-topics-${paperId}`}>
        {info.knownTopics
          .filter((topic) => !topics.some((x) => normalizeKey(x) === normalizeKey(topic)))
          .map((topic) => (
            <option key={topic} value={topic} />
          ))}
      </datalist>
      {graph.userTopics && (
        <button class="link gp-small" disabled={saving} onClick={() => void save(null)} title={t("AI gợi ý: {topics}", { topics: graph.topics.join(", ") || t("(không có)") })}>
          {t("Dùng chủ đề AI gợi ý")}
        </button>
      )}
    </div>
  );
}

/** "Dựng từ … bằng …, ngày giờ." ở chân khung đồ thị (câu đầy đủ để dịch). */
function builtLine(graph: PaperGraph): string {
  const date = new Date(graph.builtAt).toLocaleString(dateLocale());
  const model = graph.model ? shortModelName(graph.model) : "";
  if (graph.source === "notes") {
    return model ? t("Dựng từ ghi chú đã lưu bằng {model}, {date}.", { model, date }) : t("Dựng từ ghi chú đã lưu, {date}.", { date });
  }
  return model ? t("Dựng từ cả bài bằng {model}, {date}.", { model, date }) : t("Dựng từ cả bài, {date}.", { date });
}

function ConceptList({ graph, onGoToPage }: { graph: PaperGraph; onGoToPage: (page: number) => void }) {
  return (
    <div class="gp-concepts">
      {CONCEPT_KINDS.map((kind) => {
        const list = graph.concepts.filter((c) => c.kind === kind);
        if (!list.length) return null;
        return (
          <div key={kind} class="gp-kind">
            <div class="gp-kind-title">
              <span class="kind-dot" style={{ "--c": kindColor(kind) }} />
              {t(CONCEPT_KIND_LABELS[kind])} <span class="gp-muted">{list.length}</span>
            </div>
            {list.map((c) => (
              <div key={c.id} class="gp-concept" data-concept={c.id}>
                <div class="gp-concept-head">
                  <span class="gp-concept-name">{c.label}</span>
                  {c.aliases.length > 0 && <span class="gp-muted"> ({c.aliases.join(", ")})</span>} <PageChips pages={c.pages} onGoToPage={onGoToPage} />
                </div>
                {c.definition && <div class="gp-concept-def">{c.definition}</div>}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function RelationList({ graph, onGoToPage }: { graph: PaperGraph; onGoToPage: (page: number) => void }) {
  const byId = new Map<string, GraphConcept>(graph.concepts.map((c) => [c.id, c]));
  const name = (id: string) => (id === PAPER_NODE ? t("Bài này") : (byId.get(id)?.label ?? id));
  return (
    <ul class="gp-relations">
      {graph.relations.map((r, i) => (
        <li key={i} class={r.confidence === "INFERRED" ? "is-inferred" : ""} title={r.confidence === "INFERRED" ? t("Suy ra (bài không viết thẳng ra)") : t("Bài viết rõ")}>
          <span class="gp-rel-node">{name(r.source)}</span> <span class="gp-rel-label">{t(RELATION_LABELS[r.relation])}</span>{" "}
          <span class="gp-rel-node">{name(r.target)}</span>
          {r.note && <span class="gp-muted"> — {r.note}</span>} <PageChips pages={r.pages} onGoToPage={onGoToPage} />
        </li>
      ))}
    </ul>
  );
}

/** Chọn nguồn dựng đồ thị và nút dựng. */
function BuildForm({
  paperId,
  info,
  chatBusy,
  rebuild,
  onBuilt,
  onCancel,
}: {
  paperId: string;
  info: PaperGraphInfo;
  chatBusy: boolean;
  rebuild: boolean;
  onBuilt: (next: PaperGraphInfo) => void;
  onCancel?: () => void;
}) {
  const [source, setSource] = useState<GraphSource>(info.hasNotes && !info.hasSession ? "notes" : "pdf");
  const [sending, setSending] = useState(false);
  const model = graphModelSetting();
  const provider = providerFor(appStatus.get(), model);
  // Máy chủ chỉ rẽ nhánh phiên hỏi đáp khi cùng bên (Claude hay Codex) và cùng model; khác thì mở phiên tạm.
  const reusesSession = info.hasSession && info.sessionProvider === provider && (!model || sameModel(info.sessionModel, model));
  const pdfBlocked = source === "pdf" && chatBusy;

  const build = async () => {
    setSending(true);
    try {
      onBuilt(await api.buildGraph(paperId, source, model));
    } catch (error) {
      showToast((error as Error).message, { kind: "error", timeout: 7000 });
    } finally {
      setSending(false);
    }
  };

  return (
    <div class="gp-build">
      <div class="gp-sources" role="radiogroup" aria-label={t("Dựng đồ thị từ")}>
        <label class={`gp-source${source === "pdf" ? " is-checked" : ""}`}>
          <input type="radio" name="gp-source" checked={source === "pdf"} onChange={() => setSource("pdf")} />
          <span>
            <span class="gp-source-title">{t("Đọc cả bài")}</span>
            <span class="gp-source-help">
              {reusesSession
                ? t("Dùng lại phiên hỏi đáp của bài ({provider} đã đọc), không chen vào lịch sử chat.", { provider: providerName(provider) })
                : provider === "codex"
                  ? t("Codex đọc chữ và ảnh các trang của bài trong một phiên tạm, không chen vào lịch sử chat.")
                  : t("Claude đọc PDF trong một phiên tạm, không chen vào lịch sử chat.")}
            </span>
          </span>
        </label>
        <label class={`gp-source${source === "notes" ? " is-checked" : ""}${info.hasNotes ? "" : " is-disabled"}`}>
          <input type="radio" name="gp-source" checked={source === "notes"} disabled={!info.hasNotes} onChange={() => setSource("notes")} />
          <span>
            <span class="gp-source-title">{t("Từ tóm tắt, hỏi đáp và đoạn đã đánh dấu")}</span>
            <span class="gp-source-help">{info.hasNotes ? t("Không gửi lại PDF, rất ít hạn mức.") : t("Bài này chưa có tóm tắt hay hỏi đáp nào.")}</span>
          </span>
        </label>
      </div>
      <div class="gp-build-actions">
        <button
          class="btn is-primary"
          disabled={sending || pdfBlocked}
          title={pdfBlocked ? t("Trợ lý đang trả lời; đợi xong rồi dựng đồ thị từ cả bài.") : undefined}
          onClick={() => void build()}
        >
          {sending ? <Spinner /> : <Icon name="waypoints" size={16} />} {rebuild ? t("Dựng lại") : t("Dựng ngay")}
        </button>
        {onCancel && (
          <button class="btn" onClick={onCancel}>
            {t("Thôi")}
          </button>
        )}
        <span class="gp-model">
          {t("bằng {model}", { model: shortModelName(model) || t("model mặc định") })} ·{" "}
          <button class="link" onClick={openSettings}>
            {t("đổi trong Cài đặt")}
          </button>
        </span>
      </div>
      {pdfBlocked && <p class="gp-note">{t("Trợ lý đang trả lời. Đợi xong rồi dựng từ cả bài, hoặc chọn dựng từ ghi chú.")}</p>}
    </div>
  );
}

export function GraphPanel({
  paperId,
  title,
  chat,
  graph: graphState,
  onGoToPage,
}: {
  paperId: string;
  title: string;
  chat: ChatController;
  /** Trạng thái đồ thị của bài, do trình đọc giữ (thanh tab cũng dùng để hiện số khái niệm). */
  graph: PaperGraphState;
  onGoToPage: (page: number) => void;
}) {
  useSubscribe(chat);
  const status = useStore(appStatus);
  const { info, error, set, reload } = graphState;
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showRelations, setShowRelations] = useState(false);
  const previousState = useRef<string>("idle");

  const jobState = info?.job.state ?? "idle";
  const working = jobState === "queued" || jobState === "running";

  useEffect(() => {
    const before = previousState.current;
    previousState.current = jobState;
    if ((before === "queued" || before === "running") && jobState === "idle" && info?.graph) {
      showToast(
        t("Đồ thị nhỏ đã xong: {concepts}, {relations}.", {
          concepts: t("{n} khái niệm", { n: info.graph.concepts.length }),
          relations: t("{n} quan hệ", { n: info.graph.relations.length }),
        }),
      );
      setRebuildOpen(false);
    }
  }, [jobState]);

  if (error && !info) {
    return (
      <div class="gp">
        <EmptyState
          compact
          icon="circle-exclamation-point"
          title={t("Không tải được đồ thị")}
          actions={
            <button class="btn is-small" onClick={reload}>
              <Icon name="rotate-ccw" size={14} /> {t("Thử lại")}
            </button>
          }
        >
          {error}
        </EmptyState>
      </div>
    );
  }
  if (!info) {
    return (
      <div class="gp gp-loading">
        <Spinner label={t("Đang tải đồ thị")} />
      </div>
    );
  }

  const graph = info.graph;
  const autoGraph = status?.settings.autoGraph ?? true;

  const cancel = async () => {
    try {
      set(await api.cancelGraph(paperId));
    } catch (e) {
      showToast((e as Error).message, { kind: "error" });
    }
  };
  const remove = async () => {
    try {
      set(await api.removeGraph(paperId));
      setConfirmRemove(false);
    } catch (e) {
      showToast((e as Error).message, { kind: "error" });
    }
  };

  const jobBanner = working ? (
    <div class="gp-job" role="status">
      <Spinner />
      <span class="gp-job-text">{jobState === "queued" ? t("Đang chờ tới lượt dựng đồ thị nhỏ…") : t("AI đang trích các khái niệm của bài…")}</span>
      <button class="btn is-small" onClick={() => void cancel()}>
        {t("Hủy")}
      </button>
    </div>
  ) : jobState === "error" ? (
    <div class="gp-job is-error" role="alert">
      <Icon name="triangle-exclamation-point" size={16} />
      <span class="gp-job-text">{info.job.message ?? t("Chưa dựng được đồ thị nhỏ.")}</span>
    </div>
  ) : null;

  if (!graph) {
    return (
      <div class="gp">
        {jobBanner}
        {!working && (
          <>
            <EmptyState compact icon="waypoints" title={jobState === "error" ? t("Dựng lại đồ thị nhỏ") : t("Chưa có đồ thị nhỏ")}>
              {jobState === "error" ? (
                t("Lần dựng trước bị lỗi và không tự thử lại. Chọn nguồn rồi bấm Dựng ngay.")
              ) : autoGraph ? (
                rich(t("Đồ thị nhỏ <b>tự dựng sau câu trả lời đầu tiên</b> khi bạn hỏi về bài này. Muốn có ngay thì bấm Dựng ngay."))
              ) : (
                rich(t("Tự dựng đồ thị đang tắt trong <settings>Cài đặt</settings>. Bấm Dựng ngay để AI trích các khái niệm chính của bài."), {
                  settings: (c) => (
                    <button class="link" onClick={openSettings}>
                      {c}
                    </button>
                  ),
                })
              )}
            </EmptyState>
            <BuildForm paperId={paperId} info={info} chatBusy={chat.busy} rebuild={false} onBuilt={set} />
          </>
        )}
      </div>
    );
  }

  return (
    <div class="gp">
      {jobBanner}
      <button class="gp-mini" onClick={() => openGraph({ kind: "paper", id: paperId }, "details")} title={t("Mở trong màn hình Đồ thị")}>
        <MiniGraph graph={graph} title={title} />
      </button>
      <div class="gp-cap">
        <span>
          {t("{n} khái niệm", { n: graph.concepts.length })} · {t("{n} quan hệ", { n: graph.relations.length })}
        </span>
        <button class="link" onClick={() => openGraph({ kind: "paper", id: paperId }, "details")}>
          <Icon name="maximize" size={14} /> {t("Xem trong màn hình Đồ thị")}
        </button>
      </div>
      {graph.oneLiner && <p class="gp-oneliner">{graph.oneLiner}</p>}

      <section class="gp-section">
        <h3 class="gp-section-title">{t("Chủ đề")}</h3>
        <TopicEditor info={info} paperId={paperId} onChange={set} />
      </section>

      <section class="gp-section">
        <h3 class="gp-section-title">
          {t("tiêu đề|Khái niệm")} <span class="gp-muted">{graph.concepts.length}</span>
        </h3>
        <ConceptList graph={graph} onGoToPage={onGoToPage} />
      </section>

      <section class="gp-section">
        <h3 class="gp-section-title">
          <button class="gp-toggle" aria-expanded={showRelations} onClick={() => setShowRelations(!showRelations)}>
            <Icon name={showRelations ? "chevron-down" : "chevron-right"} size={15} /> {t("Quan hệ")} <span class="gp-muted">{graph.relations.length}</span>
          </button>
        </h3>
        {showRelations && <RelationList graph={graph} onGoToPage={onGoToPage} />}
      </section>

      <div class="gp-foot">
        <span class="gp-muted">{builtLine(graph)}</span>
        {!working && !rebuildOpen && !confirmRemove && (
          <span class="gp-foot-actions">
            <button class="btn is-small" onClick={() => setRebuildOpen(true)}>
              <Icon name="refresh-cw" size={14} /> {t("Dựng lại…")}
            </button>
            <button class="btn is-small is-danger" onClick={() => setConfirmRemove(true)}>
              <Icon name="trash" size={14} /> {t("Xóa đồ thị")}
            </button>
          </span>
        )}
      </div>
      {rebuildOpen && !working && (
        <BuildForm
          paperId={paperId}
          info={info}
          chatBusy={chat.busy}
          rebuild
          onBuilt={(next) => {
            set(next);
            setRebuildOpen(false);
          }}
          onCancel={() => setRebuildOpen(false)}
        />
      )}
      {confirmRemove && (
        <InlineConfirm
          message={t("Xóa đồ thị nhỏ của bài này? Tóm tắt, hỏi đáp và chú thích vẫn giữ nguyên.")}
          confirmLabel={t("Xóa đồ thị")}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}

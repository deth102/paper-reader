/*
 * Trang Cài đặt (thay cho hộp thoại cũ). Đổi mục nào là lưu ngay mục đó.
 */
import { useEffect, useState } from "preact/hooks";
import { t } from "../../../shared/i18n.ts";
import {
  type AppStatus,
  DEFAULT_GRAPH_MODEL,
  type Effort,
  type Provider,
  providerName,
  providerOf,
  type ReplyLanguage,
  type Settings,
  type SummaryDetail,
} from "../../../shared/types.ts";
import { api } from "../api.ts";
import { Icon } from "../Icon.tsx";
import { revealFolder, setupLibrary } from "../library/actions.ts";
import { library } from "../library/libraryStore.ts";
import { type ModelGroup, modelGroups, ModelOptions, providerFor } from "../models.tsx";
import { appStatus, refreshStatus, showToast, useStore } from "../store.ts";
import { copyText, Spinner } from "../ui.tsx";
import { AppearanceSection } from "./AppearanceSection.tsx";
import { ClaudeStatus, CodexStatus } from "./ClaudeStatus.tsx";
import { Field, Section, Toggle } from "./fields.tsx";
import { RemoteAccessSection } from "./RemoteAccess.tsx";

const EFFORTS: { value: Effort; label: string }[] = [
  { value: "", label: t("Mặc định của model") },
  { value: "low", label: t("Thấp (nhanh, ít tốn hạn mức)") },
  { value: "medium", label: t("Vừa") },
  { value: "high", label: t("Cao (suy nghĩ kỹ hơn)") },
  { value: "xhigh", label: t("Rất cao") },
  { value: "max", label: t("Tối đa (chậm, tốn hạn mức nhất)") },
];

const LANGUAGES: { value: ReplyLanguage; label: string }[] = [
  { value: "vi", label: t("Tiếng Việt, giữ thuật ngữ tiếng Anh") },
  { value: "match", label: t("Theo ngôn ngữ của câu hỏi") },
  { value: "en", label: t("Tiếng Anh") },
];

interface ModelSelectProps {
  id: string;
  value: string;
  groups: readonly ModelGroup[];
  onChange(value: string): void;
  /** Lựa chọn thêm ở đầu danh sách (thay cho option cùng giá trị trong nhóm). */
  extra?: { value: string; label: string };
}

function ModelSelect({ id, value, groups, onChange, extra }: ModelSelectProps) {
  return (
    <select id={id} class="select" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      {extra && <option value={extra.value}>{extra.label}</option>}
      <ModelOptions groups={groups} value={value} full skip={extra ? [extra.value] : []} />
    </select>
  );
}

/** Lời giải thích cho model dựng đồ thị: tiết kiệm thế nào, và bên nào sẽ dựng nếu máy thiếu chương trình. */
function graphModelHelp(status: AppStatus): string | undefined {
  const { graphModel, model } = status.settings;
  const provider: Provider = graphModel ? providerOf(graphModel) : providerFor(status, model);
  const has: Record<Provider, boolean> = { claude: status.claude.found, codex: Boolean(status.codex?.found) };
  const other: Provider = provider === "codex" ? "claude" : "codex";
  const notes: string[] = [];
  if (graphModel === DEFAULT_GRAPH_MODEL) notes.push(t("Haiku 5.5 là lựa chọn tiết kiệm nhất."));
  else if (provider === "codex") notes.push(t("Model Codex trừ vào hạn mức gói ChatGPT; model nhẹ thì đỡ tốn hơn."));
  if (!has[provider] && has[other]) notes.push(t("Máy chưa có {provider} nên app dựng bằng {other}.", { provider: providerName(provider), other: providerName(other) }));
  return notes.length ? notes.join(" ") : undefined;
}

export function SettingsPage() {
  const status = useStore(appStatus);
  const { info } = useStore(library);
  const [saved, setSaved] = useState<string | null>(null);
  const [claudePath, setClaudePath] = useState(status?.settings.claudePath ?? "");
  const [codexPath, setCodexPath] = useState(status?.settings.codexPath ?? "");
  const [libraryDraft, setLibraryDraft] = useState("");
  const [movingLibrary, setMovingLibrary] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    document.title = t("Cài đặt · Paper Reader");
    void refreshStatus(true);
  }, []);
  useEffect(() => {
    if (status) setClaudePath(status.settings.claudePath);
  }, [status?.settings.claudePath]);
  useEffect(() => {
    if (status) setCodexPath(status.settings.codexPath ?? "");
  }, [status?.settings.codexPath]);

  if (!status) {
    return (
      <div class="settings">
        <Spinner label={t("Đang tải cài đặt")} />
      </div>
    );
  }
  const s = status.settings;

  const save = async (patch: Partial<Settings>, label = t("Đã lưu")) => {
    appStatus.set({ ...status, settings: { ...s, ...patch } });
    try {
      const settings = await api.updateSettings(patch);
      const latest = appStatus.get();
      if (latest) appStatus.set({ ...latest, settings });
      setSaved(label);
      setTimeout(() => setSaved(null), 1600);
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
      void refreshStatus();
    }
  };

  const moveLibrary = async (dir: string) => {
    setMovingLibrary(true);
    const ok = await setupLibrary(dir);
    setMovingLibrary(false);
    if (ok) {
      setLibraryDraft("");
      showToast(t("Đã chuyển sang thư mục thư viện mới."));
    }
  };

  const pickLibrary = async () => {
    try {
      const result = await api.pickLibraryFolder();
      if (result.path) await moveLibrary(result.path);
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    }
  };

  const recheck = async () => {
    setChecking(true);
    await refreshStatus(true);
    setChecking(false);
  };

  const groups = modelGroups(status);
  const hasCodex = Boolean(status.codex?.found);
  /** Đang mở trên iPad (cổng "Dùng trên iPad"): ẩn các việc chỉ làm được trên máy tính. */
  const remote = Boolean(status.remote);

  return (
    <div class="settings">
      <div class="settings-inner">
        <header class="settings-head">
          <h1>{t("Cài đặt")}</h1>
          <span class={`settings-saved${saved ? " is-visible" : ""}`} role="status">
            {saved && (
              <>
                <Icon name="check" size={15} /> {saved}
              </>
            )}
          </span>
        </header>

        <AppearanceSection settings={s} save={save} />

        <Section icon="library" title={t("Thư viện")} id="set-library">
          {remote ? (
            <Field label={t("Thư mục thư viện")} help={t("Thư viện nằm trên máy tính; đổi thư mục thư viện ngay trên máy tính.")}>
              <p class="set-note">
                {t("{papers} trong {folders}.", { papers: t("{n} bài", { n: info?.papers.length ?? 0 }), folders: t("{n} thư mục", { n: info?.folders.length ?? 0 }) })}
              </p>
            </Field>
          ) : (
          <Field label={t("Thư mục thư viện")} help={t("Thư mục con trong đây chính là thư mục trong app. Đổi sang thư mục khác thì app quét lại thư mục đó; file ở thư mục cũ vẫn nguyên chỗ.")}>
            <div class="set-path">
              <code>{info?.root ?? "…"}</code>
              <button class="btn is-small" onClick={async () => info && showToast((await copyText(info.root)) ? t("Đã chép đường dẫn.") : t("Không chép được."), { timeout: 2000 })}>
                <Icon name="copy" size={14} /> {t("Chép")}
              </button>
              <button class="btn is-small" disabled={!info?.exists} onClick={() => void revealFolder("")}>
                <Icon name="folder-open" size={14} /> {t("Mở")}
              </button>
            </div>
            <div class="set-row">
              {status.folderPicker && (
                <button class="btn" disabled={movingLibrary} onClick={() => void pickLibrary()}>
                  {movingLibrary ? <Spinner /> : <Icon name="folder-input" size={16} />} {t("Đổi thư mục…")}
                </button>
              )}
              <form
                class="set-inline-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (libraryDraft.trim()) void moveLibrary(libraryDraft.trim());
                }}
              >
                <input class="input" value={libraryDraft} placeholder={t("hoặc dán đường dẫn, ví dụ D:\\Bài báo")} aria-label={t("Đường dẫn thư mục thư viện mới")} onInput={(e) => setLibraryDraft((e.target as HTMLInputElement).value)} />
                <button class="btn" type="submit" disabled={movingLibrary || !libraryDraft.trim()}>
                  {t("Dùng")}
                </button>
              </form>
            </div>
          </Field>
          )}
        </Section>

        <Section icon="bot" title={t("Chương trình AI")} id="set-programs">
          <ClaudeStatus />
          <CodexStatus />
          <div class="set-row">
            <button class="btn" disabled={checking} onClick={() => void recheck()}>
              {checking ? <Spinner /> : <Icon name="refresh-cw" size={15} />} {t("Kiểm tra lại")}
            </button>
          </div>
        </Section>

        <Section icon="sparkles" title={t("Trợ lý AI")} id="set-ai">
          <Field
            label="Model"
            htmlFor="set-model"
            help={
              <>
                {t("Gói Claude Pro có hạn mức thấp hơn Max: đọc nhiều bài dài liên tục thì Sonnet hoặc Haiku dùng được lâu hơn Opus.")}{" "}
                {hasCodex
                  ? t("Model Codex trừ vào hạn mức gói ChatGPT. Đổi giữa Claude và Codex giữa chừng thì bên mới phải đọc lại cả bài (kèm lịch sử hỏi đáp).")
                  : t("Máy có Codex (gói ChatGPT) thì các model Codex cũng hiện ở đây.")}{" "}
                {t("Đổi nhanh được ngay ở khung hỏi.")}
              </>
            }
          >
            <ModelSelect id="set-model" value={s.model} groups={groups} onChange={(model) => void save({ model })} />
          </Field>
          <Field
            label={t("Mức suy nghĩ")}
            htmlFor="set-effort"
            help={hasCodex ? t("Model Codex không có mức đã chọn thì app dùng mức cao nhất mà model có, không vượt quá mức đã chọn.") : undefined}
          >
            <select id="set-effort" class="select" value={s.effort} onChange={(e) => void save({ effort: (e.target as HTMLSelectElement).value as Effort })}>
              {EFFORTS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("Ngôn ngữ trả lời")} htmlFor="set-language" help={t("Áp dụng cho các cuộc trò chuyện mới.")}>
            <select id="set-language" class="select" value={s.language} onChange={(e) => void save({ language: (e.target as HTMLSelectElement).value as ReplyLanguage })}>
              {LANGUAGES.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("Bản tóm tắt")} htmlFor="set-summary">
            <select id="set-summary" class="select" value={s.summaryDetail} onChange={(e) => void save({ summaryDetail: (e.target as HTMLSelectElement).value as SummaryDetail })}>
              <option value="short">{t("Ngắn gọn (khoảng 2–3 phút đọc)")}</option>
              <option value="detailed">{t("Chi tiết (dài hơn, tốn hạn mức hơn)")}</option>
            </select>
          </Field>
        </Section>

        <Section icon="waypoints" title={t("Đồ thị")} id="set-graph">
          <Field
            label={t("Đồ thị nhỏ của bài")}
            help={t("Sau câu trả lời đầu tiên về một bài, AI đọc bài trong một phiên riêng (không chen vào cuộc trò chuyện) và trích các khái niệm chính, tên bài, tác giả, năm. Với Haiku việc này tốn rất ít hạn mức.")}
          >
            <Toggle id="set-autograph" checked={s.autoGraph} label={t("Tự dựng sau câu trả lời đầu tiên")} onChange={(autoGraph) => void save({ autoGraph })} />
          </Field>
          <Field label={t("Model dựng đồ thị")} htmlFor="set-graph-model" help={graphModelHelp(status)}>
            <ModelSelect
              id="set-graph-model"
              value={s.graphModel}
              groups={groups}
              extra={{ value: "", label: t("Giống model của trợ lý") }}
              onChange={(value) => void save({ graphModel: value })}
            />
          </Field>
        </Section>

        <Section icon="highlighter" title={t("Chú thích")} id="set-annotations">
          <Field
            label={t("Lưu vào file PDF")}
            help={t("Bôi màu, ghi chú, ô chữ, nét vẽ được ghi thẳng vào file PDF theo chuẩn PDF, nên mở bằng Foxit, Acrobat, Edge… đều thấy. Trước lần ghi đầu tiên, app giữ một bản sao file gốc trong thư mục dữ liệu. Chú thích của ứng dụng khác trong file luôn được giữ nguyên. Tắt mục này thì app không ghi thêm vào file; chú thích đã ghi vẫn còn (gỡ từng bài ở menu Xuất).")}
          >
            <Toggle id="set-embed" checked={s.embedAnnotations} label={t("Ghi chú thích vào chính file PDF")} onChange={(embedAnnotations) => void save({ embedAnnotations })} />
          </Field>
        </Section>

        {!remote && (
          <Section icon="tablet-smartphone" title={t("Dùng trên iPad")} id="set-remote-section">
            <RemoteAccessSection />
          </Section>
        )}

        {!remote && (
        <Section icon="hard-drive" title={t("Nâng cao")} id="set-advanced">
          <Field label={t("Chương trình claude")} htmlFor="set-claude-path" help={t("Để trống là tự tìm (VS Code extension, Claude Code CLI).")}>
            <input
              id="set-claude-path"
              class="input"
              value={claudePath}
              placeholder={t("Ví dụ: C:\\Users\\ban\\.local\\bin\\claude.exe")}
              onInput={(e) => setClaudePath((e.target as HTMLInputElement).value)}
              onBlur={() => claudePath !== s.claudePath && void save({ claudePath }).then(recheck)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </Field>
          <Field label={t("Chương trình codex")} htmlFor="set-codex-path" help={t("Không bắt buộc. Để trống là tự tìm (extension Codex của OpenAI cho VS Code, Codex CLI).")}>
            <input
              id="set-codex-path"
              class="input"
              value={codexPath}
              placeholder={t("Ví dụ: C:\\Users\\ban\\AppData\\Roaming\\npm\\codex.cmd")}
              onInput={(e) => setCodexPath((e.target as HTMLInputElement).value)}
              onBlur={() => codexPath !== (s.codexPath ?? "") && void save({ codexPath }).then(recheck)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </Field>
          <Field label={t("Thư mục dữ liệu")} help={t("Lịch sử hỏi đáp, đồ thị, bản sao file gốc trước khi ghi chú thích.")}>
            <code class="set-code">{status.dataDir}</code>
          </Field>
        </Section>
        )}
      </div>
    </div>
  );
}

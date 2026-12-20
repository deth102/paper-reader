/*
 * Trang Cài đặt (thay cho hộp thoại cũ). Đổi mục nào là lưu ngay mục đó.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { DEFAULT_GRAPH_MODEL, type Effort, MODEL_OPTIONS, type ReplyLanguage, type Settings, type SummaryDetail } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { Icon } from "../Icon.tsx";
import { revealFolder, setupLibrary } from "../library/actions.ts";
import { library } from "../library/libraryStore.ts";
import { appStatus, refreshStatus, showToast, useStore } from "../store.ts";
import { copyText, Spinner } from "../ui.tsx";
import { ClaudeStatus } from "./ClaudeStatus.tsx";

const EFFORTS: { value: Effort; label: string }[] = [
  { value: "", label: "Mặc định của model" },
  { value: "low", label: "Thấp (nhanh, ít tốn hạn mức)" },
  { value: "medium", label: "Vừa" },
  { value: "high", label: "Cao (suy nghĩ kỹ hơn)" },
  { value: "xhigh", label: "Rất cao" },
  { value: "max", label: "Tối đa (chậm, tốn hạn mức nhất)" },
];

const LANGUAGES: { value: ReplyLanguage; label: string }[] = [
  { value: "vi", label: "Tiếng Việt, giữ thuật ngữ tiếng Anh" },
  { value: "match", label: "Theo ngôn ngữ của câu hỏi" },
  { value: "en", label: "Tiếng Anh" },
];

function Section({ icon, title, children, id }: { icon: Parameters<typeof Icon>[0]["name"]; title: string; children: ComponentChildren; id: string }) {
  return (
    <section class="set-section" aria-labelledby={id}>
      <h2 id={id}>
        <Icon name={icon} size={17} /> {title}
      </h2>
      <div class="set-body">{children}</div>
    </section>
  );
}

function Field({ label, help, children, htmlFor }: { label: string; help?: ComponentChildren; children: ComponentChildren; htmlFor?: string }) {
  return (
    <div class="set-field">
      <label class="set-label" for={htmlFor}>
        {label}
      </label>
      <div class="set-control">
        {children}
        {help && <p class="set-help">{help}</p>}
      </div>
    </div>
  );
}

function Toggle({ id, checked, onChange, label }: { id: string; checked: boolean; onChange(value: boolean): void; label: string }) {
  return (
    <label class="toggle" for={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="toggle-track" aria-hidden="true">
        <span class="toggle-thumb" />
      </span>
      <span>{label}</span>
    </label>
  );
}

function ModelSelect({ id, value, onChange, extra }: { id: string; value: string; onChange(value: string): void; extra?: { value: string; label: string } }) {
  const options = [...(extra ? [extra] : []), ...MODEL_OPTIONS.map((m) => ({ value: m.value, label: m.label }))];
  const known = options.some((o) => o.value === value);
  return (
    <select id={id} class="select" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {!known && <option value={value}>{value}</option>}
    </select>
  );
}

export function SettingsPage() {
  const status = useStore(appStatus);
  const { info } = useStore(library);
  const [saved, setSaved] = useState<string | null>(null);
  const [claudePath, setClaudePath] = useState(status?.settings.claudePath ?? "");
  const [libraryDraft, setLibraryDraft] = useState("");
  const [movingLibrary, setMovingLibrary] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    document.title = "Cài đặt · Paper Reader";
    void refreshStatus(true);
  }, []);
  useEffect(() => {
    if (status) setClaudePath(status.settings.claudePath);
  }, [status?.settings.claudePath]);

  if (!status) {
    return (
      <div class="settings">
        <Spinner label="Đang tải cài đặt" />
      </div>
    );
  }
  const s = status.settings;

  const save = async (patch: Partial<Settings>, label = "Đã lưu") => {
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
      showToast("Đã chuyển sang thư mục thư viện mới.");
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

  const graphModel = s.graphModel;

  return (
    <div class="settings">
      <div class="settings-inner">
        <header class="settings-head">
          <h1>Cài đặt</h1>
          <span class={`settings-saved${saved ? " is-visible" : ""}`} role="status">
            {saved && (
              <>
                <Icon name="check" size={15} /> {saved}
              </>
            )}
          </span>
        </header>

        <Section icon="library" title="Thư viện" id="set-library">
          <Field label="Thư mục thư viện" help="Thư mục con trong đây chính là thư mục trong app. Đổi sang thư mục khác thì app quét lại thư mục đó; file ở thư mục cũ vẫn nguyên chỗ.">
            <div class="set-path">
              <code>{info?.root ?? "…"}</code>
              <button class="btn is-small" onClick={async () => info && showToast((await copyText(info.root)) ? "Đã chép đường dẫn." : "Không chép được.", { timeout: 2000 })}>
                <Icon name="copy" size={14} /> Chép
              </button>
              <button class="btn is-small" disabled={!info?.exists} onClick={() => void revealFolder("")}>
                <Icon name="folder-open" size={14} /> Mở
              </button>
            </div>
            <div class="set-row">
              {status.folderPicker && (
                <button class="btn" disabled={movingLibrary} onClick={() => void pickLibrary()}>
                  {movingLibrary ? <Spinner /> : <Icon name="folder-input" size={16} />} Đổi thư mục…
                </button>
              )}
              <form
                class="set-inline-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (libraryDraft.trim()) void moveLibrary(libraryDraft.trim());
                }}
              >
                <input class="input" value={libraryDraft} placeholder="hoặc dán đường dẫn, ví dụ D:\Bài báo" aria-label="Đường dẫn thư mục thư viện mới" onInput={(e) => setLibraryDraft((e.target as HTMLInputElement).value)} />
                <button class="btn" type="submit" disabled={movingLibrary || !libraryDraft.trim()}>
                  Dùng
                </button>
              </form>
            </div>
          </Field>
        </Section>

        <Section icon="bot" title="Claude Code" id="set-claude">
          <ClaudeStatus />
          <div class="set-row">
            <button class="btn" disabled={checking} onClick={() => void recheck()}>
              {checking ? <Spinner /> : <Icon name="refresh-cw" size={15} />} Kiểm tra lại
            </button>
          </div>
        </Section>

        <Section icon="sparkles" title="Trợ lý AI" id="set-ai">
          <Field label="Model" htmlFor="set-model" help="Gói Pro có hạn mức thấp hơn Max: đọc nhiều bài dài liên tục thì Sonnet hoặc Haiku dùng được lâu hơn Opus. Đổi nhanh được ngay ở khung hỏi.">
            <ModelSelect id="set-model" value={s.model} onChange={(model) => void save({ model })} />
          </Field>
          <Field label="Mức suy nghĩ" htmlFor="set-effort">
            <select id="set-effort" class="select" value={s.effort} onChange={(e) => void save({ effort: (e.target as HTMLSelectElement).value as Effort })}>
              {EFFORTS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ngôn ngữ trả lời" htmlFor="set-language" help="Áp dụng cho các cuộc trò chuyện mới.">
            <select id="set-language" class="select" value={s.language} onChange={(e) => void save({ language: (e.target as HTMLSelectElement).value as ReplyLanguage })}>
              {LANGUAGES.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Bản tóm tắt" htmlFor="set-summary">
            <select id="set-summary" class="select" value={s.summaryDetail} onChange={(e) => void save({ summaryDetail: (e.target as HTMLSelectElement).value as SummaryDetail })}>
              <option value="short">Ngắn gọn (khoảng 2–3 phút đọc)</option>
              <option value="detailed">Chi tiết (dài hơn, tốn hạn mức hơn)</option>
            </select>
          </Field>
        </Section>

        <Section icon="waypoints" title="Đồ thị" id="set-graph">
          <Field
            label="Đồ thị nhỏ của bài"
            help="Sau câu trả lời đầu tiên về một bài, Claude đọc bài trong một phiên riêng (không chen vào cuộc trò chuyện) và trích các khái niệm chính, tên bài, tác giả, năm. Với Haiku việc này tốn rất ít hạn mức."
          >
            <Toggle id="set-autograph" checked={s.autoGraph} label="Tự dựng sau câu trả lời đầu tiên" onChange={(autoGraph) => void save({ autoGraph })} />
          </Field>
          <Field label="Model dựng đồ thị" htmlFor="set-graph-model" help={graphModel === DEFAULT_GRAPH_MODEL ? "Haiku 5.5 là lựa chọn tiết kiệm nhất." : undefined}>
            <ModelSelect id="set-graph-model" value={graphModel} extra={{ value: "", label: "Giống model của trợ lý" }} onChange={(value) => void save({ graphModel: value })} />
          </Field>
        </Section>

        <Section icon="highlighter" title="Chú thích" id="set-annotations">
          <Field
            label="Lưu vào file PDF"
            help="Bôi màu, ghi chú, ô chữ, nét vẽ được ghi thẳng vào file PDF theo chuẩn PDF, nên mở bằng Foxit, Acrobat, Edge… đều thấy. Trước lần ghi đầu tiên, app giữ một bản sao file gốc trong thư mục dữ liệu. Chú thích của ứng dụng khác trong file luôn được giữ nguyên. Tắt mục này thì app không ghi thêm vào file; chú thích đã ghi vẫn còn (gỡ từng bài ở menu Xuất)."
          >
            <Toggle id="set-embed" checked={s.embedAnnotations} label="Ghi chú thích vào chính file PDF" onChange={(embedAnnotations) => void save({ embedAnnotations })} />
          </Field>
        </Section>

        <Section icon="hard-drive" title="Nâng cao" id="set-advanced">
          <Field label="Chương trình claude" htmlFor="set-claude-path" help="Để trống là tự tìm (VS Code extension, Claude Code CLI).">
            <input
              id="set-claude-path"
              class="input"
              value={claudePath}
              placeholder="Ví dụ: C:\Users\ban\.local\bin\claude.exe"
              onInput={(e) => setClaudePath((e.target as HTMLInputElement).value)}
              onBlur={() => claudePath !== s.claudePath && void save({ claudePath }).then(recheck)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </Field>
          <Field label="Thư mục dữ liệu" help="Lịch sử hỏi đáp, đồ thị, bản sao file gốc trước khi ghi chú thích.">
            <code class="set-code">{status.dataDir}</code>
          </Field>
        </Section>
      </div>
    </div>
  );
}

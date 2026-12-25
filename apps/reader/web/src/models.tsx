/*
 * Danh sách model cho các ô chọn model (khung hỏi, Cài đặt, model dựng đồ thị): nhóm Claude luôn có,
 * nhóm "Codex · gói ChatGPT" khi máy chủ tìm thấy Codex (danh sách model lấy từ Codex trên máy).
 */
import { t } from "../../shared/i18n.ts";
import { type AppStatus, CODEX_PREFIX, effectiveProvider, MODEL_OPTIONS, type Provider, providerOf, shortModelName } from "../../shared/types.ts";

export interface ModelChoice {
  value: string;
  /** Nhãn đầy đủ (trong Cài đặt). */
  label: string;
  /** Nhãn ngắn (ô chọn nhanh ở khung hỏi). */
  short: string;
  /** Nên dùng khi nào. */
  hint: string;
}

export interface ModelGroup {
  provider: Provider;
  label: string;
  options: ModelChoice[];
}

export function modelGroups(status: AppStatus | null): ModelGroup[] {
  const codex = status?.codex?.found ? status.codex : undefined;
  const claude: ModelGroup = {
    provider: "claude",
    label: "Claude",
    // Có cả Codex thì ghi rõ "Claude mặc định" (ô chọn đóng chỉ hiện tên model, không hiện tên nhóm).
    options: MODEL_OPTIONS.map((m) => ({ value: m.value, label: t(m.label), short: m.value === "" && codex ? t("Claude mặc định") : t(m.short), hint: t(m.hint) })),
  };
  if (!codex) return [claude];
  const hint = (text: string) => (text ? t("Codex, trừ vào hạn mức gói ChatGPT: {hint}", { hint: text }) : t("Codex, trừ vào hạn mức gói ChatGPT."));
  return [
    claude,
    {
      provider: "codex",
      label: t("Codex · gói ChatGPT"),
      options: [
        ...codex.models.map((m) => ({ value: m.value, label: t("{label} (Codex, gói ChatGPT)", { label: m.label }), short: m.label, hint: hint(m.hint) })),
        { value: CODEX_PREFIX, label: t("Mặc định của Codex (gói ChatGPT)"), short: t("Codex mặc định"), hint: hint(t("model mặc định của Codex.")) },
      ],
    },
  ];
}

export function findModelChoice(groups: readonly ModelGroup[], value: string): ModelChoice | undefined {
  for (const group of groups) {
    const option = group.options.find((o) => o.value === value);
    if (option) return option;
  }
  return undefined;
}

/** Chương trình sẽ trả lời với model này trên máy hiện tại (model mặc định dùng Codex khi máy chỉ có Codex). */
export function providerFor(status: AppStatus | null, model: string): Provider {
  return effectiveProvider(model, status ? { claude: status.claude.found, codex: Boolean(status.codex?.found) } : undefined);
}

/** Tên ngắn của model để ghi trong câu nhắc, ví dụ "Sonnet 5.5", "GPT-6-Luna", "Codex". */
export function modelDisplayName(model: string): string {
  if (!model) return "Claude";
  if (providerOf(model) === "codex") return shortModelName(model);
  return MODEL_OPTIONS.find((m) => m.value === model)?.short.split(" · ")[0] ?? shortModelName(model);
}

interface ModelOptionsProps {
  groups: readonly ModelGroup[];
  value: string;
  /** Nhãn đầy đủ (Cài đặt) thay cho nhãn ngắn. */
  full?: boolean;
  /** Giá trị đã có option riêng ở ngoài (không lặp lại). */
  skip?: readonly string[];
}

/** Các option của ô chọn model: chia nhóm khi có cả Claude và Codex; giá trị lạ vẫn hiện để không bị mất. */
export function ModelOptions({ groups, value, full, skip = [] }: ModelOptionsProps) {
  const text = (m: ModelChoice) => (full ? m.label : m.short);
  const known = skip.includes(value) || Boolean(findModelChoice(groups, value));
  const list = (options: readonly ModelChoice[]) =>
    options
      .filter((m) => !skip.includes(m.value))
      .map((m) => (
        <option key={m.value} value={m.value}>
          {text(m)}
        </option>
      ));
  return (
    <>
      {groups.length > 1
        ? groups.map((g) => (
            <optgroup key={g.provider} label={g.label}>
              {list(g.options)}
            </optgroup>
          ))
        : list(groups[0]?.options ?? [])}
      {!known && <option value={value}>{shortModelName(value) || value}</option>}
    </>
  );
}

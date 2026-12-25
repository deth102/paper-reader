/*
 * Ô chọn nhanh model: Claude (Haiku / Sonnet / Opus) và, nếu máy có Codex, các model Codex của gói ChatGPT.
 * Lựa chọn lưu vào Cài đặt nên được nhớ lại, và dùng cho mọi lượt hỏi: tóm tắt, hỏi đáp, giải thích đoạn bôi đen,
 * hỏi các bài. (Đồ thị nhỏ dùng model riêng trong Cài đặt.)
 */
import type { Provider } from "../../shared/types.ts";
import { api } from "./api.ts";
import { findModelChoice, modelGroups, ModelOptions, providerFor } from "./models.tsx";
import { appStatus, refreshStatus, showToast, useStore } from "./store.ts";

/** Model đang chọn ("" = mặc định của Claude Code; "codex:<tên>" = model của Codex). */
export function currentModel(): string {
  return appStatus.get()?.settings.model ?? "";
}

/** Chương trình sẽ trả lời theo model đang chọn. */
export function currentProvider(): Provider {
  return providerFor(appStatus.get(), currentModel());
}

export async function setCurrentModel(model: string): Promise<void> {
  const status = appStatus.get();
  if (!status || status.settings.model === model) return;
  appStatus.set({ ...status, settings: { ...status.settings, model } });
  try {
    const settings = await api.updateSettings({ model });
    const latest = appStatus.get();
    if (latest) appStatus.set({ ...latest, settings });
  } catch (error) {
    showToast((error as Error).message, { kind: "error" });
    void refreshStatus();
  }
}

interface ModelPickerProps {
  disabled?: boolean;
  /** Hiện thêm dòng gợi ý nên dùng model này khi nào. */
  showHint?: boolean;
}

export function ModelPicker({ disabled, showHint = true }: ModelPickerProps) {
  const status = useStore(appStatus);
  const value = status?.settings.model ?? "";
  const groups = modelGroups(status);
  const option = findModelChoice(groups, value);
  return (
    <span class="pr-model">
      <select
        class="pr-model-select"
        aria-label="Model"
        title={option ? `${option.label}. ${option.hint}` : value}
        value={value}
        disabled={disabled || !status}
        onChange={(e) => void setCurrentModel((e.target as HTMLSelectElement).value)}
      >
        <ModelOptions groups={groups} value={value} />
      </select>
      {showHint && option && <span class="pr-model-hint">{option.hint}</span>}
    </span>
  );
}

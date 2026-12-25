/*
 * Cài đặt → Giao diện: ngôn ngữ giao diện, theme, màu nhấn, trang PDF theo theme.
 * Theme, màu nhấn đổi ngay (web/src/theme.ts). Ngôn ngữ: lưu xong thì tải lại trang.
 * Hình xem trước theme và ô màu dùng chung biến màu thật (styles.css: .theme-preview[data-theme],
 * .accent-swatch[data-accent]), nên luôn khớp với giao diện.
 */
import { useState } from "preact/hooks";
import { msg, t } from "../../../shared/i18n.ts";
import { type Accent, ACCENTS, type Settings, type Theme, THEMES, type UiLanguage } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { syncUiLanguage } from "../i18n.tsx";
import { appStatus, showToast } from "../store.ts";
import { Spinner } from "../ui.tsx";
import { Field, Section, Toggle } from "./fields.tsx";

/** Tên ngôn ngữ viết bằng chính ngôn ngữ đó (không dịch). */
const LANGUAGE_NAMES: Record<UiLanguage, string> = { vi: "Tiếng Việt", en: "English" }; // i18n-skip: tên ngôn ngữ

const THEME_LABELS: Record<Theme, string> = {
  light: msg("Sáng"),
  dark: msg("Tối"),
  sepia: msg("Giấy ngà"),
  contrast: msg("Tương phản cao"),
};

const ACCENT_LABELS: Record<Accent, string> = {
  yellow: msg("Vàng"),
  pink: msg("Hồng"),
  green: msg("Xanh lá"),
  blue: msg("Xanh dương"),
  orange: msg("Cam"),
  purple: msg("Tím"),
};

export function AppearanceSection({ settings, save }: { settings: Settings; save(patch: Partial<Settings>): Promise<void> }) {
  const [switching, setSwitching] = useState<UiLanguage | null>(null);

  const changeLanguage = async (uiLanguage: UiLanguage) => {
    setSwitching(uiLanguage);
    try {
      const next = await api.updateSettings({ uiLanguage });
      const latest = appStatus.get();
      if (latest) appStatus.set({ ...latest, settings: next });
      // Lưu xong: tải lại trang bằng ngôn ngữ mới.
      syncUiLanguage(next.uiLanguage);
    } catch (error) {
      setSwitching(null);
      showToast((error as Error).message, { kind: "error" });
    }
  };

  const tone = settings.theme === "dark" || settings.theme === "sepia";
  return (
    <Section icon="palette" title={t("Giao diện")} id="set-appearance">
      <Field label={t("Ngôn ngữ giao diện")} htmlFor="set-ui-language" help={t("Ngôn ngữ trả lời của AI chỉnh riêng ở mục Trợ lý AI.")}>
        <div class="set-row">
          <select
            id="set-ui-language"
            class="select"
            value={switching ?? settings.uiLanguage}
            disabled={switching !== null}
            onChange={(e) => void changeLanguage((e.target as HTMLSelectElement).value as UiLanguage)}
          >
            {(["vi", "en"] as const).map((language) => (
              <option key={language} value={language} lang={language}>
                {LANGUAGE_NAMES[language]}
              </option>
            ))}
          </select>
          {switching && <Spinner label={t("Đang đổi ngôn ngữ")} />}
        </div>
      </Field>
      <Field label={t("Theme")}>
        <div class="theme-cards" role="radiogroup" aria-label={t("Theme")}>
          {THEMES.map((theme) => (
            <label key={theme} class="theme-card">
              <input type="radio" name="pr-theme" value={theme} checked={settings.theme === theme} onChange={() => void save({ theme })} />
              <span class="theme-preview" data-theme={theme} aria-hidden="true">
                <span class="tp-rail">
                  <span class="tp-rail-btn is-active" />
                  <span class="tp-rail-btn" />
                </span>
                <span class="tp-side">
                  <span class="tp-row" />
                  <span class="tp-row is-sel" />
                  <span class="tp-row" />
                </span>
                <span class="tp-main">
                  <span class="tp-line is-title" />
                  <span class="tp-line" />
                  <span class="tp-line is-short" />
                  <span class="tp-btn" />
                </span>
              </span>
              <span class="theme-name">{t(THEME_LABELS[theme])}</span>
            </label>
          ))}
        </div>
      </Field>
      <Field label={t("Màu nhấn")} help={t("Màu bút dạ quang của giao diện: cột icon, dòng đang chọn, chip trích dẫn. Màu bôi chú thích trong PDF không đổi.")}>
        <div class="accent-swatches" role="radiogroup" aria-label={t("Màu nhấn")}>
          {ACCENTS.map((accent) => (
            <label key={accent} class="accent-swatch" data-accent={accent}>
              <input type="radio" name="pr-accent" value={accent} checked={settings.accent === accent} onChange={() => void save({ accent })} />
              <span class="accent-dot" aria-hidden="true" />
              <span>{t(ACCENT_LABELS[accent])}</span>
            </label>
          ))}
        </div>
      </Field>
      {tone && (
        <Field
          label={t("Trang PDF")}
          help={
            settings.theme === "dark"
              ? t("Chỉ đổi cách hiển thị: file PDF, bản xuất và ảnh trang gửi cho AI giữ nguyên. Hình màu trong bài cũng bị đổi màu khi làm tối.")
              : t("Chỉ đổi cách hiển thị: file PDF, bản xuất và ảnh trang gửi cho AI giữ nguyên.")
          }
        >
          <Toggle
            id="set-page-tone"
            checked={settings.pdfPageTone}
            label={settings.theme === "dark" ? t("Làm tối trang PDF") : t("Trang PDF màu giấy ngà")}
            onChange={(pdfPageTone) => void save({ pdfPageTone })}
          />
        </Field>
      )}
    </Section>
  );
}

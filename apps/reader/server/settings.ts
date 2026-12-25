import { isAbsolute, join } from "node:path";
import { UI_LANGUAGES } from "../shared/i18n.ts";
import {
  ACCENTS,
  DEFAULT_GRAPH_MODEL,
  type Effort,
  isValidModel,
  type ReplyLanguage,
  type Settings,
  type SummaryDetail,
  THEMES,
} from "../shared/types.ts";
import { readJson, writeJson } from "./storage.ts";

export const DEFAULT_SETTINGS: Settings = {
  model: "",
  effort: "",
  language: "vi",
  claudePath: "",
  codexPath: "",
  summaryDetail: "short",
  embedAnnotations: true,
  libraryDir: "",
  autoGraph: true,
  graphModel: DEFAULT_GRAPH_MODEL,
  uiLanguage: "vi",
  theme: "light",
  accent: "yellow",
  pdfPageTone: false,
};

const EFFORTS: readonly Effort[] = ["", "low", "medium", "high", "xhigh", "max"];
const LANGUAGES: readonly ReplyLanguage[] = ["vi", "match", "en"];
const SUMMARY_DETAILS: readonly SummaryDetail[] = ["short", "detailed"];

/** Làm sạch cài đặt; khóa lạ hoặc giá trị sai bị bỏ qua (kể cả cài đặt cũ như zoteroDataDir, vaultDir). */
export function sanitizeSettings(input: Partial<Settings> | undefined, base = DEFAULT_SETTINGS): Settings {
  const s = { ...base };
  if (!input) return s;
  if (isValidModel(input.model)) s.model = input.model;
  if (typeof input.effort === "string" && EFFORTS.includes(input.effort)) s.effort = input.effort;
  if (typeof input.language === "string" && LANGUAGES.includes(input.language)) {
    s.language = input.language;
  }
  if (typeof input.claudePath === "string") s.claudePath = input.claudePath.trim();
  if (typeof input.codexPath === "string") s.codexPath = input.codexPath.trim();
  if (typeof input.summaryDetail === "string" && SUMMARY_DETAILS.includes(input.summaryDetail)) {
    s.summaryDetail = input.summaryDetail;
  }
  if (typeof input.embedAnnotations === "boolean") s.embedAnnotations = input.embedAnnotations;
  // Chỉ nhận đường dẫn tuyệt đối cho thư mục thư viện.
  if (typeof input.libraryDir === "string") {
    const dir = input.libraryDir.trim();
    if (dir === "" || isAbsolute(dir)) s.libraryDir = dir;
  }
  if (typeof input.autoGraph === "boolean") s.autoGraph = input.autoGraph;
  if (isValidModel(input.graphModel)) s.graphModel = input.graphModel;
  if (typeof input.uiLanguage === "string" && UI_LANGUAGES.includes(input.uiLanguage)) s.uiLanguage = input.uiLanguage;
  if (typeof input.theme === "string" && THEMES.includes(input.theme)) s.theme = input.theme;
  if (typeof input.accent === "string" && ACCENTS.includes(input.accent)) s.accent = input.accent;
  if (typeof input.pdfPageTone === "boolean") s.pdfPageTone = input.pdfPageTone;
  return s;
}

export class SettingsStore {
  readonly #path: string;
  #cache: Settings | null = null;

  constructor(dataDir: string) {
    this.#path = join(dataDir, "settings.json");
  }

  async get(): Promise<Settings> {
    this.#cache ??= sanitizeSettings(await readJson<Partial<Settings>>(this.#path, {}));
    return this.#cache;
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = sanitizeSettings(patch, await this.get());
    this.#cache = next;
    await writeJson(this.#path, next);
    return next;
  }
}

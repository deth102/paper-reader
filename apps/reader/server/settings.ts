import { isAbsolute, join } from "node:path";
import { DEFAULT_GRAPH_MODEL, type Effort, MODEL_RE, type ReplyLanguage, type Settings, type SummaryDetail } from "../shared/types.ts";
import { readJson, writeJson } from "./storage.ts";

export const DEFAULT_SETTINGS: Settings = {
  model: "",
  effort: "",
  language: "vi",
  claudePath: "",
  summaryDetail: "short",
  embedAnnotations: true,
  libraryDir: "",
  autoGraph: true,
  graphModel: DEFAULT_GRAPH_MODEL,
};

const EFFORTS: readonly Effort[] = ["", "low", "medium", "high", "xhigh", "max"];
const LANGUAGES: readonly ReplyLanguage[] = ["vi", "match", "en"];
const SUMMARY_DETAILS: readonly SummaryDetail[] = ["short", "detailed"];

/** Làm sạch cài đặt; khóa lạ hoặc giá trị sai bị bỏ qua (kể cả cài đặt cũ như zoteroDataDir, vaultDir). */
export function sanitizeSettings(input: Partial<Settings> | undefined, base = DEFAULT_SETTINGS): Settings {
  const s = { ...base };
  if (!input) return s;
  if (typeof input.model === "string" && (input.model === "" || MODEL_RE.test(input.model))) {
    s.model = input.model;
  }
  if (typeof input.effort === "string" && EFFORTS.includes(input.effort)) s.effort = input.effort;
  if (typeof input.language === "string" && LANGUAGES.includes(input.language)) {
    s.language = input.language;
  }
  if (typeof input.claudePath === "string") s.claudePath = input.claudePath.trim();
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
  if (typeof input.graphModel === "string" && (input.graphModel === "" || MODEL_RE.test(input.graphModel))) {
    s.graphModel = input.graphModel;
  }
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

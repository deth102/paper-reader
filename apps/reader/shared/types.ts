/*
 * Kiểu dữ liệu dùng chung giữa máy chủ (server/) và giao diện (web/).
 * Chỉ chứa type và hằng số thuần, không import gì của Node hay DOM.
 */
import { msg, type UiLanguage } from "./i18n.ts";

export type { UiLanguage };

// ---------- Chú thích (annotation) ----------

export type AnnotationColor = "yellow" | "red" | "green" | "blue" | "purple" | "orange";

export const COLORS: Record<AnnotationColor, { label: string; hex: string }> = {
  yellow: { label: msg("Vàng"), hex: "#ffd400" },
  red: { label: msg("Đỏ"), hex: "#ff6666" },
  green: { label: msg("Xanh lá"), hex: "#5fb236" },
  blue: { label: msg("Xanh dương"), hex: "#2ea8e5" },
  purple: { label: msg("Tím"), hex: "#a28ae5" },
  orange: { label: msg("Cam"), hex: "#f19837" },
};

export const COLOR_ORDER: AnnotationColor[] = ["yellow", "red", "green", "blue", "purple", "orange"];

/** Tên chú thích bôi màu theo màu, trọn câu để dịch (tiếng Anh đặt màu trước: "Yellow highlight"). */
export const HIGHLIGHT_LABELS: Record<AnnotationColor, string> = {
  yellow: msg("Bôi màu vàng"),
  red: msg("Bôi màu đỏ"),
  green: msg("Bôi màu xanh lá"),
  blue: msg("Bôi màu xanh dương"),
  purple: msg("Bôi màu tím"),
  orange: msg("Bôi màu cam"),
};

/** Mô tả nét vẽ tay theo màu ({n} là số nét). */
export const INK_LABELS: Record<AnnotationColor, string> = {
  yellow: msg("{n} nét, màu vàng"),
  red: msg("{n} nét, màu đỏ"),
  green: msg("{n} nét, màu xanh lá"),
  blue: msg("{n} nét, màu xanh dương"),
  purple: msg("{n} nét, màu tím"),
  orange: msg("{n} nét, màu cam"),
};

/**
 * Hình chữ nhật theo tọa độ chuẩn hóa trên trang đang hiển thị:
 * gốc ở góc trên bên trái, x và w tính theo bề rộng trang, y và h theo chiều cao trang (0..1).
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AnnotationBase {
  id: string;
  /** Số trang, đánh từ 1 (trang vật lý trong file PDF). */
  page: number;
  color: AnnotationColor;
  /** Ghi chú kèm theo (Markdown). Với ghi chú dán (note) đây là nội dung chính. */
  note: string;
  createdAt: string;
  updatedAt: string;
  /** "ai" nếu được tạo từ câu trả lời của trợ lý. */
  source?: "user" | "ai";
}

export interface HighlightAnnotation extends AnnotationBase {
  type: "highlight";
  rects: Rect[];
  /** Đoạn chữ được bôi. */
  text: string;
}

/** Ghi chú dán (sticky note): một biểu tượng trên trang, nội dung nằm trong `note`. */
export interface NoteAnnotation extends AnnotationBase {
  type: "note";
  x: number;
  y: number;
}

/** Ô chữ hiện trực tiếp trên trang. */
export interface TextBoxAnnotation extends AnnotationBase {
  type: "textbox";
  x: number;
  y: number;
  /** Bề rộng chuẩn hóa theo bề rộng trang. */
  w: number;
  text: string;
  /** Cỡ chữ tính theo point của PDF (1/72 inch). */
  fontSize: number;
}

/** Nét vẽ tay. Mỗi path là dãy [x0, y0, x1, y1, ...] chuẩn hóa. */
export interface InkAnnotation extends AnnotationBase {
  type: "ink";
  paths: number[][];
  /** Độ dày nét, chuẩn hóa theo bề rộng trang. */
  width: number;
}

export type Annotation = HighlightAnnotation | NoteAnnotation | TextBoxAnnotation | InkAnnotation;
export type AnnotationType = Annotation["type"];

export const ANNOTATION_TYPE_LABELS: Record<AnnotationType, string> = {
  highlight: msg("Bôi màu"),
  note: msg("Ghi chú"),
  textbox: msg("Ô chữ"),
  ink: msg("Vẽ tay"),
};

export interface AnnotationsFile {
  version: 1;
  items: Annotation[];
  /** Tăng mỗi khi máy chủ tự thêm chú thích (nhập lại từ file PDF). */
  rev?: number;
  /** Các chú thích nhập ở lần tăng rev gần nhất (giữ lại nếu giao diện lưu đè bằng danh sách cũ hơn). */
  importedIds?: string[];
}

/** Kết quả GET chú thích: kèm khóa ảnh ô chữ máy chủ đang giữ. */
export interface AnnotationsResponse extends AnnotationsFile {
  appearanceKeys: Record<string, string>;
  /** Số chú thích vừa nhập lại từ file PDF (ví dụ file được đồng bộ từ máy khác). */
  imported?: number;
}

/** Trạng thái ghi chú thích vào chính file PDF. */
export interface EmbedStatus {
  state: "off" | "pending" | "synced" | "error" | "unsupported";
  /** Tắt vì cài đặt chung hay chỉ riêng bài này. */
  off?: "settings" | "paper";
  message?: string;
  /** Số chú thích Paper Reader đang có trong file. */
  count: number;
  updatedAt?: string;
}

/** Bản rút gọn của một chú thích để gửi cho AI. */
export interface AnnotationDigest {
  page: number;
  type: AnnotationType;
  color: string;
  text?: string;
  note?: string;
}

// ---------- Thư viện bài báo ----------

/** Tên bài lấy từ đâu (ưu tiên tăng dần): tên file, dòng chữ lớn nhất ở trang 1, Claude đọc bài, bạn tự sửa. */
export type TitleSource = "file" | "pdf" | "ai" | "user";

export const TITLE_PRIORITY: Record<TitleSource, number> = { file: 0, pdf: 1, ai: 2, user: 3 };

export interface PaperRecord {
  id: string;
  title: string;
  titleSource: TitleSource;
  fileName: string;
  /** Thư mục chứa bài, tương đối so với thư mục thư viện, dùng dấu "/" ("" = thư mục gốc). */
  folder: string;
  authors?: string;
  year?: string;
  size: number;
  addedAt: string;
  /** Lần mở gần nhất (bài chưa mở lần nào thì không có). */
  lastOpenedAt?: string;
  /** Số khái niệm trong đồ thị nhỏ của bài (không có = chưa có đồ thị). */
  concepts?: number;
  /** Một câu tóm tắt bài (có sau khi dựng đồ thị). */
  oneLiner?: string;
  /** Số lượt hỏi đáp đã xong. */
  turns?: number;
  /** Số chú thích. */
  annotations?: number;
  /** Việc dựng đồ thị đang chờ, đang chạy hoặc vừa lỗi (chỉ có trong danh sách thư viện). */
  graphJob?: "queued" | "running" | "error";
}

export interface LibraryInfo {
  /** Thư mục thư viện trên đĩa. */
  root: string;
  /** Thư mục đó đã có trên đĩa (chưa có thì giao diện mời tạo). */
  exists: boolean;
  /** Các thư mục con, đường dẫn tương đối dùng dấu "/", đã sắp xếp. */
  folders: string[];
  papers: PaperRecord[];
  /** Số bài còn dữ liệu (hỏi đáp, chú thích...) nhưng file đã bị xóa khỏi thư viện. */
  missing: number;
  /** Tăng mỗi khi thư viện thay đổi. */
  rev: number;
}

/** Phạm vi của đồ thị và của "Hỏi các bài": cả thư viện, bài chưa xếp thư mục, một thư mục (gồm thư mục con). */
export type LibraryScope = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; path: string };

/** Bài thuộc phạm vi không. */
export function inScope(folder: string, scope: LibraryScope): boolean {
  if (scope.kind === "all") return true;
  if (scope.kind === "unfiled") return folder === "";
  const a = folder.toLowerCase();
  const b = scope.path.toLowerCase();
  return a === b || a.startsWith(`${b}/`);
}

/** Sự kiện máy chủ đẩy về qua /api/events (Server-Sent Events). */
export type ServerEvent =
  | { type: "library"; rev: number }
  | { type: "graph"; paperId: string }
  | { type: "settings" }
  /** Trạng thái "Dùng trên iPad" đổi (ghép nối, thu hồi, bật/tắt): chỉ trang Cài đặt trên máy tính cần. */
  | { type: "remote" };

// ---------- Trợ lý AI ----------

export type TurnKind = "summary" | "ask" | "explain" | "annotations";
export type ExplainMode = "explain" | "translate-explain" | "math";
export type ReplyLanguage = "vi" | "match" | "en";
export type Effort = "" | "low" | "medium" | "high" | "xhigh" | "max";
export type SummaryDetail = "short" | "detailed";

export interface TurnSelection {
  text: string;
  /** Trang, đánh từ 1. */
  page: number;
  /** Vị trí đoạn được chọn, để có thể bôi màu lại khi lưu câu trả lời thành ghi chú. */
  rects?: Rect[];
}

/** Một khối chữ trong câu trả lời, giữ nguyên trích dẫn mà Claude trả về. */
export interface AnswerBlock {
  type: "text";
  text: string;
  citations?: unknown[];
}

export type ErrorKind =
  | "claude-missing"
  | "codex-missing"
  | "auth"
  | "limit"
  | "pdf"
  | "too-long"
  | "refusal"
  | "busy"
  | "cancelled"
  | "other";

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ChatTurn {
  id: string;
  kind: TurnKind;
  mode?: ExplainMode;
  question?: string;
  selection?: TurnSelection;
  annotationCount?: number;
  answer: AnswerBlock[];
  status: "pending" | "done" | "error" | "cancelled";
  error?: { kind: ErrorKind; message: string };
  stopReason?: string;
  model?: string;
  usage?: TurnUsage;
  /** Lượt này mở một phiên Claude mới (gửi kèm bài báo). */
  newSession?: boolean;
  docMode?: DocMode;
  createdAt: string;
  durationMs?: number;
}

/**
 * pdf: gửi nguyên file (đọc được hình, bảng); text: gửi chữ đã trích theo từng trang;
 * pages: chữ từng trang kèm ảnh chụp các trang (cho PDF quá lớn để gửi nguyên file).
 */
export type DocMode = "pdf" | "text" | "pages";

/** Số ảnh trang tối đa gửi cho Claude trong một phiên. */
export const MAX_PAGE_IMAGES = 100;
/** Tổng dung lượng ảnh trang tối đa (trước khi mã hóa base64). */
export const PAGE_IMAGES_MAX_BYTES = 18 * 1024 * 1024;

/**
 * PDF lớn hơn mức này thì dùng chế độ văn bản. Claude Code (2.1.x) lặng lẽ bỏ khối PDF khỏi yêu cầu
 * khi tổng dung lượng PDF vượt khoảng 18 MB (đo thực tế), nên Claude trả lời như thể không có bài báo.
 */
export const MAX_PDF_BYTES = 17 * 1024 * 1024;

export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

export interface ChatState {
  version: 1;
  sessionId?: string;
  /** Phiên thuộc chương trình nào (không có: Claude, như các bản trước). */
  provider?: Provider;
  docMode?: DocMode;
  turns: ChatTurn[];
}

export interface TurnRequest {
  kind: TurnKind;
  mode?: ExplainMode;
  question?: string;
  selection?: TurnSelection;
  annotations?: AnnotationDigest[];
  /** Có mặt khi chạy ở chế độ văn bản: chữ của từng trang (phần tử i là trang i+1). */
  textPages?: string[];
  /** Kèm ảnh chụp các trang (giao diện đã gửi ảnh lên trước); chỉ dùng cùng textPages. */
  pageImages?: boolean;
  /** Model cho lượt này (chọn nhanh ở khung hỏi). Rỗng = model mặc định của Claude Code; "codex:…" = Codex. */
  model?: string;
}

export interface RateLimitWindow {
  utilization: number;
  resetsAt?: number;
}

export interface RateLimitInfo {
  status?: string;
  fiveHour?: RateLimitWindow;
  sevenDay?: RateLimitWindow;
  updatedAt: string;
}

/** Sự kiện máy chủ đẩy về trong lúc chạy một lượt hỏi đáp (NDJSON). */
export type StreamEvent<T extends ChatTurn = ChatTurn> =
  | { type: "turn"; turn: T }
  | { type: "status"; status: "starting" | "reading" | "thinking" | "writing" }
  | { type: "update"; answer: AnswerBlock[] }
  | { type: "rate-limit"; rateLimit: RateLimitInfo }
  | { type: "done"; turn: T; sessionId?: string; provider?: Provider };

// ---------- Hỏi các bài đã đọc (theo thư mục hoặc cả thư viện) ----------

/** Một bài có ghi chú được gửi kèm làm ngữ cảnh cho câu hỏi. */
export interface LibraryContextPaper {
  id: string;
  title: string;
  year?: string;
}

export interface LibraryTurn extends ChatTurn {
  kind: "ask";
  /** Các bài có ghi chú liên quan tới câu hỏi (đã gửi ở lượt này hoặc trước đó). */
  papers: LibraryContextPaper[];
  /** Số ký tự ghi chú gửi thêm ở lượt này (0: dùng lại ghi chú đã gửi trong cuộc trò chuyện). */
  contextChars?: number;
  /** Câu hỏi chung, không khớp bài nào: dùng ghi chú của các bài mở gần đây. */
  fallback?: boolean;
}

export interface LibraryChatState {
  version: 1;
  /** Khóa phạm vi của cuộc trò chuyện ("all", "unfiled" hoặc "folder:<đường dẫn>"). Chỉ máy chủ dùng. */
  scope?: string;
  sessionId?: string;
  /** Phiên thuộc chương trình nào (không có: Claude). */
  provider?: Provider;
  /** Các đoạn ghi chú đã gửi trong phiên hiện tại (theo bài), để không gửi lại. Chỉ máy chủ dùng. */
  sent?: Record<string, string[]>;
  turns: LibraryTurn[];
}

export interface LibraryStats {
  papers: number;
  /** Bài có tóm tắt, hỏi đáp, đoạn đánh dấu hoặc đồ thị (Claude biết nội dung). */
  withNotes: number;
  withGraph: number;
}

export interface LibraryChatInfo {
  state: Omit<LibraryChatState, "sent" | "scope">;
  busy: boolean;
  stats: LibraryStats;
}

/** Xem trước ngữ cảnh sẽ gửi (không gọi Claude, không tốn token). */
export interface LibraryContextPreview {
  papers: LibraryContextPaper[];
  /** Số ký tự ghi chú sẽ gửi thêm. */
  chars: number;
  fallback: boolean;
  /** Hỏi tiếp trong cuộc trò chuyện đang có. */
  followUp: boolean;
}

// ---------- Cài đặt và trạng thái ----------

export interface Settings {
  /** Rỗng = dùng model mặc định của Claude Code; "codex:…" = model của Codex. */
  model: string;
  effort: Effort;
  language: ReplyLanguage;
  /** Đường dẫn tự chọn tới chương trình claude (để trống = tự tìm). */
  claudePath: string;
  /** Đường dẫn tự chọn tới chương trình codex (để trống = tự tìm). */
  codexPath: string;
  /** Độ dài bản tóm tắt. */
  summaryDetail: SummaryDetail;
  /** Ghi chú thích vào chính file PDF để Foxit, Acrobat, Edge... cũng xem được. */
  embedAnnotations: boolean;
  /** Thư mục thư viện (để trống = Documents\Paper Reader Library). */
  libraryDir: string;
  /** Tự dựng đồ thị nhỏ của bài ngay sau câu trả lời đầu tiên. */
  autoGraph: boolean;
  /** Model dựng đồ thị (rỗng = model mặc định ở trên). */
  graphModel: string;
  /** Ngôn ngữ giao diện (nút, menu, thông báo). Ngôn ngữ trả lời của AI là `language`, chỉnh riêng. */
  uiLanguage: UiLanguage;
  theme: Theme;
  /** Màu nhấn ("bút dạ quang"): cột icon, dòng đang chọn, chip trích dẫn. Không đổi màu bôi chú thích. */
  accent: Accent;
  /** Trang PDF theo theme: làm tối trang (theme Tối) hay ngả màu giấy ngà (theme Giấy ngà). Chỉ đổi cách hiển thị. */
  pdfPageTone: boolean;
}

// ---------- Giao diện: theme và màu nhấn ----------

export type Theme = "light" | "dark" | "sepia" | "contrast";
export const THEMES: readonly Theme[] = ["light", "dark", "sepia", "contrast"];

/**
 * Màu thanh trạng thái (iPad) và nền cửa sổ trước khi trang kịp vẽ: bằng `--tabs-bg` của từng theme trong styles.css.
 * Đoạn script ở <head> của web/index.html chép lại bảng này; test/themes.test.ts kiểm tra cả hai khớp với styles.css.
 */
export const THEME_COLOR: Record<Theme, string> = {
  light: "#f6f5f1",
  dark: "#23221f",
  sepia: "#f3ebd9",
  contrast: "#f1f1f1",
};

export type Accent = "yellow" | "pink" | "green" | "blue" | "orange" | "purple";
export const ACCENTS: readonly Accent[] = ["yellow", "pink", "green", "blue", "orange", "purple"];

/** Theme có tùy chọn trang PDF đổi theo (làm tối, ngả màu giấy ngà). */
export function pageToneOf(theme: Theme, enabled: boolean): "dark" | "sepia" | null {
  if (!enabled) return null;
  return theme === "dark" ? "dark" : theme === "sepia" ? "sepia" : null;
}

/** Model mặc định để dựng đồ thị: Haiku đọc cả bài rất rẻ. */
export const DEFAULT_GRAPH_MODEL = "claude-haiku-5-5";

export interface ModelOption {
  value: string;
  /** Nhãn đầy đủ (trong Cài đặt). */
  label: string;
  /** Nhãn ngắn (ô chọn nhanh ở khung hỏi). */
  short: string;
  /** Nên dùng khi nào. */
  hint: string;
}

export const MODEL_OPTIONS: ModelOption[] = [
  { value: "claude-haiku-5-5", label: msg("Claude Haiku 5.5 (nhanh, tiết kiệm)"), short: msg("Haiku 5.5 · câu dễ"), hint: msg("Câu dễ: tra thuật ngữ, dịch, hỏi nhanh. Tốn ít hạn mức nhất.") },
  { value: "claude-sonnet-5-5", label: msg("Claude Sonnet 5.5 (cân bằng)"), short: msg("Sonnet 5.5 · cân bằng"), hint: msg("Phần lớn câu hỏi và bản tóm tắt.") },
  { value: "claude-opus-5-5", label: msg("Claude Opus 5.5 (tốt nhất, tốn hạn mức nhất)"), short: msg("Opus 5.5 · câu khó"), hint: msg("Câu khó, phân tích sâu, công thức phức tạp. Tốn hạn mức nhất.") },
  { value: "", label: msg("Mặc định của Claude Code"), short: msg("Mặc định"), hint: msg("Model mặc định của Claude Code.") },
];

/** Tên model hoặc alias hợp lệ cho `claude --model` (không chứa khoảng trắng hay ký tự lạ). */
export const MODEL_RE = /^[a-z0-9][a-z0-9.\-[\]]{0,63}$/i;

// ---------- Chương trình AI: Claude Code hoặc Codex ----------

/** Chương trình trả lời: Claude Code (gói Claude) hoặc Codex (gói ChatGPT). */
export type Provider = "claude" | "codex";

/** Model của Codex được ghi kèm tiền tố này, ví dụ "codex:gpt-6-luna"; riêng "codex:" là model mặc định của Codex. */
export const CODEX_PREFIX = "codex:";

const CODEX_MODEL_RE = /^codex:([a-z0-9][a-z0-9._-]{0,63})?$/i;

export function providerOf(model: string | undefined): Provider {
  return model?.toLowerCase().startsWith(CODEX_PREFIX) ? "codex" : "claude";
}

/** Tên model truyền cho Codex (bỏ tiền tố); rỗng = model mặc định của Codex. */
export function codexSlug(model: string): string {
  return providerOf(model) === "codex" ? model.slice(CODEX_PREFIX.length) : "";
}

/** Giá trị model hợp lệ: rỗng, tên model Claude, hoặc "codex:<tên>". */
export function isValidModel(value: unknown): value is string {
  return typeof value === "string" && (value === "" || MODEL_RE.test(value) || CODEX_MODEL_RE.test(value));
}

/** Chương trình thật sự trả lời: model mặc định ("") dùng Codex khi máy không có Claude Code mà có Codex. */
export function effectiveProvider(model: string, available?: { claude?: boolean; codex?: boolean }): Provider {
  const provider = providerOf(model);
  if (provider === "claude" && model === "" && available && !available.claude && available.codex) return "codex";
  return provider;
}

export function providerName(provider: Provider): string {
  return provider === "codex" ? "Codex" : "Claude";
}

/** Tên model ngắn để hiển thị, ví dụ "claude-sonnet-5-5" → "Sonnet 5.5", "claude-opus-4-1-20250805[1m]" → "Opus 4.1", "codex:gpt-6-luna" → "GPT-6-Luna". */
export function shortModelName(model?: string): string {
  if (!model) return "";
  if (providerOf(model) === "codex") {
    const slug = codexSlug(model);
    if (!slug) return "Codex";
    return slug
      .split("-")
      .map((part) => (/^gpt$/i.test(part) ? "GPT" : part.charAt(0).toUpperCase() + part.slice(1)))
      .join("-");
  }
  const name = model
    .replace(/^claude-/, "")
    .replace(/\[.*\]$/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .replace(/-(\d+)$/, " $1");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Model thực tế (từ Claude Code, có thể kèm hậu tố như "[1m]") có phải là model đã chọn không. */
export function sameModel(actual: string | undefined, selected: string): boolean {
  if (!actual || !selected) return false;
  if (actual === selected) return true;
  const rest = actual.startsWith(selected) ? actual.slice(selected.length) : null;
  // Hậu tố hợp lệ: "[1m]" hoặc ngày phát hành "-20260101".
  return rest !== null && /^(\[[^\]]*\]|-\d{8})$/.test(rest);
}

export interface AppStatus {
  claude: {
    found: boolean;
    path?: string;
    source?: string;
    version?: string;
  };
  auth?: {
    loggedIn: boolean;
    authMethod?: string;
    subscriptionType?: string;
  };
  /** Codex (gói ChatGPT); không có ở các bản máy chủ cũ. */
  codex?: CodexStatus;
  rateLimit?: RateLimitInfo;
  settings: Settings;
  dataDir: string;
  /** Máy chủ mở được hộp thoại chọn file PDF của hệ điều hành. */
  filePicker?: boolean;
  /** Máy chủ mở được hộp thoại chọn thư mục. */
  folderPicker?: boolean;
  /** Đang mở từ máy khác (iPad) qua cổng "Dùng trên iPad": ẩn các việc chỉ làm được trên máy tính. */
  remote?: boolean;
}

// ---------- Dùng trên iPad ----------

/** Cách cổng cho iPad nhận kết nối: chỉ qua Tailscale (mặc định) hoặc mọi mạng của máy. */
export type RemoteNetwork = "tailscale" | "lan";

/** Một máy đã ghép nối (iPad, điện thoại...). */
export interface RemoteDevice {
  id: string;
  /** Tên đoán từ trình duyệt, ví dụ "iPad · Safari". */
  name: string;
  createdAt: string;
  lastSeen: string;
}

/** Một địa chỉ để mở trên iPad. */
export interface RemoteAddress {
  url: string;
  /** tailscale: địa chỉ 100.x của Tailscale; tailscale-name: tên máy trong Tailscale; lan: mạng LAN; test: chạy thử tự động. */
  kind: "tailscale" | "tailscale-name" | "lan" | "test";
}

export interface TailscaleInfo {
  /** Có chương trình hoặc card mạng Tailscale trên máy. */
  installed: boolean;
  /** Trạng thái Tailscale tự báo: "Running", "Stopped", "NeedsLogin"... */
  state?: string;
  /** Địa chỉ IPv4 của máy trong Tailscale (100.64.0.0/10). */
  ip?: string;
  /** Tên máy trong Tailscale (MagicDNS), ví dụ "may-tinh.tail1234.ts.net". */
  name?: string;
}

/** Trạng thái "Dùng trên iPad" cho trang Cài đặt trên máy tính. */
export interface RemoteInfo {
  enabled: boolean;
  network: RemoteNetwork;
  port: number;
  /** Cổng cho iPad đang mở. */
  listening: boolean;
  /** Lý do chưa mở được cổng (chưa có Tailscale, cổng bận...). */
  error?: string;
  tailscale: TailscaleInfo;
  urls: RemoteAddress[];
  /** Mã ghép nối 6 số (chỉ có khi đang bật). */
  code?: string;
  codeExpiresAt?: string;
  /** Nhập sai quá nhiều lần: tạm khóa ghép nối tới lúc này. */
  lockedUntil?: string;
  devices: RemoteDevice[];
}

/** Một model của Codex trong ô chọn model (lấy từ danh sách model của Codex trên máy). */
export interface CodexModelOption {
  /** Giá trị lưu trong cài đặt, ví dụ "codex:gpt-6-luna". */
  value: string;
  /** Tên hiển thị, ví dụ "GPT-6-Luna". */
  label: string;
  /** Mô tả của OpenAI (tiếng Anh). */
  hint: string;
}

export interface CodexStatus {
  found: boolean;
  path?: string;
  source?: string;
  version?: string;
  auth?: {
    loggedIn: boolean;
    /** chatgpt: trừ vào hạn mức gói ChatGPT; api-key: bị tính tiền theo API. */
    method?: "chatgpt" | "api-key" | "other";
  };
  models: CodexModelOption[];
}

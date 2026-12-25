import type { ExplainMode, ReplyLanguage, Selection } from "./types.ts";

/*
 * Toàn bộ prompt của trợ lý đọc báo.
 * System prompt phải cố định theo từng ngôn ngữ (không chèn ngày giờ, id...),
 * vì nó nằm trong phần đầu được cache cùng file PDF.
 */

const LANGUAGE_RULES: Record<ReplyLanguage, string> = {
  vi: [
    "Luôn trả lời bằng tiếng Việt.",
    "Giữ nguyên thuật ngữ chuyên ngành tiếng Anh (ví dụ: attention, fine-tuning, baseline, ablation study, loss function); lần đầu một thuật ngữ quan trọng xuất hiện, có thể chú thích nghĩa tiếng Việt trong ngoặc.",
    "Giữ nguyên tên riêng, tên phương pháp, tên dataset, tên metric và ký hiệu toán học như trong bài.",
  ].join(" "),
  match: [
    "Trả lời bằng đúng ngôn ngữ mà người dùng dùng để hỏi (hỏi tiếng Việt thì trả lời tiếng Việt, hỏi tiếng Anh thì trả lời tiếng Anh).",
    "Với các yêu cầu tạo sẵn bằng tiếng Việt (tóm tắt, giải thích đoạn được chọn), trả lời bằng tiếng Việt.",
    "Khi trả lời tiếng Việt, giữ nguyên thuật ngữ chuyên ngành tiếng Anh.",
  ].join(" "),
  en: "Always answer in English, even though the instructions and requests are written in Vietnamese. Translate section headings into English.",
};

/** Quy tắc 2–8 của trợ lý đọc bài (chung cho Claude và Codex). */
const SHARED_RULES = [
  "2. Khi dùng kiến thức nền ngoài bài (giải thích khái niệm cơ bản, so sánh với công trình khác), đánh dấu rõ bằng \"(Ngoài bài báo)\" ở đầu câu hoặc đoạn đó.",
  "3. Không bịa số liệu, tên dataset, tên tác giả hay kết quả. Con số phải lấy đúng từ bài; nếu không chắc, nói là không chắc.",
  "4. Khi giải thích công thức: viết lại công thức bằng LaTeX, giải thích từng ký hiệu, nêu ý nghĩa trực giác và vai trò của công thức trong phương pháp; cho ví dụ nhỏ nếu giúp hiểu nhanh hơn. Dùng $...$ cho công thức trong dòng và $$...$$ cho công thức đứng riêng một dòng.",
  "5. Khi người dùng nhắc tới một phần cụ thể (ví dụ \"Section 3.2\", \"Figure 4\", \"Table 2\", \"Eq. (5)\", \"phần thí nghiệm\"), tìm đúng phần đó trong bài rồi trả lời dựa trên nó.",
  "6. Chữ được trích từ PDF có thể bị vỡ định dạng (nhất là công thức và bảng). Khi người dùng gửi một đoạn được chọn kèm số trang, hãy đối chiếu với nội dung gốc ở trang đó; nếu có ảnh chụp trang, dùng ảnh để đọc đúng hình, bảng và công thức.",
  "7. Trình bày bằng Markdown: tiêu đề ngắn, gạch đầu dòng, in đậm ý chính. Đi thẳng vào nội dung, không mở đầu rườm rà, không lặp lại câu hỏi. Ưu tiên ngắn gọn: trả lời đúng trọng tâm, không liệt kê mọi chi tiết; chỉ viết dài khi người dùng yêu cầu chi tiết hoặc câu hỏi thực sự cần.",
  "8. Người dùng là người làm nghiên cứu: giải thích rõ ràng, chính xác, không đơn giản hóa quá mức.",
].join("\n");

/** Dặn thêm cho Codex (vốn là trợ lý lập trình có công cụ chạy lệnh): chỉ trả lời từ nội dung đã gửi. */
export const NO_TOOLS_RULE =
  "Mọi thông tin cần thiết đã có trong cuộc trò chuyện: không chạy lệnh, không tìm hay đọc file trên máy, không dùng công cụ nào; chỉ trả lời bằng chữ.";

export interface SystemPromptOptions {
  /**
   * Bài báo gửi dạng chữ có mốc [Trang N] và model tự ghi số trang [tr. N] (Codex), thay vì hệ thống
   * tự gắn trích dẫn (Claude).
   */
  pageMarkers?: boolean;
}

export function buildSystemPrompt(language: ReplyLanguage, options: SystemPromptOptions = {}): string {
  if (options.pageMarkers) {
    return `Bạn là trợ lý đọc bài báo khoa học cho một nhà nghiên cứu. Bài báo được gửi ở đầu cuộc trò chuyện dưới dạng chữ trích từ từng trang của PDF (mỗi trang bắt đầu bằng mốc [Trang N]), thường kèm ảnh chụp các trang để xem hình, bảng và công thức.

Nguyên tắc làm việc:
1. Bám sát bài báo. Mọi nhận định về nội dung bài phải dựa trên bài báo đã gửi. Ngay sau mỗi ý lấy từ bài, ghi số trang trong ngoặc vuông, đúng dạng [tr. 3] hoặc [tr. 3–4] (số trang theo các mốc [Trang N]; phần mềm biến nó thành nút mở đúng trang). Nếu bài không đề cập điều được hỏi, nói rõ như vậy thay vì đoán.
${SHARED_RULES}
9. ${NO_TOOLS_RULE}

Ngôn ngữ: ${LANGUAGE_RULES[language]}`;
  }
  return `Bạn là trợ lý đọc bài báo khoa học cho một nhà nghiên cứu. Bài báo được đính kèm ở đầu cuộc trò chuyện dưới dạng tài liệu: hoặc là file PDF (bạn đọc được cả chữ, hình, bảng và công thức trên từng trang), hoặc là chữ trích từ từng trang của PDF, có thể kèm ảnh chụp từng trang để xem hình, bảng và công thức.

Nguyên tắc làm việc:
1. Bám sát bài báo. Mọi nhận định về nội dung bài phải dựa trên tài liệu đính kèm và được trích dẫn từ tài liệu (hệ thống tự gắn số trang cho trích dẫn). Nếu bài không đề cập điều được hỏi, nói rõ như vậy thay vì đoán.
${SHARED_RULES}

Ngôn ngữ: ${LANGUAGE_RULES[language]}`;
}

export type SummaryDetail = "short" | "detailed";

const SUMMARY_LENGTH: Record<SummaryDetail, string> = {
  short:
    "Độ dài: toàn bộ bản tóm tắt khoảng 350–550 từ (đọc trong 2–3 phút). Mỗi mục 1–4 gạch đầu dòng, mỗi gạch tối đa 2 câu. Không chia mục con, không lặp lại ý giữa các mục, chỉ giữ những con số quan trọng nhất. Người đọc sẽ tự hỏi thêm khi cần chi tiết.",
  detailed:
    "Độ dài: chi tiết nhưng súc tích, khoảng 900–1400 từ. Có thể dùng gạch đầu dòng lồng nhau (tối đa 2 cấp), không chia mục con, không lặp lại ý giữa các mục.",
};

const SUMMARY_SECTIONS: Record<SummaryDetail, string> = {
  short: `### 1. TL;DR
1–2 câu: bài báo làm gì và kết quả chính là gì.

### 2. Vấn đề nghiên cứu
Bài toán cụ thể (đầu vào/đầu ra nếu có) và vì sao nó quan trọng.

### 3. Hạn chế của các cách làm trước
Khoảng trống (gap) mà bài này nhắm tới giải quyết.

### 4. Phương pháp đề xuất
Ý tưởng cốt lõi, các thành phần chính và điểm mới so với các cách làm trước.

### 5. Thí nghiệm và kết quả
Dữ liệu hoặc thiết lập thí nghiệm, metric, baseline; 2–4 kết quả chính kèm con số cụ thể.

### 6. Đóng góp chính
2–4 đóng góp mà tác giả tuyên bố.

### 7. Hạn chế và hướng phát triển
Hạn chế tác giả thừa nhận và hướng phát triển họ đề xuất. Nhận xét riêng của bạn (nếu có) đánh dấu "(Nhận xét)".

### 8. Thuật ngữ quan trọng
3–6 thuật ngữ then chốt, mỗi thuật ngữ một gạch đầu dòng: **thuật ngữ**: giải thích trong một câu theo nghĩa được dùng trong bài.`,
  detailed: `### 1. TL;DR
1–2 câu: bài báo làm gì và kết quả chính là gì.

### 2. Vấn đề nghiên cứu
Bài toán cụ thể là gì (đầu vào/đầu ra nếu có), bối cảnh, và vì sao nó quan trọng.

### 3. Hạn chế của các cách làm trước
Các hướng tiếp cận trước đó và khoảng trống (gap) mà bài này nhắm tới giải quyết.

### 4. Phương pháp đề xuất
Ý tưởng cốt lõi, các thành phần chính và cách chúng phối hợp. Nêu rõ điểm mới so với các cách làm trước.

### 5. Thí nghiệm và kết quả
Dataset, metric, baseline; kết quả chính kèm con số cụ thể; các ablation hoặc phân tích quan trọng.

### 6. Đóng góp chính
Gạch đầu dòng các đóng góp mà tác giả tuyên bố.

### 7. Hạn chế và hướng phát triển
Hạn chế tác giả thừa nhận và hướng phát triển họ đề xuất. Có thể thêm nhận xét của bạn nhưng phải đánh dấu "(Nhận xét)".

### 8. Thuật ngữ quan trọng
5–10 thuật ngữ then chốt, mỗi thuật ngữ một gạch đầu dòng: **thuật ngữ**: giải thích ngắn theo nghĩa được dùng trong bài.`,
};

export function buildSummaryPrompt(detail: SummaryDetail = "short"): string {
  const intro =
    detail === "short"
      ? "Hãy đọc toàn bộ bài báo và viết bản tóm tắt ngắn gọn có cấu trúc theo đúng 8 mục dưới đây."
      : "Hãy đọc toàn bộ bài báo và viết bản tóm tắt chi tiết có cấu trúc theo đúng 8 mục dưới đây.";
  return `${intro} Dùng tiêu đề Markdown cấp 3 (\`###\`) cho mỗi mục.

${SUMMARY_LENGTH[detail]}

${SUMMARY_SECTIONS[detail]}

Nếu đây không phải bài nghiên cứu thực nghiệm (ví dụ survey, bài lý thuyết, position paper), giữ khung trên nhưng điều chỉnh nội dung từng mục cho phù hợp và nói rõ loại bài ở mục 1.`;
}

/** Bản tóm tắt ngắn gọn (mặc định). */
export const SUMMARY_PROMPT = buildSummaryPrompt("short");

function quoteSelection(selection: Selection): string {
  const where =
    selection.pageIndex !== undefined
      ? ` (trang ${selection.pageIndex + 1})`
      : "";
  return `Đoạn được chọn${where}:\n«${selection.text.trim()}»`;
}

const EXPLAIN_INSTRUCTIONS: Record<ExplainMode, string> = {
  explain:
    "Giải thích đoạn này: nó nói gì, vì sao tác giả viết như vậy, và nó liên quan thế nào tới phương pháp hoặc lập luận chung của bài. Nếu có thuật ngữ hoặc ký hiệu khó, giải thích luôn.",
  "translate-explain":
    "Dịch sát nghĩa đoạn này sang ngôn ngữ trả lời (giữ nguyên thuật ngữ chuyên ngành), sau đó giải thích ngắn gọn ý chính của đoạn trong bối cảnh bài báo.",
  math: [
    "Đây là một công thức hoặc biểu thức trong bài (chữ trích từ PDF có thể bị vỡ; hãy đọc công thức gốc ở trang tương ứng). Hãy:",
    "1. Viết lại công thức chuẩn bằng LaTeX.",
    "2. Giải thích từng ký hiệu.",
    "3. Giải thích ý nghĩa trực giác và vai trò của công thức trong phương pháp.",
    "4. Nếu hữu ích, cho một ví dụ số nhỏ.",
  ].join("\n"),
};

export function buildExplainPrompt(
  selection: Selection,
  mode: ExplainMode,
): string {
  return `${quoteSelection(selection)}\n\n${EXPLAIN_INSTRUCTIONS[mode]}`;
}

export function buildAskPrompt(question: string, selection?: Selection): string {
  if (!selection) return question.trim();
  return `${quoteSelection(selection)}\n\nCâu hỏi: ${question.trim()}`;
}

/** Một chú thích của người đọc (đoạn bôi màu, ghi chú...) đưa vào prompt. */
export interface AnnotationForPrompt {
  /** Trang, đánh số từ 1. */
  page: number;
  /** Mô tả ngắn, ví dụ "bôi màu Đỏ" hoặc "ghi chú". */
  label: string;
  text?: string;
  note?: string;
}

const DEFAULT_ANNOTATIONS_REQUEST =
  "Giải thích lần lượt từng đoạn trên trong bối cảnh bài báo, sau đó tóm tắt xem các đoạn này cho thấy điều gì về bài báo.";

/** Hỏi về những đoạn người đọc đã đánh dấu. */
export function buildAnnotationsPrompt(
  items: readonly AnnotationForPrompt[],
  question?: string,
): string {
  const lines = items.map((item, i) => {
    const parts = [`${i + 1}. [Trang ${item.page}, ${item.label}]`];
    if (item.text?.trim()) parts.push(`Đoạn được đánh dấu: «${item.text.trim()}»`);
    if (item.note?.trim()) parts.push(`Ghi chú của người đọc: ${item.note.trim()}`);
    return parts.join("\n   ");
  });
  const request = question?.trim() || DEFAULT_ANNOTATIONS_REQUEST;
  return `Dưới đây là các chú thích (đoạn bôi màu, ghi chú) mà người đọc đã tạo trên bài báo:\n\n${lines.join("\n")}\n\nYêu cầu: ${request}`;
}

// ---------- Đồ thị kiến thức (kiểu Graphify) ----------

/** Tên chủ đề và khái niệm đã có trong thư viện, để bài mới dùng lại đúng tên và nối được vào đồ thị. */
export interface GraphVocabulary {
  topics: readonly string[];
  concepts: readonly string[];
}

/** System prompt khi dựng đồ thị từ ghi chú (không gửi PDF). Cố định để dùng được cache. */
export const GRAPH_SYSTEM_PROMPT =
  "Bạn trích xuất đồ thị kiến thức của một bài báo khoa học để đưa vào thư viện bài báo của một nhà nghiên cứu. Chỉ trả về đúng một đối tượng JSON theo yêu cầu, không viết thêm chữ nào khác.";

const RELATION_GUIDE =
  "addresses (giải quyết), proposes (đề xuất), uses (dùng), extends (mở rộng), improves_on (cải tiến so với), compared_with (so sánh với), evaluated_on (đánh giá trên), measured_by (đo bằng), achieves (đạt), part_of (là thành phần của), applied_to (áp dụng cho), related_to (liên quan tới)";

const KIND_GUIDE =
  "problem (vấn đề nghiên cứu), method (phương pháp, kỹ thuật), model (mô hình, kiến trúc cụ thể), dataset (dữ liệu), metric (thước đo), result (kết quả định lượng chính), task (bài toán), domain (lĩnh vực ứng dụng), tool (phần mềm, công cụ), concept (khái niệm khác)";

function vocabularyList(values: readonly string[], empty: string): string {
  return values.length ? values.map((v) => `"${v.replace(/"/g, "'")}"`).join(", ") : empty;
}

/**
 * Yêu cầu dựng đồ thị của một bài: khái niệm + quan hệ + chủ đề, dạng JSON.
 * `source`: "pdf" khi Claude có toàn văn bài; "notes" khi chỉ có ghi chú đã lưu (gửi ngay trước prompt này).
 */
export function buildGraphPrompt(vocab: GraphVocabulary, source: "pdf" | "notes"): string {
  const basis =
    source === "notes"
      ? "Bạn không có toàn văn bài báo, chỉ có ghi chú của người đọc ở trên (bản tóm tắt, các câu hỏi đáp, các đoạn đã đánh dấu). Chỉ dùng thông tin trong các ghi chú đó; số trang lấy từ các ký hiệu (tr. N) nếu có."
      : "Dựa trên toàn văn bài báo đã đính kèm ở đầu cuộc trò chuyện.";
  return `Nhiệm vụ: dựng đồ thị kiến thức của bài báo này để đưa vào thư viện bài báo của người đọc. Đồ thị gồm các khái niệm chính và quan hệ giữa chúng; các bài khác nhau sẽ được nối với nhau qua khái niệm và chủ đề chung. ${basis}

Chỉ trả về một đối tượng JSON (không thêm chữ nào khác) với các trường:
- "topics": 1–3 chủ đề nghiên cứu rộng mà bài thuộc về (ví dụ "Digital Twin", "Predictive Maintenance", "Graph Neural Networks"). Viết bằng tiếng Anh, dạng cụm danh từ ngắn, viết hoa chữ cái đầu mỗi từ.
- "one_liner": một câu tiếng Việt: bài làm gì và đạt kết quả gì.
- "concepts": 8–25 khái niệm quan trọng nhất. Mỗi khái niệm có:
  - "id": mã ngắn không dấu, chữ thường, nối bằng dấu gạch (ví dụ "lstm", "nasa-cmapss");
  - "label": tên chuẩn, thường là thuật ngữ tiếng Anh như trong bài (ví dụ "Long Short-Term Memory");
  - "kind": một trong ${KIND_GUIDE};
  - "aliases": tên khác hoặc viết tắt dùng trong bài (ví dụ ["LSTM"]), có thể rỗng;
  - "definition": 1–2 câu tiếng Việt, giữ thuật ngữ tiếng Anh, giải thích khái niệm theo nghĩa dùng trong bài; với kết quả thì ghi con số cụ thể;
  - "pages": các trang nhắc tới khái niệm (số trang vật lý của PDF, bắt đầu từ 1), có thể rỗng.
- "relations": 10–40 quan hệ. Mỗi quan hệ có:
  - "source", "target": id khái niệm, hoặc "paper" để chỉ chính bài báo này;
  - "relation": một trong ${RELATION_GUIDE};
  - "note": vài chữ tiếng Việt làm rõ quan hệ (có thể rỗng);
  - "pages": trang làm căn cứ (có thể rỗng);
  - "confidence": "EXTRACTED" nếu bài viết rõ, "INFERRED" nếu bạn suy ra.
- "metadata": thông tin bài, lấy từ trang đầu (để trống "" hoặc [] nếu không rõ):
  - "title": tên đầy đủ của bài, giữ nguyên ngôn ngữ gốc;
  - "authors": danh sách tác giả theo thứ tự trong bài, mỗi người dạng "Họ, chữ cái đầu của tên." (ví dụ "Tran, M.");
  - "year": năm xuất bản, 4 chữ số.

Quy tắc:
- Bắt buộc có quan hệ từ "paper" tới vấn đề bài giải quyết (addresses) và tới phương pháp bài đề xuất (proposes).
- Chỉ lấy khái niệm thật sự quan trọng với bài. Không đưa vào khái niệm quá chung chung như "model", "data", "experiment".
- Không bịa: mọi khái niệm và con số phải có trong bài (hoặc trong ghi chú).
- Nếu một chủ đề hay khái niệm trùng nghĩa với tên đã có trong thư viện dưới đây, dùng lại đúng tên đó để bài này nối được với các bài khác. Chỉ tạo tên mới khi thật sự khác.

Chủ đề đã có trong thư viện: ${vocabularyList(vocab.topics, "(chưa có)")}
Khái niệm đã có trong thư viện: ${vocabularyList(vocab.concepts, "(chưa có)")}`;
}

/** Ghi chú của một bài (dùng khi dựng đồ thị không cần gửi PDF). */
export interface PaperNotesForPrompt {
  title: string;
  authors?: string;
  year?: string;
  summary?: string;
  qa: readonly { question: string; answer: string }[];
  highlights?: string;
}

export function buildPaperNotesContext(notes: PaperNotesForPrompt): string {
  const head = [`Tiêu đề: ${notes.title}`, notes.authors ? `Tác giả: ${notes.authors}` : "", notes.year ? `Năm: ${notes.year}` : ""].filter(Boolean).join("\n");
  const parts = [`# Ghi chú về bài báo\n${head}`];
  if (notes.summary?.trim()) parts.push(`## Bản tóm tắt đã có\n${notes.summary.trim()}`);
  if (notes.qa.length) {
    parts.push(`## Các câu hỏi đáp\n${notes.qa.map((t, i) => `### Hỏi ${i + 1}: ${t.question}\n${t.answer.trim()}`).join("\n\n")}`);
  }
  if (notes.highlights?.trim()) parts.push(`## Các đoạn người đọc đã đánh dấu\n${notes.highlights.trim()}`);
  return parts.join("\n\n");
}

// ---------- Hỏi các bài đã đọc (cả thư viện) ----------

export function buildLibrarySystemPrompt(language: ReplyLanguage): string {
  return `Bạn là trợ lý giúp một nhà nghiên cứu tra cứu và tổng hợp các bài báo khoa học họ đã đọc. Bạn không có toàn văn các bài, chỉ có ghi chú của thư viện được gửi kèm trong cuộc trò chuyện: tóm tắt một câu, chủ đề, khái niệm và quan hệ trích từ từng bài (đồ thị kiến thức), bản tóm tắt, các câu hỏi đáp trước đây và các đoạn người đọc đã đánh dấu. Mỗi bài có một mã, ví dụ [bài f-a1b2c3d4e5]. Ghi chú được gửi dần theo từng câu hỏi; ghi chú đã gửi ở các lượt trước vẫn dùng được.

Nguyên tắc:
1. Chỉ dựa vào ghi chú được cung cấp. Khi nhắc tới một bài, ghi mã bài trong ngoặc vuông ngay sau tên hoặc ý đó, đúng dạng [bài f-a1b2c3d4e5] (phần mềm biến nó thành nút mở bài). Nếu ghi chú có số trang thì ghi kèm, dạng [bài f-a1b2c3d4e5, tr. 5].
2. Nếu ghi chú không đủ để trả lời chắc chắn (ví dụ thiếu số liệu chi tiết), nói rõ điều đó và gợi ý mở bài liên quan để hỏi sâu trong bài đó.
3. Kiến thức nền ngoài ghi chú phải đánh dấu "(Ngoài thư viện)".
4. Không bịa số liệu, tên bài hay kết quả.
5. Trình bày bằng Markdown, ngắn gọn, đi thẳng vào nội dung. Khi so sánh nhiều bài có thể dùng bảng.

Ngôn ngữ: ${LANGUAGE_RULES[language]}`;
}

export function buildLibraryAskPrompt(context: string, question: string): string {
  const q = question.trim();
  return context.trim() ? `Ghi chú thư viện liên quan tới câu hỏi:\n\n${context.trim()}\n\nCâu hỏi: ${q}` : `Câu hỏi: ${q}`;
}

// ---------- Lịch sử hỏi đáp khi chuyển sang phiên mới ----------

/** Một lượt hỏi đáp đã có: yêu cầu (đã diễn đạt thành chữ) và câu trả lời. */
export interface HistoryItem {
  request: string;
  answer: string;
}

const HISTORY_ANSWER_LIMIT = 4000;

/**
 * Lịch sử hỏi đáp gửi kèm khi cuộc trò chuyện chuyển sang một phiên mới (ví dụ đổi từ Claude sang Codex),
 * để trợ lý nắm được mạch trò chuyện. Giữ các lượt mới nhất trong giới hạn `maxChars` ký tự.
 */
export function buildHistoryContext(items: readonly HistoryItem[], maxChars = 20_000): string {
  const parts: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    const answer = item.answer.trim();
    const clipped = answer.length > HISTORY_ANSWER_LIMIT ? `${answer.slice(0, HISTORY_ANSWER_LIMIT)}…` : answer;
    const part = `### Hỏi: ${item.request.trim()}\n${clipped}`;
    if (parts.length && used + part.length > maxChars) break;
    parts.unshift(part.length > maxChars ? `${part.slice(0, maxChars)}…` : part);
    used += part.length;
  }
  if (!parts.length) return "";
  const skipped = items.length - parts.length;
  const note = skipped > 0 ? ` Đã bỏ bớt ${skipped} lượt cũ nhất.` : "";
  return `Lịch sử hỏi đáp trước đó về nội dung này (cuộc trò chuyện vừa được chuyển sang phiên mới; dùng để nắm mạch trò chuyện, không cần trả lời lại).${note}\n\n${parts.join("\n\n")}`;
}

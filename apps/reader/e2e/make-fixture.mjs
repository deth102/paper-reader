// Tạo một bài báo giả 3 trang để test (nội dung biết trước, có số trang rõ ràng).
import { writeFile } from "node:fs/promises";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const PAGES = [
  [
    "Sparse Gated Widgets for Toy Classification",
    "",
    "Abstract. We study the problem of classifying toy widgets with very few labels.",
    "Previous methods such as DenseNet-Toy need thousands of labels and overfit badly.",
    "We propose Sparse Gated Widgets (SGW), a gating mechanism that selects few features.",
    "SGW reaches 97.3% accuracy on ToyBench using only 50 labels.",
  ],
  [
    "2. Method",
    "",
    "The SGW loss is L = sum_i g_i * (y_i - f(x_i))^2 + lambda * |g|_1,",
    "where g_i in [0, 1] is the gate of sample i and lambda controls sparsity.",
    "Intuitively the L1 term pushes most gates to zero so only clean samples are used.",
    "The secret calibration constant used in all experiments is 42.",
  ],
  [
    "3. Experiments",
    "",
    "Dataset: ToyBench (10 classes, 5,000 images). Metric: top-1 accuracy.",
    "Baselines: DenseNet-Toy (81.2%), LinearProbe (74.5%).",
    "SGW obtains 97.3% top-1 accuracy. Removing the L1 term drops accuracy to 88.0%.",
    "Limitation: SGW has only been tested on synthetic toy data.",
  ],
];

const pdf = await PDFDocument.create();
pdf.setTitle("Sparse Gated Widgets for Toy Classification");
const font = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
for (const lines of PAGES) {
  const page = pdf.addPage([595, 842]);
  let y = 780;
  lines.forEach((line, i) => {
    page.drawText(line, { x: 60, y, size: i === 0 ? 16 : 11, font: i === 0 ? bold : font, color: rgb(0, 0, 0) });
    y -= i === 0 ? 30 : 18;
  });
}
const out = process.argv[2] ?? new URL("./fixtures/toy-paper.pdf", import.meta.url);
await writeFile(out, await pdf.save());
console.log("written", String(out));

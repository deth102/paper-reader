/*
 * Chạy trước mỗi file test: không test nào được chạy Codex thật hay đụng tới ~/.codex của máy.
 *  - PAPER_READER_CODEX trỏ tới Codex giả (fixtures/fake-codex.mjs); test cần "máy không có Codex" thì
 *    truyền locateCodex trả về null, hoặc đặt biến này là một đường dẫn không có thật.
 *  - CODEX_HOME là thư mục tạm riêng của file test (phiên của Codex giả, models_cache.json giả).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";

const codexHome = mkdtempSync(join(tmpdir(), "paper-reader-codex-home-"));
process.env.PAPER_READER_CODEX = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
process.env.CODEX_HOME = codexHome;
// Không bao giờ để lọt API key của OpenAI vào tiến trình test.
delete process.env.OPENAI_API_KEY;
delete process.env.CODEX_API_KEY;

afterAll(() => {
  rmSync(codexHome, { recursive: true, force: true });
});

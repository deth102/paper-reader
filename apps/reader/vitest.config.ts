import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: ".",
    include: ["test/**/*.test.ts"],
    // Không bao giờ chạy Codex thật: Codex giả và CODEX_HOME tạm cho mọi test.
    setupFiles: ["test/setup.ts"],
    environment: "node",
    testTimeout: 20_000,
  },
});

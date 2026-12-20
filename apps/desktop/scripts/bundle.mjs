// Gộp mã Electron (src/main.ts) và máy chủ đọc báo (apps/reader/server) thành một file dist/main.cjs,
// để bản đóng gói không cần node_modules.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [join(root, "src", "main.ts")],
  outfile: join(root, "dist", "main.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  legalComments: "eof",
  logLevel: "info",
});

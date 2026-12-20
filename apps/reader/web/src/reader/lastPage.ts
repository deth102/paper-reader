/*
 * Nhớ trang đang đọc của từng bài (mở lại bài là về đúng chỗ cũ).
 */
const KEY = "pr-last-pages";
const MAX = 400;

function load(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => Number.isInteger(e[1]) && (e[1] as number) >= 1));
  } catch {
    return {};
  }
}

export function getLastPage(paperId: string): number | null {
  return load()[paperId] ?? null;
}

export function setLastPage(paperId: string, page: number): void {
  const all = load();
  if (all[paperId] === page) return;
  delete all[paperId];
  all[paperId] = page;
  const entries = Object.entries(all);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX))));
  } catch {
    // Hết chỗ lưu: bỏ qua.
  }
}

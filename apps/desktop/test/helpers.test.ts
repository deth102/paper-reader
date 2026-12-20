import { describe, expect, it } from "vitest";
import { externalTarget, routeFromArgv, routeFromProtocolUrl, sameOrigin, sanitizeWindowState } from "../src/helpers.ts";

describe("link paper-reader://", () => {
  it("mở đúng bài, kèm trang nếu có", () => {
    expect(routeFromProtocolUrl("paper-reader://open/f-0a1b2c3d4e")).toBe("#/paper/f-0a1b2c3d4e");
    expect(routeFromProtocolUrl("paper-reader://open/f-0123456789abcdef0123/")).toBe("#/paper/f-0123456789abcdef0123");
    expect(routeFromProtocolUrl("paper-reader://open/f-abcd1234?page=12")).toBe("#/paper/f-abcd1234?page=12");
    expect(routeFromProtocolUrl("PAPER-READER://OPEN/f-0a1b2c3d4e")).toBe("#/paper/f-0a1b2c3d4e");
  });

  it("bỏ qua link lạ hoặc mã bài không hợp lệ", () => {
    for (const bad of [
      "paper-reader://open/",
      "paper-reader://open/x-abcd1234",
      // Mã bài của bản cũ (Zotero, tải lên): không còn mở được.
      "paper-reader://open/z-ABCD1234",
      "paper-reader://open/l-abcd1234",
      "paper-reader://open/f-ab",
      "paper-reader://open/f-ABCD1234",
      "paper-reader://open/f-abcd1234/extra",
      "paper-reader://delete/f-abcd1234",
      "paper-reader://open/f-abcd%22%3Balert(1)",
      "paper-reader://open/%E0%A4%A",
      "https://open/f-abcd1234",
      "không phải link",
    ]) {
      expect(routeFromProtocolUrl(bad), bad).toBeNull();
    }
    expect(routeFromProtocolUrl("paper-reader://open/f-abcd1234?page=abc")).toBe("#/paper/f-abcd1234");
    expect(routeFromProtocolUrl("paper-reader://open/f-abcd1234?page=0")).toBe("#/paper/f-abcd1234");
  });

  it("tìm link trong tham số dòng lệnh khi Windows mở app", () => {
    expect(routeFromArgv(["C:\\Paper Reader\\Paper Reader.exe", "--flag", "paper-reader://open/f-abcd1234?page=3"])).toBe(
      "#/paper/f-abcd1234?page=3",
    );
    expect(routeFromArgv(["Paper Reader.exe"])).toBeNull();
    expect(routeFromArgv(["Paper Reader.exe", "paper-reader://open/bad", "paper-reader://open/f-abcd1234"])).toBe("#/paper/f-abcd1234");
  });
});

describe("link ra ngoài", () => {
  it("chỉ mở các giao thức an toàn bằng ứng dụng ngoài", () => {
    expect(externalTarget("https://arxiv.org/abs/1234")).toBe("https://arxiv.org/abs/1234");
    expect(externalTarget("mailto:someone@example.com")).not.toBeNull();
    // Đã bỏ tích hợp Obsidian và Zotero: các link này không còn được mở.
    expect(externalTarget("obsidian://open?path=C%3A%5Cvault%5Cnote.md")).toBeNull();
    expect(externalTarget("zotero://open-pdf/library/items/ABCD1234")).toBeNull();
    expect(externalTarget("file:///C:/Windows/System32/calc.exe")).toBeNull();
    expect(externalTarget("javascript:alert(1)")).toBeNull();
    expect(externalTarget("ms-settings:privacy")).toBeNull();
    expect(externalTarget("không phải link")).toBeNull();
  });

  it("so cùng nguồn (origin)", () => {
    expect(sameOrigin("http://127.0.0.1:5179/#/paper/f-abcd1234", "http://127.0.0.1:5179/")).toBe(true);
    expect(sameOrigin("http://127.0.0.1:5180/", "http://127.0.0.1:5179/")).toBe(false);
    expect(sameOrigin("https://example.com/", "http://127.0.0.1:5179/")).toBe(false);
    expect(sameOrigin("rác", "http://127.0.0.1:5179/")).toBe(false);
  });
});

describe("vị trí cửa sổ", () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const second = { x: 1920, y: 0, width: 1280, height: 1000 };

  it("lần đầu: kích thước mặc định, không quá màn hình", () => {
    expect(sanitizeWindowState(null, primary, [primary])).toEqual({ width: 1360, height: 900, maximized: false });
    const small = { x: 0, y: 0, width: 1366, height: 728 };
    expect(sanitizeWindowState(undefined, small, [small])).toEqual({ width: 1360, height: 728, maximized: false });
  });

  it("giữ vị trí cũ khi vẫn nằm trong màn hình", () => {
    const saved = { x: 2000, y: 50, width: 1000, height: 800, maximized: true };
    expect(sanitizeWindowState(saved, primary, [primary, second])).toEqual(saved);
  });

  it("bỏ vị trí cũ khi màn hình phụ đã rút ra; giới hạn kích thước", () => {
    expect(sanitizeWindowState({ x: 2000, y: 50, width: 1000, height: 800 }, primary, [primary])).toEqual({
      width: 1000,
      height: 800,
      maximized: false,
    });
    expect(sanitizeWindowState({ x: 10, y: 10, width: 100, height: 5000 }, primary, [primary])).toEqual({
      x: 10,
      y: 10,
      width: 820,
      height: 1040,
      maximized: false,
    });
    expect(sanitizeWindowState({ width: "rộng", height: Number.NaN }, primary, [primary])).toEqual({
      width: 1360,
      height: 900,
      maximized: false,
    });
  });
});

// Bộ quét mã TS/TSX tối giản cho test độ phủ bản dịch (test/i18n.test.ts).
// Không phải trình phân tích cú pháp đầy đủ: chỉ cần tách đúng chú thích, chuỗi, template literal, regex và JSX
// (thẻ, thuộc tính, chữ giữa các thẻ) để biết chữ tiếng Việt nào chưa đi qua t()/msg().
// TypeScript 7 bản native không có JS API nên không dùng được bộ phân tích của TypeScript ở đây.

export interface Span {
  start: number;
  end: number;
}

export type Token =
  | (Span & { kind: "str"; value: string; raw: string; jsx: boolean })
  | (Span & { kind: "tpl"; quasis: (Span & { raw: string })[]; exprs: Span[] })
  | (Span & { kind: "jsxText"; raw: string; value: string; pure: boolean })
  | (Span & { kind: "ident"; value: string })
  | (Span & { kind: "punct"; value: string })
  | (Span & { kind: "num" | "regex" })
  | (Span & { kind: "comment"; value: string });

/** Chữ cái có dấu riêng của tiếng Việt (gồm cả đ/Đ). */
export const VIETNAMESE = /[àáâãèéêìíòóôõùúýăđĩũơưÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝĂĐĨŨƠƯ\u1EA0-\u1EF9]/;

const PUNCTS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "**", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>",
];
/** Sau các dấu này, `/` mở một regex và `<` (trong .tsx) mở một thẻ JSX. */
const EXPR_PUNCT = new Set(["(", "[", "{", "}", ",", ";", ":", "?", "=", "=>", "!", "&", "&&", "|", "||", "??", "+", "-", "*", "%", "^", "~", "<", ">", "<=", ">=", "==", "===", "!=", "!==", "+=", "-=", "*=", "/=", "%=", "&&=", "||=", "??=", "...", "**"]);
const EXPR_KEYWORDS = new Set(["return", "case", "default", "do", "else", "in", "of", "typeof", "void", "delete", "new", "throw", "yield", "await", "instanceof"]);

const isIdStart = (c: string) => /[A-Za-z_$\u0080-\uffff]/.test(c);
const isIdPart = (c: string) => /[\w$\u0080-\uffff]/.test(c);

/** Giải mã escape trong chuỗi JS (\n, \", \u00e0, \u{1F600}, \x41...). */
export function unescapeJs(raw: string): string {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_, seq: string) => {
    if (seq.startsWith("u{")) return String.fromCodePoint(parseInt(seq.slice(2, -1), 16));
    if (seq.length > 1 && (seq[0] === "u" || seq[0] === "x")) return String.fromCharCode(parseInt(seq.slice(1), 16));
    if (seq === "\n" || seq === "\r\n" || seq === "\r") return "";
    return ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" } as Record<string, string>)[seq] ?? seq;
  });
}

/** Chữ JSX theo cách React/Preact hiểu: bỏ khoảng trắng đầu/cuối mỗi dòng, nối các dòng bằng một dấu cách. */
export function jsxTextValue(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  const parts: string[] = [];
  lines.forEach((line, i) => {
    let text = line.replace(/\t/g, " ");
    if (i > 0) text = text.replace(/^\s+/, "");
    if (i < lines.length - 1) text = text.replace(/\s+$/, "");
    if (text) parts.push(text);
  });
  return parts.join(" ");
}

export function scan(src: string, jsx: boolean): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  /** Token có nghĩa gần nhất (không tính chú thích), để phân biệt regex/phép chia và JSX/dấu nhỏ hơn. */
  let prev: Token | null = null;
  const push = <T extends Token>(tok: T): T => {
    tokens.push(tok);
    if (tok.kind !== "comment") prev = tok;
    return tok;
  };
  const exprPosition = () => {
    const p = prev as Token | null;
    if (!p) return true;
    if (p.kind === "punct") return EXPR_PUNCT.has(p.value);
    if (p.kind === "ident") return EXPR_KEYWORDS.has(p.value);
    return false;
  };
  const fail = (what: string): never => {
    const line = src.slice(0, pos).split("\n").length;
    throw new Error(`i18nScan: ${what} ở dòng ${line}`);
  };

  function comment(): boolean {
    if (src.startsWith("//", pos)) {
      const end = src.indexOf("\n", pos);
      const stop = end < 0 ? src.length : end;
      push({ kind: "comment", start: pos, end: stop, value: src.slice(pos, stop) });
      pos = stop;
      return true;
    }
    if (src.startsWith("/*", pos)) {
      const end = src.indexOf("*/", pos + 2);
      if (end < 0) fail("chú thích /* chưa đóng");
      push({ kind: "comment", start: pos, end: end + 2, value: src.slice(pos, end + 2) });
      pos = end + 2;
      return true;
    }
    return false;
  }
  function skipSpace() {
    for (;;) {
      while (pos < src.length && /\s/.test(src[pos]!)) pos++;
      if (!comment()) return;
    }
  }
  function string(quote: string, isJsx: boolean) {
    const start = pos;
    pos++;
    while (pos < src.length && src[pos] !== quote) {
      if (!isJsx && src[pos] === "\\") pos++;
      else if (!isJsx && src[pos] === "\n") fail("chuỗi chưa đóng");
      pos++;
    }
    if (pos >= src.length) fail("chuỗi chưa đóng");
    pos++;
    const raw = src.slice(start + 1, pos - 1);
    push({ kind: "str", start, end: pos, raw, value: isJsx ? raw : unescapeJs(raw), jsx: isJsx });
  }
  function template() {
    const tok = push({ kind: "tpl", start: pos, end: pos, quasis: [], exprs: [] } as Token & { kind: "tpl" });
    pos++;
    let qStart = pos;
    for (;;) {
      if (pos >= src.length) fail("template literal chưa đóng");
      const c = src[pos]!;
      if (c === "\\") {
        pos += 2;
        continue;
      }
      if (c === "`") {
        tok.quasis.push({ start: qStart, end: pos, raw: src.slice(qStart, pos) });
        pos++;
        tok.end = pos;
        prev = tok;
        return;
      }
      if (c === "$" && src[pos + 1] === "{") {
        tok.quasis.push({ start: qStart, end: pos, raw: src.slice(qStart, pos) });
        pos += 2;
        const exprStart = pos;
        prev = { kind: "punct", start: pos - 1, end: pos, value: "{" };
        code(true);
        tok.exprs.push({ start: exprStart, end: pos - 1 });
        qStart = pos;
        continue;
      }
      pos++;
    }
  }
  function regex() {
    const start = pos;
    pos++;
    let inClass = false;
    while (pos < src.length) {
      const c = src[pos]!;
      if (c === "\\") pos += 2;
      else if (c === "\n") fail("regex chưa đóng");
      else {
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        pos++;
      }
    }
    pos++;
    while (pos < src.length && /[a-z]/.test(src[pos]!)) pos++;
    push({ kind: "regex", start, end: pos });
  }
  function jsxName() {
    const start = pos;
    while (pos < src.length && /[\w$.:\-]/.test(src[pos]!)) pos++;
    return src.slice(start, pos);
  }
  /** Một thẻ JSX, từ dấu `<` tới hết thẻ đóng. Trả về true nếu thẻ có phần con (thẻ tự đóng như icon thì không). */
  function jsxElement(): boolean {
    pos++;
    skipSpace();
    if (src[pos] === ">") {
      pos++;
      return jsxChildren();
    }
    jsxName();
    for (;;) {
      skipSpace();
      if (pos >= src.length) fail("thẻ JSX chưa đóng");
      if (src.startsWith("/>", pos)) {
        pos += 2;
        return false;
      }
      if (src[pos] === ">") {
        pos++;
        return jsxChildren();
      }
      if (src[pos] === "{") {
        pos++;
        prev = { kind: "punct", start: pos - 1, end: pos, value: "{" };
        code(true);
        continue;
      }
      if (!jsxName()) fail(`ký tự lạ trong thẻ JSX: ${src[pos]}`);
      skipSpace();
      if (src[pos] !== "=") continue;
      pos++;
      skipSpace();
      const c = src[pos];
      if (c === '"' || c === "'") string(c, true);
      else if (c === "{") {
        pos++;
        prev = { kind: "punct", start: pos - 1, end: pos, value: "{" };
        code(true);
      } else if (c === "<") jsxElement();
      else fail("giá trị thuộc tính JSX lạ");
    }
  }
  /**
   * Phần con của một thẻ JSX, tới hết thẻ đóng; trả về true nếu có phần con. Chữ là "pure" khi nó là phần con duy nhất
   * (không kể khoảng trắng, chú thích và thẻ tự đóng như <Icon />): khi đó nó là một câu trọn vẹn, bọc t() được ngay.
   */
  function jsxChildren(): boolean {
    const texts: (Token & { kind: "jsxText" })[] = [];
    let others = 0;
    for (;;) {
      if (pos >= src.length) fail("thẻ JSX chưa đóng");
      const c = src[pos]!;
      if (c === "<") {
        if (src[pos + 1] === "/") {
          const end = src.indexOf(">", pos);
          if (end < 0) fail("thẻ đóng JSX lỗi");
          pos = end + 1;
          const pure = texts.length === 1 && others === 0;
          for (const text of texts) text.pure = pure;
          return texts.length > 0 || others > 0;
        }
        if (jsxElement()) others++;
        continue;
      }
      if (c === "{") {
        pos++;
        const before = tokens.length;
        prev = { kind: "punct", start: pos - 1, end: pos, value: "{" };
        code(true);
        // {/* chú thích */} không tính là phần con.
        if (tokens.slice(before).some((t) => t.kind !== "comment")) others++;
        continue;
      }
      const start = pos;
      while (pos < src.length && src[pos] !== "<" && src[pos] !== "{") pos++;
      const raw = src.slice(start, pos);
      if (raw.trim()) {
        const value = jsxTextValue(raw);
        texts.push(push({ kind: "jsxText", start, end: pos, raw, value: value.trim(), pure: false }));
      }
    }
  }
  /** Mã JS/TS; với `untilBrace`, dừng sau dấu `}` không cặp (hết `${...}` hoặc `{...}` trong JSX). */
  function code(untilBrace: boolean) {
    let depth = 0;
    while (pos < src.length) {
      const c = src[pos]!;
      if (/\s/.test(c)) {
        pos++;
        continue;
      }
      if (c === "/" && (src[pos + 1] === "/" || src[pos + 1] === "*")) {
        comment();
        continue;
      }
      if (c === '"' || c === "'") {
        string(c, false);
        continue;
      }
      if (c === "`") {
        template();
        continue;
      }
      if (c === "/" && exprPosition()) {
        regex();
        continue;
      }
      if (jsx && c === "<" && exprPosition() && /[A-Za-z_$>]/.test(src[pos + 1] ?? "")) {
        jsxElement();
        prev = { kind: "ident", start: pos, end: pos, value: "<jsx>" };
        continue;
      }
      if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[pos + 1] ?? ""))) {
        const start = pos;
        while (pos < src.length && /[\w.]/.test(src[pos]!)) pos++;
        push({ kind: "num", start, end: pos });
        continue;
      }
      if (isIdStart(c) || (c === "#" && isIdStart(src[pos + 1] ?? ""))) {
        const start = pos;
        pos++;
        while (pos < src.length && isIdPart(src[pos]!)) pos++;
        push({ kind: "ident", start, end: pos, value: src.slice(start, pos) });
        continue;
      }
      if (c === "{") depth++;
      if (c === "}") {
        if (depth === 0 && untilBrace) {
          pos++;
          prev = { kind: "punct", start: pos - 1, end: pos, value: ")" };
          return;
        }
        depth--;
      }
      const op = PUNCTS.find((p) => src.startsWith(p, pos)) ?? c;
      push({ kind: "punct", start: pos, end: pos + op.length, value: op });
      pos += op.length;
    }
    if (untilBrace) fail("thiếu dấu }");
  }

  code(false);
  return tokens;
}

export interface Finding {
  line: number;
  kind: "str" | "tpl" | "jsxText";
  text: string;
  token: Token;
}

export interface Analysis {
  /** Khóa trong t("…") / msg("…"). */
  keys: { key: string; line: number }[];
  /** Chữ tiếng Việt chưa đi qua t()/msg() (không tính dòng có đánh dấu i18n-skip). */
  findings: Finding[];
  /** t(`…`) hoặc t("…" + x): khóa phải là chuỗi cố định để test tìm được. */
  dynamicKeys: number[];
  tokens: Token[];
  /** Dòng (tính từ 1) bị bỏ qua bởi i18n-skip / i18n-skip-start … i18n-skip-end. */
  skipped: (line: number) => boolean;
  lineOf: (offset: number) => number;
}

export function analyze(src: string, jsx: boolean): Analysis {
  const tokens = scan(src, jsx);
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const skipLines = new Set<number>();
  const blocks: [number, number][] = [];
  let open = 0;
  for (const tok of tokens) {
    if (tok.kind !== "comment") continue;
    const line = lineOf(tok.start);
    if (tok.value.includes("i18n-skip-start")) open = line;
    else if (tok.value.includes("i18n-skip-end")) {
      if (open) blocks.push([open, line]);
      open = 0;
    } else if (tok.value.includes("i18n-skip")) skipLines.add(line);
  }
  if (open) blocks.push([open, Number.MAX_SAFE_INTEGER]);
  const skipped = (line: number) => skipLines.has(line) || blocks.some(([a, b]) => line >= a && line <= b);

  const significant = tokens.filter((t) => t.kind !== "comment");
  const keys: Analysis["keys"] = [];
  const dynamicKeys: number[] = [];
  const used = new Set<Token>();
  significant.forEach((tok, i) => {
    if (tok.kind !== "ident" || (tok.value !== "t" && tok.value !== "msg")) return;
    const before = significant[i - 1];
    if (before?.kind === "punct" && (before.value === "." || before.value === "?.")) return;
    const paren = significant[i + 1];
    if (paren?.kind !== "punct" || paren.value !== "(") return;
    const arg = significant[i + 2];
    if (arg?.kind === "str") {
      keys.push({ key: arg.value, line: lineOf(arg.start) });
      used.add(arg);
      const after = significant[i + 3];
      if (after?.kind !== "punct" || (after.value !== ")" && after.value !== ",")) dynamicKeys.push(lineOf(arg.start));
    } else if (arg?.kind === "tpl") dynamicKeys.push(lineOf(arg.start));
  });

  const findings: Finding[] = [];
  for (const tok of tokens) {
    if (used.has(tok)) continue;
    if (tok.kind === "str" && VIETNAMESE.test(tok.value)) {
      const line = lineOf(tok.start);
      if (!skipped(line)) findings.push({ line, kind: "str", text: tok.value, token: tok });
    } else if (tok.kind === "tpl") {
      for (const q of tok.quasis) {
        if (!VIETNAMESE.test(q.raw)) continue;
        const line = lineOf(q.start + (q.raw.length - q.raw.trimStart().length));
        if (!skipped(line)) findings.push({ line, kind: "tpl", text: q.raw, token: tok });
      }
    } else if (tok.kind === "jsxText" && VIETNAMESE.test(tok.value)) {
      const line = lineOf(tok.start + (tok.raw.length - tok.raw.trimStart().length));
      if (!skipped(line)) findings.push({ line, kind: "jsxText", text: tok.value, token: tok });
    }
  }
  return { keys, findings, dynamicKeys, tokens, skipped, lineOf };
}

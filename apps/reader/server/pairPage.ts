/*
 * Trang ghép nối: máy chưa ghép nối (iPad) mở cổng "Dùng trên iPad" thì thấy trang này thay cho giao diện.
 * Tự chứa (không tải file nào khác ngoài biểu tượng), vì máy chưa ghép nối không được tải giao diện chính.
 * Theo theme, màu nhấn và ngôn ngữ giao diện trong Cài đặt (bảng màu rút gọn từ web/src/styles.css).
 */
import { t, uiLanguage } from "../shared/i18n.ts";
import type { Accent, Settings, Theme } from "../shared/types.ts";

const LOGO = `<svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true"><rect x="5" y="3" width="22" height="26" rx="3" fill="#355caa"/><rect x="9" y="9" width="14" height="3" rx="1.5" fill="#ffd400"/><rect x="9" y="15" width="14" height="2" rx="1" fill="#fff"/><rect x="9" y="20" width="10" height="2" rx="1" fill="#fff"/></svg>`;

interface Palette {
  scheme: "light" | "dark";
  panel: string;
  surface: string;
  text: string;
  text2: string;
  line: string;
  inputLine: string;
  button: string;
  buttonText: string;
  danger: string;
  dangerBg: string;
  dangerLine: string;
  shadow: string;
  focusWidth: string;
}

const PALETTES: Record<Theme, Palette> = {
  light: {
    scheme: "light",
    panel: "#f6f5f1",
    surface: "#ffffff",
    text: "#1d1d1b",
    text2: "#5c5a53",
    line: "#e7e5de",
    inputLine: "#d3d0c6",
    button: "#1d1d1b",
    buttonText: "#ffffff",
    danger: "#b42318",
    dangerBg: "#fdf3f1",
    dangerLine: "#f0cbc4",
    shadow: "0 12px 32px rgba(29,29,27,.08)",
    focusWidth: "3px",
  },
  dark: {
    scheme: "dark",
    panel: "#23221f",
    surface: "#2a2926",
    text: "#edebe5",
    text2: "#b5b2a9",
    line: "#34322e",
    inputLine: "#4a4843",
    button: "#edebe5",
    buttonText: "#1b1a18",
    danger: "#ff8a7a",
    dangerBg: "#3a1f1b",
    dangerLine: "#6b3229",
    shadow: "0 12px 32px rgba(0,0,0,.35)",
    focusWidth: "3px",
  },
  sepia: {
    scheme: "light",
    panel: "#f3ebd9",
    surface: "#fbf6ea",
    text: "#3b2f20",
    text2: "#6b5a43",
    line: "#e6dcc6",
    inputLine: "#d2c5aa",
    button: "#3b2f20",
    buttonText: "#fbf6ea",
    danger: "#a8281a",
    dangerBg: "#fbefe8",
    dangerLine: "#ecc9bc",
    shadow: "0 12px 32px rgba(59,47,32,.1)",
    focusWidth: "3px",
  },
  contrast: {
    scheme: "light",
    panel: "#ffffff",
    surface: "#ffffff",
    text: "#000000",
    text2: "#1f1f1f",
    line: "#000000",
    inputLine: "#000000",
    button: "#000000",
    buttonText: "#ffffff",
    danger: "#a3000b",
    dangerBg: "#fff0f0",
    dangerLine: "#a3000b",
    shadow: "none",
    focusWidth: "4px",
  },
};

/** Màu bút dạ quang (gạch dưới tên app, viền khi chọn); theme Tối dùng bản đậm. */
const ACCENT_HL: Record<Accent, readonly [light: string, dark: string]> = {
  yellow: ["#ffd23f", "#d9ad2b"],
  pink: ["#ff8fb8", "#e07a9f"],
  green: ["#7ed98b", "#5fbf6e"],
  blue: ["#7cc4ff", "#5aaee8"],
  orange: ["#ffa94d", "#e8913c"],
  purple: ["#b7a6ff", "#9b88f0"],
};

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Câu đã dịch, giữ thẻ <b> (câu lấy từ từ điển của app, không chứa dữ liệu người dùng). */
function html(text: string): string {
  return escapeHtml(text).replace(/&lt;(\/?)b&gt;/g, "<$1b>");
}

/** Giá trị cho script nội tuyến: không để lọt "</script>". */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function pairPage(settings: Pick<Settings, "theme" | "accent">): string {
  const theme: Theme = PALETTES[settings.theme] ? settings.theme : "light";
  const p = PALETTES[theme];
  const [hlLight, hlDark] = ACCENT_HL[settings.accent] ?? ACCENT_HL.yellow;
  const pairLabel = t("Ghép nối");
  const words = {
    pair: pairLabel,
    sixDigits: t("Mã gồm 6 chữ số."),
    pairing: t("Đang ghép nối…"),
    failed: t("Không ghép nối được (lỗi {status})."),
    offline: t("Không kết nối được tới máy tính. Kiểm tra máy tính còn bật và Tailscale đang chạy trên cả hai máy."),
  };
  return `<!doctype html>
<html lang="${uiLanguage()}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${p.panel}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Paper Reader">
<meta name="apple-mobile-web-app-status-bar-style" content="${theme === "dark" ? "black" : "default"}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>${escapeHtml(t("Ghép nối · Paper Reader"))}</title>
<style>
  :root {
    color-scheme: ${p.scheme}; --text: ${p.text}; --text-2: ${p.text2}; --line: ${p.line}; --panel: ${p.panel}; --surface: ${p.surface};
    --input-line: ${p.inputLine}; --button: ${p.button}; --button-text: ${p.buttonText}; --rail: ${theme === "dark" ? hlDark : hlLight};
    --danger: ${p.danger}; --danger-bg: ${p.dangerBg}; --danger-line: ${p.dangerLine};
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    font: 16px/1.5 -apple-system, "Segoe UI", system-ui, Roboto, Arial, sans-serif; color: var(--text); background: var(--panel);
    display: grid; place-items: center; min-height: 100vh; min-height: 100dvh;
    padding: max(24px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
  }
  main { width: 100%; max-width: 460px; background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 28px 26px 24px; box-shadow: ${p.shadow}; }
  .brand { display: flex; align-items: center; gap: 12px; font-weight: 700; font-size: 18px; }
  .brand span { background: linear-gradient(transparent 55%, var(--rail) 55%); padding: 0 2px; }
  h1 { font-size: 24px; line-height: 1.25; margin: 22px 0 8px; }
  p { margin: 0; }
  .lead { color: var(--text-2); }
  form { margin-top: 22px; display: grid; gap: 12px; }
  label { font-weight: 600; font-size: 15px; }
  input {
    font: 600 34px/1.2 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: .12em; text-align: center;
    width: 100%; padding: 14px 12px; border: 1.5px solid var(--input-line); border-radius: 10px; color: var(--text); background: var(--surface);
  }
  input:focus { outline: ${p.focusWidth} solid var(--rail); outline-offset: 1px; border-color: var(--text); }
  button {
    font-family: inherit; font-weight: 600; font-size: 17px; line-height: 1; min-height: 50px; border: 0; border-radius: 10px;
    background: var(--button); color: var(--button-text); cursor: pointer; touch-action: manipulation;
  }
  button:focus-visible { outline: ${p.focusWidth} solid var(--rail); outline-offset: 2px; }
  button:disabled { opacity: .55; cursor: default; }
  .err { color: var(--danger); background: var(--danger-bg); border: 1px solid var(--danger-line); border-radius: 8px; padding: 10px 12px; font-size: 15px; }
  .tip { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--line); color: var(--text-2); font-size: 15px; }
  .tip h2 { font-size: 15px; margin: 0 0 4px; color: var(--text); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <div class="brand">${LOGO}<span>Paper Reader</span></div>
  <h1>${html(t("Ghép nối máy này với máy tính"))}</h1>
  <p class="lead">${html(t("Trên máy tính, mở <b>Cài đặt → Dùng trên iPad</b> để xem mã 6 số, rồi nhập vào đây. Chỉ cần làm một lần."))}</p>
  <form id="pair" novalidate>
    <label for="code">${html(t("Mã ghép nối"))}</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" placeholder="000 000" autofocus>
    <button id="go" type="submit">${html(pairLabel)}</button>
    <p id="err" class="err" role="alert" hidden></p>
  </form>
  <section class="tip" id="tip">
    <h2>${html(t("Mở như một app"))}</h2>
    <p>${html(t("Trong Safari, bấm nút Chia sẻ (ô vuông có mũi tên lên) → <b>Thêm vào MH chính</b>. App ở màn hình chính có đăng nhập riêng, nên lần đầu mở nó bạn nhập mã thêm một lần: sau mỗi lần ghép nối, máy tính hiện một mã mới."))}</p>
  </section>
</main>
<script>
(function () {
  var L = ${scriptJson(words)};
  var standalone = navigator.standalone === true || (window.matchMedia && matchMedia("(display-mode: standalone)").matches);
  if (standalone) document.getElementById("tip").hidden = true;
  var form = document.getElementById("pair");
  var input = document.getElementById("code");
  var button = document.getElementById("go");
  var err = document.getElementById("err");
  var busy = false;
  function digits() { return input.value.replace(/\\D/g, "").slice(0, 6); }
  function showError(message) { err.textContent = message; err.hidden = false; }
  input.addEventListener("input", function () {
    var d = digits();
    input.value = d.length > 3 ? d.slice(0, 3) + " " + d.slice(3) : d;
    err.hidden = true;
    if (d.length === 6) submit();
  });
  form.addEventListener("submit", function (e) { e.preventDefault(); submit(); });
  function submit() {
    var code = digits();
    if (busy) return;
    if (code.length !== 6) { showError(L.sixDigits); return; }
    busy = true;
    button.disabled = true;
    button.textContent = L.pairing;
    fetch("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Paper-Reader": "1" },
      body: JSON.stringify({ code: code, touch: navigator.maxTouchPoints > 0, standalone: standalone }),
      credentials: "same-origin",
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.ok) { location.replace("/" + location.hash); return; }
          showError(data.error || L.failed.replace("{status}", String(res.status)));
          input.value = "";
          input.focus();
        });
      })
      .catch(function () { showError(L.offline); })
      .then(function () {
        busy = false;
        button.disabled = false;
        button.textContent = L.pair;
      });
  }
})();
</script>
</body>
</html>
`;
}

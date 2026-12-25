---
name: Paper Reader
description: Bút dạ quang. Giấy trắng, chữ mực, một màu vàng dạ quang đánh dấu chỗ quan trọng.
colors:
  canvas: "#ffffff"
  panel: "#f6f5f1"
  viewer-bg: "#e5e3dc"
  text: "#1d1d1b"
  text-2: "#5c5a53"
  text-3: "#6d6a62"
  line: "#e7e5de"
  line-2: "#efede7"
  line-strong: "#d3d0c6"
  btn-line: "#dcd9d0"
  rail-bg: "#ffd23f"
  rail-fg: "#2a2720"
  sel: "#fff3b0"
  sel-line: "#ecd77a"
  accent-hover: "#34332f"
  danger: "#b42318"
  danger-bg: "#fdf3f1"
  danger-line: "#f0cbc4"
  warn-text: "#8a5a00"
  warn-bg: "#fffaeb"
  warn-line: "#eedc9c"
  ok-text: "#2f7a3e"
  ok-bg: "#f1f8f2"
  ok-line: "#cfe6d4"
  kind-domain: "#ffd23f"
  kind-problem: "#ff5d8f"
  kind-method: "#5cc46a"
  kind-model: "#1fb3cc"
  kind-task: "#ff8a3d"
  kind-metric: "#8a78f5"
  kind-tool: "#a3a8ad"
  kind-dataset: "#b98a5e"
  kind-result: "#3d6fd9"
  kind-concept: "#e7e5de"
  graph-edge: "#c9c6bd"
typography:
  page-title:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "22px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  view-title:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "21px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  panel-title:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  control:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 500
  meta:
    fontFamily: '"Be Vietnam Pro", "Segoe UI", system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 400
  mono:
    fontFamily: '"Cascadia Mono", Consolas, ui-monospace, monospace'
    fontSize: "12px"
    fontWeight: 400
rounded:
  sm: "7px"
  md: "8px"
  lg: "10px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "10px"
  lg: "14px"
  xl: "24px"
components:
  button:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 13px"
    height: "34px"
  button-primary:
    backgroundColor: "{colors.text}"
    textColor: "{colors.canvas}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 13px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-small:
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "28px"
  rail:
    backgroundColor: "{colors.rail-bg}"
    textColor: "{colors.rail-fg}"
    width: "56px"
  rail-button-active:
    backgroundColor: "{colors.text}"
    textColor: "{colors.rail-bg}"
    rounded: "{rounded.lg}"
    size: "40px"
  tab-active:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    height: "35px"
  tree-item:
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "32px"
  table-row-selected:
    backgroundColor: "{colors.sel}"
    textColor: "{colors.text}"
  cite-chip:
    backgroundColor: "{colors.sel}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 7px"
  menu:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "5px"
  banner-warn:
    backgroundColor: "{colors.warn-bg}"
    textColor: "{colors.text}"
    rounded: "9px"
    padding: "9px 12px"
---

# Design System: Paper Reader

## Overview

**Creative North Star: "Bút dạ quang"**

Paper Reader là bàn đọc của nhà nghiên cứu: trang giấy, chữ mực và một cây bút dạ quang vàng. Màu vàng chỉ xuất hiện ở chỗ cần đánh dấu:

- cột icon bên trái, cũng là nét nhận diện của app;
- dòng đang chọn;
- chip trích dẫn số trang;
- điểm đang chọn trên đồ thị.

Còn lại là giấy (trắng, ngà) và mực (đen ấm, xám ấm).

Đây là app để làm việc, nên bố cục theo lối quen thuộc của công cụ đọc báo: cột icon, thanh tab, cây thư mục, bảng sắp xếp được, khung trợ lý bên phải. Cá tính nằm ở bảng màu, ở phông Be Vietnam Pro, ở độ dày đặc vừa phải và ở cột vàng, không nằm ở bố cục lạ mắt. Hướng này là hướng A trong bốn bản phác thảo ở `.impeccable/mocks/decision/`, do người dùng chọn.

Đã loại hẳn: gradient, kính mờ, emoji làm icon, hộp `confirm()` hay `alert()` của trình duyệt.

**Key Characteristics:**
- Giấy và mực, một màu nhấn duy nhất: mặc định là vàng dạ quang, đổi được ở Cài đặt → Giao diện.
- Phẳng: bóng đổ chỉ dành cho lớp nổi tạm thời (menu, popup, toast).
- Dày đặc vừa phải: chữ thao tác 13px, không chữ nào nhỏ hơn 11px.
- Icon Lucide nét 1.75, cùng cỡ trong một hàng.

## Colors

Nền trắng và ngà ấm, chữ mực ấm, một màu vàng. Màu trạng thái (đỏ, vàng cam, xanh lá) chỉ dùng cho thông báo.

Mục này tả theme Sáng (mặc định). Các theme khác và các màu nhấn ở mục [Themes và màu nhấn](#themes-và-màu-nhấn).

### Primary
- **Vàng dạ quang** (`rail-bg`): nền cột icon, chữ và icon nhấn trên nền mực (nút đang chọn ở cột icon, toast), điểm đang chọn trên đồ thị.
- **Vàng chọn** (`sel`, viền `sel-line`): dòng đang chọn trong bảng bài, chip trích dẫn `tr. N`, chip tên bài trong câu trả lời.

### Neutral
- **Giấy trắng** (`canvas`): vùng nội dung, tab đang mở, menu, ô nhập.
- **Khung giấy** (`panel`): cột cây thư mục, thanh tab, khung xác nhận, ô hiện đường dẫn.
- **Bàn đọc** (`viewer-bg`): nền phía sau trang PDF.
- **Mực** (`text`): chữ chính, nút chính, viền focus, điểm bài trên đồ thị.
- **Mực nhạt** (`text-2`, `text-3`): chữ phụ và nhãn, đều đạt tỉ lệ tương phản ≥ 4,5:1 trên cả `canvas` lẫn `panel`.
- **Đường kẻ** (`line`, `line-2`, `line-strong`, `btn-line`): tách vùng, viền nút.

### Trạng thái
- **Đỏ** (`danger`, `danger-bg`, `danger-line`): xóa, lỗi.
- **Vàng cam** (`warn-*`): banner “bài không còn file”, ghi chú khi chọn model.
- **Xanh lá** (`ok-*`): Claude Code sẵn sàng, chip hạn mức của gói.

### Màu dữ liệu
- **Loại khái niệm** (`kind-*`): mỗi loại một màu, khai báo ở `apps/reader/web/src/graph/colors.ts`. Mọi điểm có viền mực để màu sáng vẫn nổi trên nền trắng. Đường nối dùng `graph-edge`.
- **Cờ thư mục:** dùng sáu màu sáng đầu bảng (`FOLDER_PALETTE` trong `apps/reader/web/src/library/libraryStore.ts`). Bài chưa xếp thư mục dùng màu `graph-edge`.

### Named Rules
**The One Highlighter Rule.** Màu nhấn (mặc định vàng dạ quang) là màu nhấn duy nhất. Ngoài cột icon mà một màn hình có hơn ba chỗ màu nhấn thì đang có chỗ lạm dụng.

**The Ink Button Rule.** Nút chính là nút mực: nền `text`, chữ trắng (theme Tối đảo lại: nút mực sáng, chữ tối). Không làm nút màu nhấn, vì màu nhấn đã dành cho việc đánh dấu.

**The No Yellow Text Rule.** Không đặt chữ màu nhấn trên nền sáng: chữ vàng trên nền trắng có tỉ lệ tương phản dưới 2:1. Chữ màu nhấn chỉ đặt trên nền mực.

## Themes và màu nhấn

Chọn ở **Cài đặt → Giao diện**. Cài đặt lưu trên máy tính nên áp dụng chung cho bản trình duyệt, bản desktop và iPad. Mặc định là theme Sáng, màu vàng: trông y như trước khi có theme.

**Cách hoạt động**
- `<html>` mang `data-theme`, `data-accent` và `data-page-tone` (`apps/reader/web/src/theme.ts`).
- `:root` của `styles.css` là theme Sáng. Mỗi theme khác là một khối `:root[data-theme="…"]` chỉ đổi giá trị của các biến theo vai trò (`canvas`, `panel`, `text`, `line`, `pop`…), không đổi kiểu của từng thành phần.
- Mỗi màu nhấn là một khối `:root[data-accent="…"]` khai báo 9 giá trị gốc `--hl*`: màu dạ quang, bản đậm, nền chọn nhạt và tối, viền chọn… Từng theme ánh xạ chúng vào `rail-bg`, `sel`, `sel-line`, `rail-active-fg`.
- Theme Tối dùng `color-scheme: dark`, các theme còn lại dùng `light`, để ô chọn và thanh cuộn của trình duyệt đổi theo.
- Đoạn script trong `<head>` của `apps/reader/web/index.html` đọc bản lưu `pr-appearance` trong `localStorage` và đặt các thuộc tính trước khi mã của app chạy, nên mở app ở theme Tối không nháy trắng.
- Màu thanh trạng thái iPad (`THEME_COLOR` trong `apps/reader/shared/types.ts`, chép lại trong `<head>` của `web/index.html`) bằng `tabs-bg` của theme. Nền cửa sổ bản desktop (`WINDOW_BG` trong `apps/desktop/src/main.ts`) bằng `canvas`. Bản desktop đặt thêm `nativeTheme.themeSource` để thanh tiêu đề, menu và thanh cuộn đổi theo.
- Đồ thị vẽ bằng canvas nên đọc màu từ biến CSS lúc vẽ (`cssColor()`) và vẽ lại khi có sự kiện `pr-themechange`. Màu loại khái niệm và màu cờ thư mục giữ nguyên ở mọi theme.

**Từng theme**
- **Sáng:** giấy trắng, ngà, mực ấm, như mục Colors.
- **Tối:** thiết kế riêng, không đảo màu theme Sáng.
  - Nền đen ấm `#1b1a18`, khung bên `#23221f`, chữ trắng ngà `#edebe5`.
  - Bề mặt nổi (menu, popup) sáng hơn nền và có viền mảnh.
  - Nút chính là nút "mực sáng": nền sáng, chữ tối.
  - Cột icon dùng bản đậm của màu nhấn (`--hl-strong`) cho đỡ chói.
- **Giấy ngà:** nền giấy `#fbf6ea`, khung bên `#f3ebd9`, chữ nâu mực `#3b2f20`, đường kẻ ấm.
- **Tương phản cao:**
  - Nền trắng, chữ đen tuyền (≥ 7:1); đường kẻ và viền nút ≥ 3:1.
  - Vòng focus 3px.
  - Dòng đang chọn có thêm viền đậm, không chỉ dựa vào màu.
  - Trang PDF có viền.

**Trang PDF.** Ở mọi theme, trang mặc định là giấy trắng.
- Theme Tối có công tắc **Làm tối trang PDF**, mặc định tắt. Nó đặt `filter: invert(0.88) hue-rotate(180deg)` lên trang: giữ được sắc màu, không đen tuyền hay trắng tuyền. Hình màu trong bài cũng bị đổi màu, nên ghi chú dưới công tắc nói rõ điều này.
- Theme Giấy ngà có công tắc **Trang PDF màu giấy ngà**. Nó thêm lớp `::before` trộn `multiply`, nằm trên hình trang và dưới lớp chú thích (`.pr-layer`), nên chú thích giữ màu. Không dùng `::after`, vì PDF.js đã dùng phần tử giả này của trang.
- Cả hai chỉ đổi cách hiển thị. File PDF, bản xuất, và ảnh trang gửi cho Claude/Codex (vẽ trên canvas riêng) giữ nguyên.

**Kiểm tra:** `apps/reader/test/themes.test.ts` đọc các khối biến trong `styles.css` và tính độ tương phản cho 4 theme × 6 màu nhấn:
- chữ: ≥ 4,5:1;
- icon trên cột màu nhấn: ≥ 4,5:1;
- viền và vòng focus: ≥ 3:1.

Test cũng so màu thanh trạng thái, đoạn script ở `<head>` và nền cửa sổ bản desktop với biến của từng theme. Màu mới phải qua test này ở mọi theme.

## Ngôn ngữ giao diện

Giao diện có hai ngôn ngữ, chọn ở **Cài đặt → Giao diện**: Tiếng Việt (mặc định) và English. Ngôn ngữ trả lời của AI chỉnh riêng ở **Trợ lý AI → Ngôn ngữ trả lời**. Lõi dịch nằm ở `apps/reader/shared/i18n.ts`, dùng chung cho giao diện, máy chủ và bản desktop.

- **Khóa là câu tiếng Việt:** `t("Thêm PDF")`, có biến thì `t("Đã thu hồi {name}.", { name })`. Thiếu bản dịch thì hiện tiếng Việt. Từ điển tiếng Anh ở `apps/reader/shared/i18n-en.ts`, thuật ngữ theo bảng trong `PRODUCT.md`.
- **Hằng số** (tên model, tên màu, loại khái niệm) đánh dấu bằng `msg("…")` và hiển thị bằng `t(label)`.
  - Ở máy chủ, `shared/` và bản desktop, không gọi `t()` lúc nạp mô-đun, vì ngôn ngữ đổi được khi đang chạy.
  - Ở giao diện web thì được, vì đổi ngôn ngữ là tải lại trang.
- **Số đếm** đặt tên biến là `{n}`. Bản tiếng Anh ghi hai dạng: `["{n} paper", "{n} papers"]`.
- **Câu có định dạng** dịch nguyên câu bằng `rich()` (`apps/reader/web/src/i18n.tsx`).
  - Thẻ `<b>`, `<code>`, `<kbd>`, `<i>` có sẵn. Thẻ riêng như `<link>…</link>` hay `<name/>` cần renderer.
  - Dữ liệu của người dùng (tên bài, tên thư mục) chèn bằng thẻ riêng, không qua biến `{x}`, để chữ trong dữ liệu không bị hiểu thành thẻ.
- **Một từ hai nghĩa** thì thêm ngữ cảnh trước dấu `|`. Ví dụ `t("tiêu đề|Khái niệm")`: tiếng Việt hiện "Khái niệm", còn tiếng Anh tra cả khóa nên ra "Concepts", khác với "Concept".
- **Chữ gửi cho AI** (prompt, ngữ cảnh, lịch sử hỏi đáp) giữ tiếng Việt.
  - Dòng đó ghi chú `i18n-skip`; khối dài thì đặt giữa `i18n-skip-start` và `i18n-skip-end`.
  - Hàm hiển thị dùng chung mà kết quả gửi cho AI thì gọi trong `withLanguage("vi", …)`.
- **Ngày giờ, số** định dạng bằng `dateLocale()`, không ghi cứng `"vi-VN"`.
- **Kiểm tra:** `apps/reader/test/i18n.test.ts` quét giao diện, máy chủ, `shared/` và bản desktop. Test báo:
  - chữ tiếng Việt chưa bọc;
  - khóa thiếu hay thừa trong từ điển;
  - biến hoặc thẻ lệch giữa hai ngôn ngữ;
  - bản dịch còn chữ tiếng Việt.

## Typography

**Phông chữ:** Be Vietnam Pro, dự phòng Segoe UI. Phông được đóng gói sẵn trong app qua `@fontsource/be-vietnam-pro` (nét 400, 500, 600, 700). Phông này thiết kế cho tiếng Việt nên dấu chồng không bị cắt hay dính dòng.

**Mono:** Cascadia Mono, dự phòng Consolas, dùng cho đường dẫn thư mục và mã.

### Hierarchy
- **Page title** (600, 22px, -0.01em): trang Cài đặt, màn hình chọn nơi cất thư viện.
- **View title** (600, 21px, line-height 1.25): tên thư mục ở tab Thư viện.
- **Panel title** (600, 16.5–17px): tên bài trong khung xem trước, tên phạm vi trên màn hình Đồ thị.
- **Body** (400, 14px, line-height 1.45): chữ mặc định. Câu trả lời Markdown dùng line-height 1.6.
- **Control** (500, 13px): nút, tab. Mục cây thư mục dùng 13.5px.
- **Meta** (400, 12–12.5px): tác giả, năm, dòng trạng thái, ghi chú dưới ô nhập.
- **Sàn:** 11px. Không chữ nào dùng được nhỏ hơn.

Bộ đếm, số trang và cột số trong bảng dùng `font-variant-numeric: tabular-nums`.

## Layout

- **Khung app:** cột icon 56px sát trái, rồi tới nội dung. Ba màn hình Đọc báo, Đồ thị và Cài đặt dùng chung khung này. Màn hình bị ẩn vẫn giữ nguyên trạng thái.
- **Đọc báo:**
  - Thanh tab cao 35px. Tab Thư viện cố định đứng đầu, mỗi tab bài rộng tối đa 270px.
  - Tab Thư viện chia ba cột: cây thư mục 244px | bảng bài co giãn | khung xem trước 336px.
  - Tab bài: thanh công cụ một hàng, bên dưới là PDF và thanh bên (Trợ lý AI / Chú thích / Đồ thị). Thanh bên ẩn được.
- **Đồ thị:** cây phạm vi 244px | canvas | khung Chi tiết / Hỏi 360px.
- **Dưới 1280px:** các cột thu lại còn 220 | co giãn | 300px (Đồ thị: 320px).
- **Cài đặt:** một cột ở giữa, chia thành các thẻ theo nhóm.
- **Khoảng cách:** nhịp 4 / 6 / 10 / 14 / 24px. Lề ngang của vùng nội dung chính là 24px.
- **Kích thước đã kiểm:** 1366×768 và 1920×1080. App chạy trên máy tính, không có bản cho điện thoại.

## Elevation & Depth

Phẳng. Các lớp tách nhau bằng nền (`canvas` đặt trên `panel`) và đường kẻ 1px.

**Shadow Vocabulary**
- **shadow-pop** (`0 12px 32px rgba(29, 29, 27, 0.14), 0 2px 6px rgba(29, 29, 27, 0.06)`): menu, popup khi bôi chữ, danh sách thả xuống.
- **toast** (`0 10px 30px rgba(0, 0, 0, 0.25)`): toast nền mực.
- **knob** (`0 1px 2px rgba(0, 0, 0, 0.25)`): núm của công tắc.

**The Flat Paper Rule.** Thẻ, bảng và khung bên không đổ bóng. Muốn tách lớp thì đổi nền hoặc kẻ đường 1px.

## Shapes

- **Bo góc nhỏ và đều:**
  - 7px: nút nhỏ, mục cây thư mục;
  - 8px: nút, ô nhập; tab chỉ bo hai góc trên;
  - 9–10px: menu, khung xác nhận, banner, ô hỏi;
  - 999px: chip.
- **Cờ thư mục:** thanh dọc 7×16px, bo lệch (2px bên trái, 4px bên phải) như mép giấy đánh dấu trang. Tab của bài thuộc một thư mục có vạch màu thư mục 22×4px ở mép trên.
- **Viền focus:** 2px màu mực, cách 2px (`:focus-visible`).

## Components

- **Cột icon:** nền vàng, nút 40px bo 10px. Nút đang chọn có nền mực, icon vàng. Nút Cài đặt nằm ở chân cột. Mọi nút có `aria-label` và chú thích khi rê chuột.
- **Nút:**
  - Loại thường: cao 34px (nút nhỏ 28px), nền trắng, viền `btn-line`.
  - Nút chính: nền mực, chữ trắng.
  - Nút nguy hiểm: chữ đỏ, nền đỏ nhạt khi rê. Nút nguy hiểm đặc: nền đỏ, chữ trắng.
  - Trạng thái: rê, nhấn, tắt (mờ, con trỏ cấm) và đang chạy (vòng xoay `spinner`).
- **Tab:**
  - Chữ `text-2`. Tab đang mở có nền trắng, viền `line`, chữ mực.
  - Tab đang chờ Claude trả lời hiện vòng xoay.
  - Bấm chuột giữa để đóng tab. Ctrl+Tab hoặc Ctrl+PageDown để chuyển tab.
- **Cây thư mục:**
  - Mỗi mục cao 32px, mỗi cấp thụt 16px, có cờ màu và bộ đếm.
  - Mục đang chọn có nền trắng, viền 1px `line`, chữ nét 600.
  - Có menu chuột phải và nút ⋯. Đổi tên ngay tại chỗ.
  - Tên sai quy tắc Windows bị báo ngay dưới ô nhập, trước khi gửi gì lên máy chủ.
- **Bảng bài:**
  - Mỗi dòng hai tầng: tên bài, rồi tác giả · năm. Các cột: Thư mục, Đồ thị, Mở gần đây.
  - Dòng đang chọn có nền vàng chọn.
  - Bài có tên lấy từ tên file hiện chữ phụ, kèm dòng giải thích.
- **Khung xem trước:** tên bài, câu tóm tắt một dòng, đồ thị nhỏ và số liệu. Hai nút: Đọc (nút chính) và Xem trong Đồ thị.
- **Xác nhận tại chỗ** (`.confirm`): khung nền ngà hiện ngay chỗ thao tác, có nút Hủy và nút nguy hiểm. Dùng thay cho `confirm()`.
- **Banner** (`.banner`): nền vàng cam, báo bài không còn file, kèm nút “Dọn dữ liệu”.
- **Chip trích dẫn:** nền vàng chọn, viền trong `sel-line`, chữ 11.5px nét 600. Bấm vào thì nhảy tới trang và vùng được trích nháy sáng. Khi bật giảm chuyển động, vùng đó tô sáng đứng yên.
- **Ô hỏi:**
  - Ô nhập bo 10px, khi focus có viền mực. Nút gửi 44px.
  - Bên dưới là ô chọn model cao 26px kèm ghi chú.
  - Ở khung Hỏi của màn hình Đồ thị, dòng “Sẽ gửi kèm ghi chú của…” nằm trên ô nhập và chỉ hiện khi có nội dung, để ô nhập không nhảy khi gõ.
- **Đồ thị:**
  - Vẽ trên canvas. Điểm bài màu mực, to hơn điểm khái niệm. Điểm khái niệm tô màu theo loại. Mọi điểm có viền mực.
  - Nhãn đặt dưới điểm, vướng thì thử phía trên. Nhãn khái niệm đè nhau thì bỏ bớt, còn tên bài luôn hiện.
  - Chọn một điểm thì phần còn lại mờ đi (độ mờ 0.3). Chú giải nằm ở chân.
- **Toast:** nền mực, chữ trắng, icon và nút hành động màu vàng. Toast báo lỗi có nền đỏ sẫm.

## Do's and Don'ts

### Do:
- **Do** lấy màu từ biến theo vai trò trong `apps/reader/web/src/styles.css`. Cần màu mới thì thêm biến vào `:root` và vào khối của từng theme, rồi thêm cặp màu cần kiểm tra vào `test/themes.test.ts`. Màu đồ thị lấy từ `graph/colors.ts`.
- **Do** lấy icon từ `apps/reader/web/src/icons.ts` (hình Lucide, nét 1.75), và thêm icon mới vào chính file đó. Nút chỉ có icon phải có `aria-label`.
- **Do** xác nhận việc xóa ngay tại chỗ bằng `.confirm`. Xóa bài thì đưa file vào Thùng rác.
- **Do** giữ chuyển động trong 150–200ms (`--fast`, `--mid`, `--ease`), chỉ cho màu, độ mờ và dịch nhẹ tối đa 8px.
- **Do** viết chữ giao diện bằng tiếng Việt trong `t("…")` (hằng số: `msg("…")`), giữ thuật ngữ tiếng Anh, và thêm bản tiếng Anh vào `apps/reader/shared/i18n-en.ts` theo bảng thuật ngữ trong `PRODUCT.md` (xem mục [Ngôn ngữ giao diện](#ngôn-ngữ-giao-diện)).

### Don't:
- **Don't** ghi màu cứng ngoài các khối biến của theme, hay làm theme tối bằng cách đảo màu theme Sáng.
- **Don't** nối các mảnh câu đã dịch thành một câu. Viết cả câu trong một khóa; số đếm lồng nhau thì dùng câu mẫu như `"{papers} trong {folders}."`.
- **Don't** dùng emoji làm icon, hay hộp `confirm()` / `alert()` của trình duyệt.
- **Don't** đặt chữ vàng trên nền sáng hoặc làm nút chính màu vàng.
- **Don't** đổ bóng cho thẻ, bảng hay khung bên.
- **Don't** dùng chữ nhỏ hơn 11px.

## Where it lives

- `apps/reader/web/src/styles.css`: toàn bộ token, các khối theme và màu nhấn, thành phần.
- `apps/reader/web/src/theme.ts`, `apps/reader/web/src/settings/AppearanceSection.tsx`: áp dụng theme, màu nhấn, trang PDF; mục Giao diện trong Cài đặt.
- `apps/reader/shared/i18n.ts`, `apps/reader/shared/i18n-en.ts`, `apps/reader/web/src/i18n.tsx`: ngôn ngữ giao diện, từ điển tiếng Anh, `rich()`.
- `apps/reader/test/themes.test.ts`, `apps/reader/test/i18n.test.ts`: kiểm tra độ tương phản và độ phủ bản dịch.
- `apps/reader/web/src/icons.ts`, `apps/reader/web/src/Icon.tsx`: icon Lucide.
- `apps/reader/web/src/graph/colors.ts`: màu đồ thị.
- `apps/reader/web/src/library/libraryStore.ts`: màu cờ thư mục.
- `.impeccable/mocks/decision/`: bốn bản phác thảo hướng thiết kế. Hướng A (`a-but-da-quang`) được chọn.

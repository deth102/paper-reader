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

Đã loại hẳn: theme tối (trang PDF luôn nền trắng, app chỉ có một theme sáng), gradient, kính mờ, emoji làm icon, hộp `confirm()` hay `alert()` của trình duyệt.

**Key Characteristics:**
- Giấy và mực, một màu nhấn duy nhất là vàng dạ quang.
- Phẳng: bóng đổ chỉ dành cho lớp nổi tạm thời (menu, popup, toast).
- Dày đặc vừa phải: chữ thao tác 13px, không chữ nào nhỏ hơn 11px.
- Icon Lucide nét 1.75, cùng cỡ trong một hàng.

## Colors

Nền trắng và ngà ấm, chữ mực ấm, một màu vàng. Màu trạng thái (đỏ, vàng cam, xanh lá) chỉ dùng cho thông báo.

### Primary
- **Vàng dạ quang** (`rail-bg`): nền cột icon, chữ và icon nhấn trên nền mực (nút đang chọn ở cột icon, toast), điểm đang chọn trên đồ thị.
- **Vàng chọn** (`sel`, viền `sel-line`): dòng đang chọn trong bảng bài, chip trích dẫn `tr. N`, chip tên bài trong câu trả lời.

### Neutral
- **Giấy trắng** (`canvas`): vùng nội dung, tab đang mở, menu, ô nhập.
- **Giấy ngà** (`panel`): cột cây thư mục, thanh tab, khung xác nhận, ô hiện đường dẫn.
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
**The One Highlighter Rule.** Vàng dạ quang là màu nhấn duy nhất. Ngoài cột icon mà một màn hình có hơn ba chỗ vàng thì đang có chỗ lạm dụng.

**The Ink Button Rule.** Nút chính là nút mực: nền `text`, chữ trắng. Không làm nút vàng, vì vàng đã dành cho việc đánh dấu.

**The No Yellow Text Rule.** Không đặt chữ vàng trên nền sáng, vì tỉ lệ tương phản dưới 2:1. Chữ vàng chỉ đặt trên nền mực.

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
- **Do** lấy màu từ biến CSS trong `:root` của `apps/reader/web/src/styles.css`. Màu đồ thị lấy từ `graph/colors.ts`.
- **Do** lấy icon từ `apps/reader/web/src/icons.ts` (hình Lucide, nét 1.75), và thêm icon mới vào chính file đó. Nút chỉ có icon phải có `aria-label`.
- **Do** xác nhận việc xóa ngay tại chỗ bằng `.confirm`. Xóa bài thì đưa file vào Thùng rác.
- **Do** giữ chuyển động trong 150–200ms (`--fast`, `--mid`, `--ease`), chỉ cho màu, độ mờ và dịch nhẹ tối đa 8px.
- **Do** viết chữ giao diện bằng tiếng Việt, giữ thuật ngữ tiếng Anh, theo bảng thuật ngữ trong `PRODUCT.md`.

### Don't:
- **Don't** thêm theme tối hay nền tối cho cả một vùng lớn.
- **Don't** dùng emoji làm icon, hay hộp `confirm()` / `alert()` của trình duyệt.
- **Don't** đặt chữ vàng trên nền sáng hoặc làm nút chính màu vàng.
- **Don't** đổ bóng cho thẻ, bảng hay khung bên.
- **Don't** dùng chữ nhỏ hơn 11px.

## Where it lives

- `apps/reader/web/src/styles.css`: toàn bộ token và thành phần.
- `apps/reader/web/src/icons.ts`, `apps/reader/web/src/Icon.tsx`: icon Lucide.
- `apps/reader/web/src/graph/colors.ts`: màu đồ thị.
- `apps/reader/web/src/library/libraryStore.ts`: màu cờ thư mục.
- `.impeccable/mocks/decision/`: bốn bản phác thảo hướng thiết kế. Hướng A (`a-but-da-quang`) được chọn.

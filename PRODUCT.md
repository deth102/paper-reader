# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Nhà nghiên cứu người Việt (nghiên cứu sinh, giảng viên, kỹ sư R&D), dùng cá nhân hoặc nhóm nhỏ.

- **Cách đọc:** đọc bài báo khoa học tiếng Anh nhiều giờ liền trên máy Windows, thường mở vài bài cùng lúc để so sánh.
- **Cách hỏi:** hỏi trợ lý bằng tiếng Việt, giữ nguyên thuật ngữ tiếng Anh.
- **Việc chính:**
  1. Hiểu nhanh một bài: giải quyết vấn đề gì, làm gì, đạt được gì.
  2. Hỏi sâu từng đoạn, từng hình, từng công thức.
  3. Ghi chú ngay trên PDF.
  4. Nối các bài cùng chủ đề (ví dụ Digital Twin) thành một bức tranh chung.

## Product Purpose

Paper Reader là phần mềm đọc báo khoa học chạy trên máy. Nó:

- mở PDF để đọc;
- bôi màu và ghi chú, lưu thẳng vào file PDF;
- hỏi đáp với Claude (hoặc Codex của gói ChatGPT), câu trả lời kèm trích dẫn số trang;
- sắp xếp bài theo các thư mục thật trên ổ đĩa;
- tự dựng đồ thị khái niệm cho từng bài và cho từng thư mục.

Thành công nghĩa là:

- Lưu PDF tải về vào thư mục là đọc và hỏi được ngay.
- Vài tuần sau quay lại vẫn thấy ngay bài nào nói gì, các bài nối với nhau thế nào.

## Positioning

- **Chạy bằng gói của người dùng:** AI dùng gói Claude Pro hoặc Max qua Claude Code cài trên máy, hoặc gói ChatGPT qua Codex (không bắt buộc), không trả tiền theo lượt gọi API.
- **Mỗi bài một phiên riêng:** AI chỉ biết bài đang hỏi, ngữ cảnh không lẫn giữa các bài.
- **Chú thích nằm trong file:** chú thích ghi vào chính file PDF, nên mở bằng trình đọc PDF khác vẫn thấy.
- **Thư viện là thư mục trên đĩa:** dữ liệu không bị khóa trong một cơ sở dữ liệu riêng.

## Operating Context

- **Có bài:** người dùng tải PDF từ trang tạp chí hoặc arXiv bằng trình duyệt, rồi lưu thẳng vào thư mục thư viện (mặc định `Documents\Paper Reader Library`).
- **Nơi đọc:** bàn làm việc, dưới đèn văn phòng hoặc đèn phòng.
  - Màn hình từ laptop 1366×768 tới màn hình rời 1920×1080.
  - Trang PDF mặc định nền trắng. Ở theme Tối có thể làm tối trang, ở theme Giấy ngà có thể nhuộm trang màu giấy. Cả hai chỉ đổi cách hiển thị, file PDF giữ nguyên.
  - iPad (Safari hoặc app ở màn hình chính): nằm ngang khoảng 1180×820, dựng đứng khoảng 820×1180, dùng ngón tay và Apple Pencil.
- **Cách chạy:**
  - Chính: bản desktop Electron cho Windows.
  - Phụ: chạy trong trình duyệt qua `Paper Reader.cmd`.
  - Từ xa: iPad mở giao diện qua Tailscale, máy tính vẫn chạy phần mềm và AI.
- **Phần mềm khác:** đôi khi người dùng mở cùng file bằng Foxit, Acrobat hoặc Edge.

## Capabilities and Constraints

- **Đọc PDF:**
  - Xem bằng PDF.js.
  - Bôi màu, ghi chú dán, ô chữ, vẽ tay.
  - Chú thích ghi vào file PDF, có sao lưu bản gốc trước lần ghi đầu.
- **Trợ lý AI:**
  - Tóm tắt (ngắn hoặc chi tiết), hỏi đáp, giải thích đoạn bôi đen.
  - Chip trích dẫn số trang.
  - Chọn Haiku, Sonnet, Opus hoặc model của Codex ngay ở khung hỏi. Đổi giữa Claude và Codex thì bên mới đọc lại bài kèm lịch sử hỏi đáp.
- **Thư viện:**
  - Thư mục lồng nhau trên ổ đĩa, tự nhận PDF mới.
  - Đọc theo tab, mỗi tab một phiên AI.
- **Đồ thị khái niệm:**
  - Mỗi bài có một đồ thị nhỏ, tự dựng sau câu hỏi đầu tiên (mặc định bằng Haiku).
  - Mỗi thư mục có một đồ thị lớn, xem ngay trong app.
  - Có thể hỏi các bài trong một thư mục, dựa trên ghi chú và đồ thị.
- **Giao diện** (Cài đặt → Giao diện):
  - Ngôn ngữ giao diện: Tiếng Việt (mặc định) hoặc English. Ngôn ngữ trả lời của AI chỉnh riêng ở Trợ lý AI → Ngôn ngữ trả lời.
  - Theme: Sáng (mặc định), Tối, Giấy ngà, Tương phản cao.
  - Màu nhấn, tức màu bút dạ quang của giao diện: vàng (mặc định), hồng, xanh lá, xanh dương, cam, tím. Sáu màu bôi chú thích không đổi theo.
  - Áp dụng chung cho bản desktop, bản trình duyệt và iPad.
- **Ràng buộc:**
  - Máy chủ chính chỉ nghe ở 127.0.0.1.
  - Cổng cho iPad mặc định tắt. Khi bật, cổng chỉ nghe ở địa chỉ Tailscale (hoặc cả mạng LAN nếu người dùng chọn), và máy phải ghép nối bằng mã.
  - Trên iPad, các việc chỉ hợp lý ngay trên máy tính bị ẩn: chọn thư mục thư viện, đổi đường dẫn chương trình, mở File Explorer.
  - Không gửi dữ liệu đi đâu ngoài Claude Code và Codex.
  - Không cần Zotero hay Obsidian.
- **Giới hạn:**
  - PDF lớn hơn khoảng 17 MB phải gửi ở chế độ chữ kèm ảnh trang.
  - Hạn mức tùy theo gói Claude (hoặc gói ChatGPT khi dùng Codex) của người dùng.
  - Codex không đọc thẳng file PDF: luôn gửi chữ kèm ảnh trang, và câu trả lời đến một lần, không hiện dần.
- **Thuật ngữ trong giao diện:** giao diện tiếng Anh dùng đúng các từ trong bảng (từ điển ở `apps/reader/shared/i18n-en.ts`).

  | Tiếng Việt | English |
  |---|---|
  | bài | paper |
  | thư mục | folder |
  | đồ thị | graph |
  | đồ thị nhỏ (của một bài) | paper graph |
  | đồ thị thư mục | folder graph |
  | khái niệm | concept |
  | chủ đề | topic |
  | chú thích | annotation |
  | bôi màu | highlight |
  | ghi chú | note |
  | ô chữ | text box |
  | vẽ tay | drawing |
  | Trợ lý AI | AI assistant |
  | hạn mức | usage limit |
  | gói (Claude Pro, ChatGPT…) | plan |
  | ghép nối (iPad) | pairing |
  | tr. N (chip trích dẫn) | p. N |
  | Thùng rác | Recycle Bin |

## Brand Commitments

- **Tên:** "Paper Reader".
- **Ngôn ngữ:**
  - Giao diện mặc định tiếng Việt, có bản tiếng Anh.
  - Câu trả lời của AI mặc định tiếng Việt, giữ nguyên thuật ngữ tiếng Anh, và chỉnh riêng ở Trợ lý AI → Ngôn ngữ trả lời.
  - Prompt gửi cho AI luôn viết bằng tiếng Việt, ở ngôn ngữ giao diện nào cũng vậy.
- **Biểu tượng app hiện tại** (`apps/desktop/build/icon.png`): trang giấy trắng trên nền xanh dương, kèm đồ thị ba điểm. Biểu tượng này do Claude tạo, không phải cam kết thương hiệu, có thể đổi theo hướng thiết kế mới.

## Evidence on Hand

- Không có khách hàng, đánh giá hay số liệu sử dụng nào. Không được bịa.
- Bài báo trong các bài kiểm thử là PDF tự tạo (`apps/reader/e2e/fixtures`).

## Product Principles

1. **Thư mục trên đĩa là nguồn gốc của thư viện.** App phản ánh đúng những gì có trên đĩa.
2. **Không bao giờ làm mất hay âm thầm sửa file của người dùng.**
   - Thêm bài thì chép file, không chuyển file gốc.
   - Sao lưu trước khi ghi vào file.
   - Xóa thì đưa vào Thùng rác.
3. **Tiêu hạn mức có chủ đích.** Việc chạy ngầm dùng model rẻ; việc tốn kém chỉ chạy khi người dùng bấm.
4. **Mỗi bài một cuộc trò chuyện.** Không trộn ngữ cảnh giữa các bài.
5. **Quen thuộc hơn lạ mắt.** Dùng kiểu thao tác quen thuộc của công cụ đọc báo: cây thư mục, bảng, tab.

## Accessibility & Inclusion

- Chưa có yêu cầu riêng.
- Mọi theme và màu nhấn đạt WCAG AA về độ tương phản. `apps/reader/test/themes.test.ts` kiểm tra tự động cả 4 theme × 6 màu nhấn.
- Theme Tương phản cao: chữ đen tuyền, viền và đường kẻ đạt tối thiểu 3:1, vòng focus 3px, dòng đang chọn có viền đậm chứ không chỉ đổi màu, trang PDF có viền.
- Dùng được bằng bàn phím.
- Trên máy cảm ứng: vùng chạm cao tối thiểu 44px, không có chức năng chỉ dùng được khi rê chuột, ô nhập chữ cỡ 16px để Safari không tự phóng to.
- Chữ tiếng Việt hiển thị đầy đủ dấu.

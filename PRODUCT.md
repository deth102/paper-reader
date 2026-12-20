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
- hỏi đáp với Claude, câu trả lời kèm trích dẫn số trang;
- sắp xếp bài theo các thư mục thật trên ổ đĩa;
- tự dựng đồ thị khái niệm cho từng bài và cho từng thư mục.

Thành công nghĩa là:

- Lưu PDF tải về vào thư mục là đọc và hỏi được ngay.
- Vài tuần sau quay lại vẫn thấy ngay bài nào nói gì, các bài nối với nhau thế nào.

## Positioning

- **Chạy bằng gói Claude của người dùng:** AI dùng gói Claude Pro hoặc Max qua Claude Code cài trên máy, không trả tiền theo lượt gọi API.
- **Mỗi bài một phiên riêng:** Claude chỉ biết bài đang hỏi, ngữ cảnh không lẫn giữa các bài.
- **Chú thích nằm trong file:** chú thích ghi vào chính file PDF, nên mở bằng trình đọc PDF khác vẫn thấy.
- **Thư viện là thư mục trên đĩa:** dữ liệu không bị khóa trong một cơ sở dữ liệu riêng.

## Operating Context

- **Có bài:** người dùng tải PDF từ trang tạp chí hoặc arXiv bằng trình duyệt, rồi lưu thẳng vào thư mục thư viện (mặc định `Documents\Paper Reader Library`).
- **Nơi đọc:** bàn làm việc, dưới đèn văn phòng hoặc đèn phòng.
  - Màn hình từ laptop 1366×768 tới màn hình rời 1920×1080.
  - Trang PDF luôn nền trắng.
- **Cách chạy:**
  - Chính: bản desktop Electron cho Windows.
  - Phụ: chạy trong trình duyệt qua `Paper Reader.cmd`.
- **Phần mềm khác:** đôi khi người dùng mở cùng file bằng Foxit, Acrobat hoặc Edge.

## Capabilities and Constraints

- **Đọc PDF:**
  - Xem bằng PDF.js.
  - Bôi màu, ghi chú dán, ô chữ, vẽ tay.
  - Chú thích ghi vào file PDF, có sao lưu bản gốc trước lần ghi đầu.
- **Trợ lý AI:**
  - Tóm tắt (ngắn hoặc chi tiết), hỏi đáp, giải thích đoạn bôi đen.
  - Chip trích dẫn số trang.
  - Chọn Haiku, Sonnet hoặc Opus ngay ở khung hỏi.
- **Thư viện:**
  - Thư mục lồng nhau trên ổ đĩa, tự nhận PDF mới.
  - Đọc theo tab, mỗi tab một phiên Claude.
- **Đồ thị khái niệm:**
  - Mỗi bài có một đồ thị nhỏ, tự dựng sau câu hỏi đầu tiên (mặc định bằng Haiku).
  - Mỗi thư mục có một đồ thị lớn, xem ngay trong app.
  - Có thể hỏi các bài trong một thư mục, dựa trên ghi chú và đồ thị.
- **Ràng buộc:**
  - Máy chủ chỉ nghe ở 127.0.0.1.
  - Không gửi dữ liệu đi đâu ngoài Claude Code.
  - Không cần Zotero hay Obsidian.
- **Giới hạn:**
  - PDF lớn hơn khoảng 17 MB phải gửi ở chế độ chữ kèm ảnh trang.
  - Hạn mức tùy theo gói Claude của người dùng.
- **Thuật ngữ trong giao diện:**

  | Tiếng Việt | Nghĩa |
  |---|---|
  | bài | paper |
  | thư mục | folder |
  | đồ thị | graph |
  | khái niệm | concept |
  | chủ đề | topic |
  | chú thích | annotation |
  | Trợ lý AI | trợ lý trả lời câu hỏi về bài |

## Brand Commitments

- **Tên:** "Paper Reader".
- **Ngôn ngữ:** giao diện và câu trả lời bằng tiếng Việt, giữ nguyên thuật ngữ tiếng Anh.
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
- Mặc định theo WCAG AA về độ tương phản.
- Dùng được bằng bàn phím.
- Chữ tiếng Việt hiển thị đầy đủ dấu.

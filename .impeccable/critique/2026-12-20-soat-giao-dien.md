# Soát giao diện Paper Reader: 20/12/2026

⚠️ DEGRADED: single-context. Lần soát này chạy trong một mạch, không tách thành hai agent riêng như impeccable khuyến nghị, và không chạy `impeccable detect`, vì công cụ đó tự tải file `.exe` về máy. Chấm theo bảng `critique` và `audit` trong repo impeccable, đối chiếu với ảnh chụp app thật.

- **Ảnh chụp:** Edge, thư viện mẫu hư cấu, Claude Code giả, ở 1366×768 và 1920×1080.
- **Màn hình đã soát:** chọn nơi cất thư viện, thư viện trống, thư viện có bài, menu thư mục, tab đọc, tab Đồ thị của bài, màn hình Đồ thị (tất cả bài, thư mục, một bài, tìm kiếm, khung Hỏi), Cài đặt.

## Điểm theo 10 nguyên tắc Nielsen (critique)

| # | Nguyên tắc | Điểm | Ghi chú |
|---|---|---|---|
| 1 | Cho thấy trạng thái | 3 | “Đã lưu”, vòng xoay trên tab đang trả lời, tiến độ dựng đồ thị, hạn mức gói, thư viện tự cập nhật |
| 2 | Khớp thế giới thật | 3 | Thư mục trong app chính là thư mục trên đĩa, chữ tiếng Việt; vài tên model và chữ “Claude Code” còn hơi kỹ thuật |
| 3 | Quyền kiểm soát | 3 | Ctrl+Z cho chú thích, nút dừng câu trả lời, xóa vào Thùng rác, đóng tab; chuyển hay đổi tên thì không có nút hoàn tác (làm ngược lại được) |
| 4 | Nhất quán | 3 | Chung một cây thư mục và một kiểu ô hỏi; còn F9 |
| 5 | Phòng lỗi | 4 | Kiểm tra tên thư mục ngay trên máy, chỉ xóa được thư mục trống, xác nhận tại chỗ, sao lưu PDF trước lần ghi đầu, xóa thì vào Thùng rác |
| 6 | Nhận ra thay vì nhớ | 3 | Cột icon chỉ có icon (đúng yêu cầu) nhưng có chú thích khi rê chuột; màn hình trống chỉ cách dùng |
| 7 | Linh hoạt, nhanh | 3 | Ctrl+Tab, F2, Enter, bấm chuột giữa, kéo thả, đổi model từng câu; chưa chọn được nhiều bài một lúc |
| 8 | Gọn, đẹp | 3 | Sạch, một màu nhấn; khung xem trước lúc chưa chọn bài hơi nhiều thứ |
| 9 | Giúp sửa lỗi | 3 | Thông báo tiếng Việt kèm việc cần làm (“Thử lại”, “Dọn dữ liệu”, hết hạn mức) |
| 10 | Trợ giúp | 3 | Hướng dẫn ngay tại chỗ; chưa có trang trợ giúp riêng |
| | **Tổng** | **31/40** | **Tốt** |

## Điểm kỹ thuật (audit)

| # | Mặt | Điểm | Ghi chú |
|---|---|---|---|
| 1 | Trợ năng | 3 | Màu chữ đạt ≥ 4,5:1, có viền focus, nút chỉ có icon đều có `aria-label`; đồ thị chưa dùng được bằng bàn phím (F5) |
| 2 | Hiệu năng | 3 | Đồ thị vẽ trên canvas, ẩn bớt nhãn khi đông; file JS lớn (~1,5 MB) nhưng app chạy trên máy nên tải nhanh |
| 3 | Theme | 3 | Token đầy đủ trong `:root`; còn khoảng 60 mã màu viết thẳng (F8). Chỉ có theme sáng, theo chủ ý |
| 4 | Kích thước màn hình | 3 | Ổn ở 1366×768 và 1920×1080, tự thu cột dưới 1280px; app chạy trên máy tính, không có bản điện thoại |
| 5 | Mạch lạc | 3 | Bảng màu, phông và icon thống nhất, có nét riêng (vàng dạ quang); chấm bằng mắt vì không chạy bộ dò |
| | **Tổng** | **15/20** | **Tốt** |

## Có thuộc về sản phẩm này không?

Có. Màu vàng dạ quang gắn với chính việc của người dùng là bôi màu bài báo: nó xuất hiện ở dòng đang chọn, chip trích dẫn số trang và điểm đang chọn trên đồ thị. Bố cục theo lối quen thuộc của công cụ đọc báo, đúng nguyên tắc “quen thuộc hơn lạ mắt” trong `PRODUCT.md`.

## Đang làm tốt

- Chỉ có một màu nhấn, nên chỗ vàng nào cũng có nghĩa.
- Xác nhận ngay tại chỗ, không dùng hộp thoại của trình duyệt; xóa luôn vào Thùng rác.
- Bật “giảm chuyển động” không làm mất phản hồi: vòng xoay vẫn quay (chậm hơn), vùng được trích dẫn chuyển sang tô sáng đứng yên.

## Tất cả phát hiện

| ID | Mức | Ở đâu | Vấn đề | Xử lý |
|---|---|---|---|---|
| F1 | P2 | Đồ thị › Hỏi | Khoảng hở lạ giữa ô nhập và ô chọn model (chỗ dành sẵn cho dòng xem trước) | **Đã sửa:** dòng xem trước nằm trên ô nhập, chỉ hiện khi có nội dung |
| F2 | P2 | Thanh tab | Tên tab vẫn là tên file sau khi Claude đọc ra tên bài | **Đã sửa:** cập nhật ngay, không chờ hết loạt sự kiện từ máy chủ |
| F3 | P2 | Cây thư mục | Tên thư mục sai quy tắc Windows (CON, ký tự cấm…) chỉ bị báo sau khi gửi lên máy chủ | **Đã sửa:** kiểm tra ngay trên máy, dùng chung quy tắc với máy chủ |
| F4 | P2 | Cây thư mục | Tạo thư mục con rồi bấm chỗ khác thì thư mục cha thu lại, khó thấy thư mục vừa tạo | **Đã sửa:** thư mục cha giữ trạng thái mở |
| F5 | P2 | Màn hình Đồ thị | Không chọn được điểm trên đồ thị bằng bàn phím | Còn mở. Tạm thay bằng danh sách bài bên trái, ô tìm và khung Chi tiết |
| F6 | P3 | Đồ thị | Tên bài có thể bị một điểm khác che vài chữ đầu | Giữ nguyên, có chủ ý: tên bài luôn hiện và điểm luôn thấy được |
| F7 | P3 | Chú giải đồ thị | Ở 1366px chú giải xuống hai dòng, mục cuối nằm lẻ | Còn mở |
| F8 | P3 | `styles.css` | Khoảng 60 mã màu viết thẳng: chữ trắng hoặc vàng trên nền tối, núm công tắc, màu rê chuột | Còn mở |
| F9 | P3 | Khung chat của bài và khung Hỏi | “Cuộc trò chuyện mới” là nút có chữ ở khung chat của bài, nhưng chỉ là icon ở khung Hỏi | Còn mở |

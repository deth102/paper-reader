# Paper Reader

Phần mềm đọc báo khoa học chạy trên máy. Bạn xếp bài báo vào các thư mục, đọc PDF theo tab, bôi màu, ghi chú, hỏi trợ lý Claude về từng bài, và xem đồ thị khái niệm của bài và của cả thư mục ngay trong app.

Trợ lý AI chạy qua **Claude Code** đã đăng nhập trên máy, nên mỗi câu hỏi **trừ vào hạn mức của gói Claude (Pro/Max)** giống như khi chat với Claude. Phần mềm không dùng API key và không tính tiền theo API. Phần mềm không cần Zotero hay Obsidian.

Có hai cách dùng, chung một dữ liệu:

- **Bản desktop:** cài một lần, mở bằng biểu tượng như phần mềm bình thường, có cửa sổ riêng.
- **Bản chạy bằng trình duyệt:** bấm `Paper Reader.cmd`, giao diện mở trong Edge hoặc Chrome.

## Tính năng

**Thư viện là một thư mục trên máy**

- Thư viện mặc định nằm ở `Documents\Paper Reader Library`, đổi được.
- **Thư mục con trong đó chính là thư mục trong app**, lồng nhau được:
  - Tạo, đổi tên thư mục trong app thì thư mục trên đĩa đổi theo.
  - Tạo thư mục trong File Explorer thì app cũng thấy.
- **Lưu PDF tải về thẳng vào một thư mục là bài tự hiện ra trong app.** Không cần bấm thêm gì.
- **Thêm PDF** (chọn được nhiều file) hoặc kéo thả file vào cửa sổ: app chép file vào thư mục đang chọn, file gốc giữ nguyên.
- **Chuyển bài** sang thư mục khác bằng cách kéo thả hoặc chuột phải: file trên đĩa được chuyển theo.
- **Xóa bài** thì file vào Thùng rác. **Xóa thư mục** chỉ được khi thư mục trống.
- Đổi tên hay chuyển file ngay trong File Explorer: app vẫn nhận ra đúng bài, giữ nguyên hỏi đáp và chú thích.
- Tên bài lấy từ tên file, rồi tự sửa theo tên in trong PDF và tên Claude đọc được. Tên bạn tự đặt luôn được giữ.

**Đọc theo tab**

- Tab **Thư viện** cố định đứng đầu. Mỗi bài mở trong một tab riêng.
- **Mỗi tab là một phiên hỏi riêng:** Claude chỉ biết bài của tab đó, không lẫn với bài khác.
- Chuyển tab không mất trang đang đọc hay câu đang gõ. Tab đang được trả lời có vòng xoay.

**Đọc và chú thích PDF**

- Bôi màu với 6 màu. Có thể gắn ghi chú vào đoạn đã bôi màu.
- Ghi chú dán lên trang (sticky note), ô chữ viết thẳng lên trang (gõ tiếng Việt có dấu được), vẽ tay, tẩy, hoàn tác.
- Danh sách chú thích nhóm theo trang, lọc được theo màu và loại, tìm kiếm được. Bấm một mục để nhảy tới chỗ đó.
- **Chú thích được lưu vào chính file PDF** theo chuẩn PDF (mặc định bật). Mở file đó bằng Foxit, Acrobat, Edge hay Zotero đều thấy ghi chú và đoạn bôi màu. Trước lần ghi đầu tiên, file gốc được sao lưu. Xem mục [Lưu chú thích vào file PDF](#lưu-chú-thích-vào-file-pdf).
- Xuất **bản sao PDF kèm chú thích** để gửi người khác, hoặc **Markdown** gồm tóm tắt, chú thích và (tùy chọn) toàn bộ hỏi đáp.

**Trợ lý AI**

- **Tóm tắt bài báo** gồm 8 mục: TL;DR, vấn đề nghiên cứu, hạn chế của các cách làm trước, phương pháp, thí nghiệm và kết quả, đóng góp, hạn chế, thuật ngữ.
  - Mặc định là bản **ngắn gọn**, khoảng 350–550 từ, đọc trong 2–3 phút.
  - Muốn kỹ hơn thì vào **Cài đặt → Bản tóm tắt** chọn **Chi tiết** (khoảng 900–1400 từ, tốn hạn mức hơn).
- **Hỏi đáp tiếp**, ví dụ "Section 4 nói gì?" hay "vì sao họ chọn loss này?". Claude nhớ các câu trước trong cùng cuộc trò chuyện.
- **Bôi đen để hỏi**: chọn một đoạn hoặc công thức rồi bấm *Giải thích*, *Dịch & giải thích*, *Công thức* hoặc *Hỏi…*.
- **Chip số trang** `tr. N` trong câu trả lời: bấm vào là nhảy tới trang đó, đoạn được trích dẫn nháy sáng.
- **Lưu vào ghi chú**: biến câu trả lời thành chú thích trên trang PDF.
- **Hỏi AI về các chú thích**: lọc các đoạn đã bôi màu (ví dụ chỉ màu đỏ) rồi nhờ Claude giải thích hoặc tổng hợp.
- **Chọn model ngay dưới ô hỏi**: Haiku cho câu dễ (tra thuật ngữ, dịch), Sonnet cho phần lớn câu hỏi và bản tóm tắt, Opus cho câu khó. Lựa chọn được nhớ cho lần sau. Xem mục [Hạn mức gói Claude](#hạn-mức-gói-claude).
- Trả lời bằng tiếng Việt, giữ nguyên thuật ngữ tiếng Anh. Công thức hiển thị bằng KaTeX.

**Đồ thị khái niệm, xem ngay trong app**

- **Mỗi bài có một đồ thị nhỏ**: các khái niệm (vấn đề, phương pháp, mô hình, dataset, độ đo, kết quả…) nối với nhau bằng quan hệ (đề xuất, sử dụng, cải tiến, đánh giá trên…), kèm số trang.
  - Đồ thị nhỏ **tự dựng ngay sau câu trả lời đầu tiên** về bài, mặc định bằng **Haiku 5.5** nên tốn rất ít hạn mức. Tắt được, hoặc đổi model trong Cài đặt.
  - Xem trong tab **Đồ thị** ở thanh bên của bài, hoặc trong khung xem trước ở tab Thư viện.
- **Mỗi thư mục có một đồ thị lớn** gộp các bài trong thư mục (kể cả thư mục con). Khái niệm trùng tên hoặc tên viết tắt ở nhiều bài được gộp làm một, nên thấy ngay các bài nối với nhau ở đâu.
- Màn hình **Đồ thị** (icon thứ hai ở cột bên trái):
  - Kéo để di chuyển, lăn chuột để phóng to, rê chuột lên một điểm để làm nổi các điểm nối với nó.
  - Bấm vào một điểm để xem chi tiết, bấm đúp vào một bài để mở bài đó.
  - Tìm khái niệm hay bài. Bật "chỉ khái niệm dùng chung" khi thư mục đông.

**Hỏi các bài trong thư mục**

- Ở màn hình Đồ thị, khung **Hỏi** dùng để hỏi chung về các bài trong thư mục đang chọn, ví dụ "các bài nào dùng LSTM?" hay "so sánh cách các bài xử lý dữ liệu ít nhãn".
- Mỗi thư mục là một cuộc trò chuyện riêng.
- Phần mềm tự tìm các bài liên quan **ngay trên máy** (không tốn token), rồi chỉ gửi ghi chú của các bài đó cho Claude, không gửi PDF.
- Câu trả lời có chip mở đúng bài, đúng trang, và nút **Hỏi sâu trong bài này** khi cần đọc lại chính bài báo.

## Cần có

1. **Windows** (đã thử trên Windows 11).
2. **Claude Code đã đăng nhập bằng tài khoản Claude** (gói Pro hoặc Max). Có hai cách:
   - Cài extension **Claude Code** trong VS Code. Phần mềm tự tìm được chương trình `claude` đi kèm extension.
   - Hoặc cài Claude Code CLI.

   Nếu Claude Code đang đăng nhập bằng API key (tài khoản Console), câu hỏi sẽ **bị tính tiền theo API**. Phần mềm báo việc này bằng nhãn vàng. Khi đó, chạy `claude auth login` và chọn đăng nhập bằng tài khoản Claude.
3. Chỉ bản chạy bằng trình duyệt cần thêm: **Node.js 24 trở lên** (tải ở <https://nodejs.org>) và trình duyệt Edge hoặc Chrome.

## Chạy phần mềm

### Bản desktop

1. Tạo bộ cài (cần Node.js và pnpm, chỉ làm một lần): `pnpm install`, rồi `pnpm desktop:dist`. Bộ cài nằm ở `apps/desktop/release/Paper-Reader-Setup-0.1.0.exe`.
2. Bấm đúp bộ cài. Phần mềm được cài cho riêng tài khoản Windows của bạn (không cần quyền admin), có biểu tượng **Paper Reader** ở Desktop và Start menu.
   - Bộ cài chưa có chữ ký số, nên lần đầu Windows có thể hiện "Windows protected your PC". Bấm **More info → Run anyway**.
3. Mở **Paper Reader** từ biểu tượng.

Những điều cần biết:

- Dữ liệu dùng chung với bản chạy bằng trình duyệt: thư viện, chú thích, lịch sử hỏi đáp, đồ thị.
- Nếu `Paper Reader.cmd` đang chạy, app dùng chung máy chủ của nó, để không có hai nơi cùng ghi dữ liệu. Đóng cửa sổ đen đó thì app mất kết nối. Tốt nhất hãy tắt `Paper Reader.cmd` trước khi mở app.
- Khi đóng app, chú thích đang chờ được ghi nốt vào file PDF rồi app mới tắt hẳn.
- Thanh menu ẩn: bấm `Alt` để hiện. Trong menu có **Thư viện** (`Alt+1`), **Đồ thị** (`Alt+2`), **Cài đặt** (`Ctrl+,`), mở thư mục dữ liệu, tải lại, phóng to.
- Gỡ cài đặt: **Settings → Apps → Installed apps → Paper Reader → Uninstall**. Thư mục thư viện và dữ liệu trong `%LOCALAPPDATA%\PaperReader` được giữ lại.

### Bản chạy bằng trình duyệt

- Bấm đúp **`Paper Reader.cmd`** ở thư mục gốc của dự án. Trình duyệt sẽ tự mở <http://127.0.0.1:5179>.
- Giữ cửa sổ đen đó mở trong lúc đọc. Đóng nó là tắt phần mềm.
- Lần đầu chạy, nếu chưa có bản dựng sẵn, file này tự cài thư viện và dựng giao diện. Bước này cần `pnpm`.
- Có thể chạy bằng lệnh thay cho file `.cmd`: `pnpm reader`. Muốn đổi cổng thì chạy `"Paper Reader.cmd" --port 5180`.

## Cách dùng

1. **Lần đầu mở**, app hỏi nơi cất thư viện. Bấm **Tạo thư viện ở đây** để dùng `Documents\Paper Reader Library`, hoặc chọn thư mục khác. App chỉ tạo thư mục sau khi bạn bấm.
2. **Tạo thư mục** bằng nút **Thư mục mới** ở cây thư mục bên trái. Muốn tạo thư mục con thì chuột phải vào thư mục cha (hoặc bấm nút **⋯**) → **Thư mục con mới**.
3. **Đưa bài vào:**
   - Khi tải báo bằng trình duyệt, lưu thẳng vào thư mục đó. Bấm **Chép đường dẫn** hoặc **Mở thư mục** ở tab Thư viện để biết thư mục nằm đâu.
   - Hoặc bấm **Thêm PDF**, hoặc kéo thả file vào cửa sổ.
4. **Bấm đúp** vào một bài (hoặc chọn rồi bấm **Đọc**) để mở bài trong tab mới.
5. Ở thanh bên phải, tab **Trợ lý AI**, bấm **Tóm tắt bài báo**. Lần đầu Claude cần đọc cả bài nên có thể mất 15–60 giây. Sau câu trả lời đầu tiên, đồ thị nhỏ của bài tự được dựng.
6. Bôi đen chữ trên trang. Trong popup hiện ra:
   - Bấm một chấm màu để bôi màu ngay.
   - **Ghi chú**: bôi màu kèm ghi chú.
   - Hàng nút AI: hỏi Claude về đoạn vừa chọn.
7. Tab **Chú thích**: xem, sửa, lọc chú thích. Nút **Hỏi AI về …** gửi các chú thích đang lọc cho Claude.
8. Tab **Đồ thị** của bài:
   - Xem đồ thị nhỏ, bấm số trang cạnh một khái niệm để nhảy tới trang đó.
   - Sửa, thêm, bỏ chủ đề của bài: chủ đề giúp nối các bài với nhau.
   - Dựng lại đồ thị **từ ghi chú đã lưu** (rẻ) hoặc **đọc cả bài**.
9. Màn hình **Đồ thị**:
   - Chọn **Tất cả bài**, một thư mục, hoặc một bài ở bên trái.
   - Bài nào trong thư mục đã có tóm tắt hay hỏi đáp mà chưa có đồ thị thì bấm **Dựng cho N bài**. Các đồ thị này được dựng từ ghi chú, không gửi lại PDF.
   - Khung **Hỏi** để hỏi chung các bài trong thư mục.
10. Nút **Xuất ▾** trên thanh công cụ của tab đọc có các mục:
    - xuất bản sao PDF kèm chú thích, hoặc Markdown;
    - mở thư mục chứa file PDF;
    - gỡ chú thích khỏi file PDF, hoặc ghi lại vào file.

### Phím tắt

Trong tab đọc:

| Phím | Tác dụng |
| --- | --- |
| `V` | Chọn chữ (mặc định) |
| `H` | Bôi màu: bôi đen là tô màu ngay |
| `N` | Ghi chú dán: bấm vào trang để dán |
| `T` | Ô chữ: bấm vào trang để viết. Bấm đúp vào ô chữ để sửa |
| `D` | Vẽ tay |
| `E` | Tẩy: bấm vào chú thích (nét vẽ, ghi chú, ô chữ, vùng bôi màu) để xóa; giữ chuột kéo qua để xóa nhiều nét vẽ |
| `Esc` | Về công cụ chọn chữ, đóng popup |
| `Delete` | Xóa chú thích đang chọn |
| `Ctrl+Z` | Khôi phục chú thích vừa xóa (bấm nhiều lần để lùi tiếp) |
| `Ctrl` + lăn chuột | Phóng to, thu nhỏ |
| `Enter` / `Shift+Enter` | Gửi câu hỏi / xuống dòng trong ô hỏi |

Tab và thư viện:

| Phím | Tác dụng |
| --- | --- |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Sang tab kế tiếp / tab trước (hoặc `Ctrl+PageDown` / `Ctrl+PageUp`) |
| Bấm chuột giữa vào tab | Đóng tab |
| Mũi tên, `Home`, `End` | Đi trong cây thư mục và danh sách bài |
| `Enter` | Mở bài đang chọn trong tab |
| `F2` | Đổi tên thư mục hoặc bài đang chọn |
| `Delete` | Xóa thư mục trống, hoặc đưa bài đang chọn vào Thùng rác (có hỏi lại ngay tại chỗ) |
| `Shift+F10` | Mở menu chuột phải |

## Thư viện và thư mục trên đĩa

- **Thư mục trên đĩa là gốc.** App quét thư mục thư viện (tối đa 6 cấp) và theo dõi thay đổi. Mỗi phút app quét lại một lần, phòng khi bỏ sót.
- **App bỏ qua:** thư mục ẩn, thư mục hệ thống, file đang tải dở (`.crdownload`, `.part`, `.tmp`) và lối tắt (symlink). Chỉ những file thật sự là PDF mới thành bài.
- **Nhận lại bài sau khi đổi tên hay chuyển chỗ:** app nhớ dấu vân tay của phần đầu mỗi file. Ghi chú thích chỉ nối thêm vào cuối file nên phần đầu không đổi, vì vậy file đã chú thích vẫn được nhận đúng. Chép một file thành hai bản thì thành hai bài riêng.
- **Thêm bài:** app luôn chép, không bao giờ chuyển file gốc. Trùng tên thì file mới được đặt tên `tên (2).pdf`.
- **Chuyển bài:**
  - App đổi đường dẫn file trên đĩa. Khác ổ đĩa thì chép sang rồi xóa bản cũ.
  - Nếu đang ghi chú thích vào file, app chờ ghi xong rồi mới chuyển.
- **Tên thư mục** phải hợp lệ trên Windows: không dùng tên dành riêng như `CON`, `AUX`, không có ký tự `< > : " / \ | ? *`, không bắt đầu hay kết thúc bằng dấu chấm. Đặt tên sai thì app báo ngay dưới ô nhập.
- **Xóa bài:**
  - File được đưa vào Thùng rác. Hỏi đáp, chú thích và đồ thị của bài vẫn được giữ.
  - Lấy file từ Thùng rác về đúng chỗ cũ là bài hiện lại như trước.
- **File bị xóa hay chuyển ra ngoài thư viện từ bên ngoài app:**
  - Bài được ẩn đi, dữ liệu vẫn giữ.
  - Tab Thư viện báo "N bài không còn file", kèm nút **Dọn dữ liệu** để xóa hẳn dữ liệu của các bài đó.
- **Đổi thư mục thư viện** trong Cài đặt: app chuyển sang quét thư mục mới, còn file ở thư mục cũ vẫn nằm nguyên chỗ.

## Lưu chú thích vào file PDF

Mỗi lần bạn thêm, sửa hay xóa chú thích, khoảng một giây sau phần mềm ghi lại vào chính file PDF của bài. Nhãn trên thanh công cụ cho biết trạng thái:

| Nhãn | Ý nghĩa |
| --- | --- |
| **Đang ghi vào PDF…** | Đang ghi |
| **Đã lưu vào PDF** | Chú thích đã nằm trong file. Mở bằng phần mềm khác đều thấy |
| **Chưa ghi vào PDF** | Chưa ghi được. Bấm vào nhãn để xem lý do |

Những điều cần biết:

- **Nội dung bài báo không bị viết lại.** Phần mềm chỉ thêm một đoạn vào cuối file. Chú thích do phần mềm khác tạo được giữ nguyên.
- **Bản sao lưu.** Trước lần ghi đầu tiên, file gốc được chép vào `%LOCALAPPDATA%\PaperReader\papers\<mã bài>\original.pdf`.
- **Gỡ khỏi một bài.** Vào **Xuất ▾ → Gỡ chú thích khỏi file PDF…**. File trở về đúng như trước khi ghi, còn chú thích vẫn giữ trong Paper Reader. Muốn ghi lại thì chọn **Ghi chú thích vào file PDF này**.
- **Tắt hẳn.** Tắt **Cài đặt → Chú thích → Ghi chú thích vào chính file PDF**. Phần mềm ngừng ghi, nhưng chú thích đã ghi vẫn nằm trong file. Muốn gỡ thì gỡ từng bài như trên.
- **Paper Reader giữ bản chính của các chú thích nó tạo.** Nếu bạn sửa hay xóa chúng trong Foxit, Acrobat…, lần lưu sau của Paper Reader sẽ ghi đè. Hãy sửa chúng trong Paper Reader.
- **File đang mở trong Foxit hay Acrobat có thể bị khóa.** Khi đó phần mềm tự thử lại mỗi 15 giây. Đóng file bên kia là ghi được.
- **Đổi máy hoặc cài lại phần mềm:** khi mở bài, các chú thích Paper Reader có sẵn trong file được nhập lại.
- **Không ghi được** vào file PDF có mật khẩu hoặc file chỉ đọc.

## Đồ thị khái niệm

- **Đồ thị nhỏ tự dựng:**
  - Đồ thị nhỏ được dựng sau câu trả lời đầu tiên về một bài, nếu bài chưa có đồ thị và **Cài đặt → Đồ thị → Tự dựng sau câu trả lời đầu tiên** đang bật.
  - Model dựng là **Model dựng đồ thị**, mặc định Haiku 5.5. Model này đọc cả bài nên đồ thị đầy đủ, và vì là Haiku nên vẫn rẻ.
  - Dựng lỗi thì app không tự thử lại. Bấm **Thử lại** trong tab Đồ thị của bài.
- **Dựng từ ghi chú:** bài đã có tóm tắt hoặc hỏi đáp thì dựng được từ ghi chú đã lưu, không gửi lại PDF, chỉ tốn vài nghìn token. Nút **Dựng cho N bài** ở màn hình Đồ thị làm việc này cho cả thư mục.
- **Thông tin bài:** khi dựng đồ thị, Claude trả kèm tên bài, tác giả và năm. App dùng các thông tin này để sửa tên bài, nhưng không đổi tên bạn tự đặt.
- **Gộp các bài:**
  - Prompt yêu cầu Claude dùng lại đúng tên chủ đề và khái niệm đã có.
  - Tên được chuẩn hóa (bỏ dấu, chữ thường, gộp tên viết tắt) trước khi gộp, để các bài nối được vào nhau.
  - Đồ thị thư mục được chia cụm (Louvain) để các khái niệm liên quan nằm gần nhau. Màu của điểm cho biết loại khái niệm.
- **Thư mục đông bài:** đồ thị tự chuyển sang chế độ "chỉ khái niệm dùng chung" cho dễ nhìn.

## Hỏi các bài trong thư mục

Mở màn hình **Đồ thị**, chọn thư mục rồi bấm khung **Hỏi**. Cách làm:

1. Phần mềm so câu hỏi với chủ đề, khái niệm, tên viết tắt và ghi chú của từng bài trong thư mục, rồi lan thêm theo các quan hệ trong đồ thị. Việc này làm ngay trên máy.
2. Trên ô hỏi hiện trước sẽ gửi kèm ghi chú của những bài nào và khoảng bao nhiêu token.
3. Claude chỉ nhận ghi chú (tóm lược, khái niệm, quan hệ, đoạn tóm tắt, hỏi đáp, đoạn đánh dấu) của các bài liên quan, tối đa 8 bài. Câu hỏi tiếp theo trong cùng cuộc trò chuyện không gửi lại ghi chú đã gửi.
4. Nếu ghi chú không đủ (ví dụ cần số liệu chi tiết trong bảng), Claude nói rõ và gợi ý mở bài đó. Bấm **Hỏi sâu trong bài này** để mở bài trong tab và điền sẵn câu hỏi.

Bài nào đã tóm tắt hoặc hỏi đáp thì đã có ghi chú, kể cả khi chưa có đồ thị. Có đồ thị thì tìm bài liên quan chính xác hơn.

## Hạn mức gói Claude

- **Hạn mức của gói:**
  - Mỗi câu hỏi trừ vào hạn mức **5 giờ** và hạn mức **tuần** của gói.
  - Nhãn ở đầu khung Trợ lý AI và ở chân cây thư mục cho biết đã dùng bao nhiêu, ví dụ `5 giờ: 42% · 7 ngày: 10%`.
- **Câu hỏi đầu tiên về một bài tốn nhất**, vì Claude đọc toàn bộ PDF, cả chữ lẫn hình.
  - Một bài 20 trang khoảng 40–60 nghìn token.
  - PDF trên 17 MB được gửi bằng chữ kèm ảnh các trang, tốn tương đương.
- **Các câu sau** trong vòng 1 giờ dùng lại bản đã đọc (cache), nên nhẹ hơn nhiều.
- **Chọn model theo độ khó** ngay dưới ô hỏi: Haiku cho câu dễ, Sonnet cho phần lớn câu hỏi, Opus để dành cho câu khó. Gói **Pro** có hạn mức khá thấp nên đáng tận dụng Haiku và Sonnet.
  - Mỗi model có cache riêng. Đổi model giữa cuộc trò chuyện thì ở lượt kế tiếp, model mới phải đọc lại bài (phần mềm báo trước). Với Haiku việc này vẫn rẻ.
- **Việc chạy ngầm tốn ít:**
  - Đồ thị nhỏ tự dựng bằng Haiku 5.5, là model rẻ nhất.
  - Dựng đồ thị từ ghi chú và hỏi các bài trong thư mục chỉ gửi ghi chú, không gửi PDF.
- **Hết hạn mức:** phần mềm báo giờ hạn mức được làm mới.
- **Tốc độ:** so với gọi API, cách này chậm hơn một chút vì mỗi câu hỏi phải khởi động Claude Code.

## Dữ liệu và quyền riêng tư

- **PDF:** nằm trong thư mục thư viện của bạn (mặc định `Documents\Paper Reader Library`). App chỉ đọc, ghi, chuyển file bên trong thư mục này, và chỉ xóa bằng cách đưa vào Thùng rác.
- **Dữ liệu của app:** nằm ở `%LOCALAPPDATA%\PaperReader`.
  - Gồm: chú thích, lịch sử hỏi đáp, đồ thị của từng bài, ảnh chụp các trang, bản sao lưu PDF gốc, các cuộc trò chuyện theo thư mục (`library-chat`), cài đặt.
  - Bản desktop để thêm dữ liệu riêng (vị trí cửa sổ, bộ nhớ đệm) trong thư mục con `desktop`.
  - Đổi chỗ được bằng biến môi trường `PAPER_READER_DATA_DIR`.
- **Link `paper-reader://`:** bộ cài bản desktop đăng ký link này trong `HKEY_CURRENT_USER\Software\Classes\paper-reader`, và xóa khóa đó khi gỡ cài đặt.
- **Dữ liệu gửi đi:** khi bạn hỏi, nội dung bài báo được gửi tới Claude (Anthropic) qua Claude Code, theo chính sách dữ liệu của tài khoản Claude của bạn. Khi hỏi các bài trong thư mục thì chỉ gửi ghi chú của các bài. Phần mềm không gửi dữ liệu đi đâu khác.
- **Bản ghi của Claude Code:**
  - Claude Code tự lưu bản ghi các cuộc trò chuyện, kể cả nội dung PDF, trong `%USERPROFILE%\.claude\projects\`.
  - Phần mềm xóa bản ghi của một bài khi bạn bấm **Cuộc trò chuyện mới**, hoặc khi bấm **Dọn dữ liệu** cho bài không còn file.
- **Mạng:** máy chủ của phần mềm chỉ nghe trên `127.0.0.1` nên máy khác trong mạng không truy cập được. Nó cũng chặn các trang web lạ gọi vào.
- **An toàn khi hiển thị:** câu trả lời của AI được lọc (DOMPurify) trước khi hiển thị. Bản desktop mở mọi link ra ngoài bằng trình duyệt mặc định, không mở trong cửa sổ của app.

## Chuyển từ bản trước (Zotero, Obsidian)

- **Bài mở từ Zotero và vault Obsidian:**
  - Bản này không còn đọc thư viện Zotero và không ghi vault Obsidian nữa.
  - Các bài đã mở từ Zotero không hiện trong thư viện mới, nhưng dữ liệu của chúng (hỏi đáp, chú thích, đồ thị) vẫn nằm trong `%LOCALAPPDATA%\PaperReader\papers`.
  - Vault cũ ở `Documents\Paper Reader Vault` được để nguyên. Bạn có thể tự xóa nếu không cần.
- **Muốn đọc tiếp một bài cũ:** chép file PDF của bài đó vào thư mục thư viện.
- **Chú thích đã ghi vào file PDF** vẫn nằm trong file, nên mở trong Paper Reader là thấy lại.

## Giới hạn

- **Chỉ dùng cá nhân.** Mỗi người cần Claude Code và gói Claude của riêng mình. Gói Claude dành cho một người dùng, đừng dùng chung một tài khoản.
- **PDF trên 17 MB.** Claude Code không gửi được file PDF lớn hơn khoảng 18 MB: nó lặng lẽ bỏ file đi, và Claude trả lời như thể không có bài báo. Vì vậy, với PDF trên 17 MB:
  - Phần mềm gửi **phần chữ trích từ PDF kèm ảnh chụp các trang** và báo rõ trong khung Trợ lý AI.
  - Claude vẫn xem được hình vẽ, bảng, công thức, và vẫn trích dẫn đúng số trang.
  - Chỉ chụp ảnh **100 trang đầu**. Các trang sau chỉ có phần chữ.
  - Lần hỏi đầu phải chụp ảnh các trang nên chậm hơn một chút. Ảnh được giữ lại cho các lần sau.
  - Nếu bài quá dài so với model, có nút **Thử lại chỉ với phần chữ**.
- PDF có mật khẩu thì không ghi được chú thích vào file và không xuất được bản kèm chú thích.
- **Hỏi các bài trong thư mục** chỉ dựa vào ghi chú đã lưu, nên không biết những gì chưa từng được tóm tắt, hỏi hay đánh dấu. Khi đó hãy hỏi sâu trong chính bài báo.
- **Đồ thị** chưa dùng được bằng bàn phím. Dùng danh sách bài bên trái, ô tìm và khung Chi tiết thay thế.
- **Bộ cài bản desktop** chưa có chữ ký số (xem mục [Bản desktop](#bản-desktop)) và hiện chỉ có cho Windows.

## Phát triển

Yêu cầu: Node.js 24 trở lên, pnpm (`npm install -g pnpm`).

```bash
pnpm install
pnpm test              # unit test: packages/core, máy chủ Paper Reader, bản desktop (Claude Code giả, không tốn hạn mức)
pnpm typecheck         # kiểm tra kiểu toàn bộ workspace
pnpm reader:build      # dựng giao diện vào apps/reader/dist
pnpm reader:start      # chạy máy chủ và mở trình duyệt
pnpm reader:e2e        # kiểm thử toàn bộ trong Edge thật: Claude Code giả, thư viện tạm, Thùng rác giả
pnpm desktop           # chạy bản desktop từ mã nguồn (lần đầu tự tải Electron)
pnpm desktop:pack      # đóng gói ra apps/desktop/release/win-unpacked (chưa tạo bộ cài)
pnpm desktop:dist      # tạo bộ cài apps/desktop/release/Paper-Reader-Setup-<phiên bản>.exe
pnpm desktop:e2e       # kiểm thử bản đã đóng gói (sau desktop:pack), dữ liệu tạm, Claude Code giả
```

- Chạy riêng cho bản desktop thì phải có chữ `run`: `pnpm -F paper-reader-desktop run pack`. Thiếu `run`, lệnh `pnpm pack` có sẵn của pnpm sẽ chạy và tạo file `.tgz`.
- **Ảnh chụp màn hình:** đặt `E2E_SHOTS=<thư mục>` để kiểm thử e2e lưu ảnh. Đặt `E2E_HEADED=1` để xem trình duyệt chạy (chỉ `reader:e2e`).
- **Dữ liệu thật không bị đụng tới:** kiểm thử dùng thư mục tạm qua các biến `PAPER_READER_DATA_DIR`, `PAPER_READER_LIBRARY_DIR`, `PAPER_READER_TRASH_DIR`. Nó không bao giờ ghi vào Documents hay Thùng rác thật.
- **Giao diện:** thiết kế theo hướng dẫn của [impeccable](https://github.com/pbakaus/impeccable). Thông tin sản phẩm ở `PRODUCT.md`, hệ thống thiết kế ở `DESIGN.md`, bản phác thảo và báo cáo soát giao diện ở `.impeccable/`.

### Cấu trúc

```
apps/reader/           Phần mềm đọc báo Paper Reader
  server/                Máy chủ Node (127.0.0.1): thư viện, chú thích, đồ thị, gọi `claude -p`
    app.ts                 Các API; createApp() dùng chung cho bản trình duyệt (main.ts) và bản desktop
    paths.ts               Thư mục Documents, thư mục thư viện và dữ liệu mặc định
    library.ts             Thư viện: quét, theo dõi thư mục, nhận lại bài theo dấu vân tay, thêm/chuyển/xóa bài
    libraryFs.ts           Thao tác thư mục và file an toàn (tên hợp lệ trên Windows, chặn đường dẫn ra ngoài thư viện)
    events.ts              Đẩy thay đổi về giao diện (/api/events, Server-Sent Events)
    claudeCli.ts           Tìm và chạy Claude Code, đọc stream-json, dọn bản ghi phiên
    chat.ts                Phiên hỏi đáp mỗi bài: lượt đầu gửi PDF, lượt sau --resume
    graph.ts               Dựng đồ thị của từng bài (hàng đợi, tự dựng sau câu trả lời đầu, từ ghi chú hoặc đọc cả bài)
    communities.ts         Chia cụm đồ thị (Louvain, graphology)
    libraryContext.ts      Tìm bài liên quan cho khung Hỏi (ngay trên máy, không tốn token)
    libraryChat.ts         Cuộc trò chuyện theo thư mục
    embed.ts               Ghi chú thích vào chính file PDF: sao lưu, ghi an toàn, nhập lại chú thích có trong file
    pageImages.ts          Lưu ảnh chụp các trang cho PDF quá lớn
    filePicker.ts          Hộp thoại chọn file, chọn thư mục của Windows (bản trình duyệt)
  web/src/               Giao diện (Preact + PDF.js)
    main.tsx, workspace.ts Khung app: cột icon, thanh tab, các màn hình
    library/               Tab Thư viện: cây thư mục, danh sách bài, khung xem trước, khung Hỏi
    reader/                Tab đọc: trình xem PDF, lớp chú thích, popup, Trợ lý AI, tab Đồ thị, xuất PDF/Markdown
    graph/                 Màn hình Đồ thị: vẽ bằng canvas và d3-force, đồ thị nhỏ
    settings/              Trang Cài đặt
    styles.css, icons.ts   Token thiết kế, kiểu dáng, icon Lucide (xem DESIGN.md)
  shared/                Kiểu dữ liệu và hàm dùng chung giữa máy chủ và giao diện (đồ thị, chú thích PDF, tên thư mục…)
  test/                  Unit test máy chủ, Claude Code giả (fixtures/fake-claude.mjs)
  e2e/run.mjs            Kiểm thử trong trình duyệt (playwright-core + Edge)
apps/desktop/          Bản desktop (Electron)
  src/main.ts            Cửa sổ, menu, máy chủ chạy trong app, hộp thoại chọn file, Thùng rác, link paper-reader://
  src/helpers.ts         Hàm thuần: đọc link paper-reader://, link được mở ra ngoài, vị trí cửa sổ
  scripts/               Gộp mã bằng esbuild (bundle.mjs), vẽ biểu tượng (make-icon.mjs)
  build/installer.nsh    Đăng ký link paper-reader:// khi cài, gỡ khi gỡ cài đặt
  electron-builder.yml   Cấu hình đóng gói, bộ cài NSIS cho người dùng hiện tại
  e2e/run.mjs            Kiểm thử bản đã đóng gói (playwright-core _electron)
packages/core/         Lõi dùng chung: prompt, chuyển trích dẫn thành số trang
Paper Reader.cmd       Khởi động nhanh bản chạy bằng trình duyệt
PRODUCT.md, DESIGN.md  Thông tin sản phẩm và hệ thống thiết kế
```

### Một số chi tiết kỹ thuật

- **Mỗi câu hỏi là một lần chạy Claude Code:** `claude -p --input-format stream-json --output-format stream-json`, không có công cụ nào (`--tools ""`) và dùng system prompt riêng.
  - Lượt đầu mở phiên mới bằng `--session-id` và gửi PDF dạng document block có bật citations, nên trích dẫn trả về số trang thật.
  - Các lượt sau dùng `--resume`, nên không phải gửi lại PDF.
  - Model chọn ở ô hỏi được truyền bằng `--model`.
  - Mỗi tab là một phiên riêng, nên ngữ cảnh của các bài không trộn vào nhau.
- **Đăng nhập:** biến `ANTHROPIC_API_KEY` và `ANTHROPIC_AUTH_TOKEN` bị bỏ khỏi môi trường của Claude Code, để phần mềm luôn dùng đăng nhập bằng tài khoản Claude.
- **Thư viện:**
  - **Theo dõi thay đổi:** `fs.watch` theo dõi cả cây thư mục, gom các thay đổi trong 400 ms rồi quét lại. Giao diện nhận thay đổi qua Server-Sent Events.
  - **Mã bài:** mỗi bài có mã dạng `f-…`. `meta.json` của bài lưu đường dẫn và dấu vân tay (sha256 của tối đa 64 KB đầu file).
  - **Đường dẫn an toàn:** mọi đường dẫn được kiểm tra bằng `realpath` để không ra ngoài thư mục thư viện.
- **Đồ thị:**
  - Claude trả về đồ thị theo JSON schema (`--json-schema`), kèm tên bài, tác giả, năm. Nếu không có kết quả có cấu trúc, phần mềm tách JSON từ câu trả lời, rồi kiểm tra lại id, số lượng và độ dài.
  - Khi đọc cả bài bằng cùng model với phiên hỏi đáp và phiên đang rảnh, phần mềm rẽ nhánh phiên đó bằng `--resume <id> --fork-session --no-session-persistence`. Như vậy lượt trích xuất không chen vào lịch sử chat, và dùng lại cache nếu còn ấm. Khác model thì mở phiên mới gửi PDF.
  - Đồ thị từng bài lưu ở `papers/<mã bài>/graph.json`. Đồ thị thư mục được tính lại từ các file đó, chia cụm bằng Louvain với hạt giống cố định nên kết quả ổn định.
  - Màn hình Đồ thị vẽ bằng canvas. Bố cục tính bằng d3-force. Chữ chỉ hiện khi đủ chỗ: nhãn khái niệm đè nhau thì bị bỏ bớt, còn tên bài luôn hiện.
- **Khung Hỏi:**
  - Ghi chú của mỗi bài được chia thành các đoạn và chấm điểm theo từ khóa (trọng số IDF), khái niệm và chủ đề khớp với câu hỏi. Bài nối với khái niệm khớp qua 1–2 bước quan hệ được cộng điểm.
  - Ngữ cảnh gửi đi tối đa khoảng 24 nghìn ký tự.
  - Phiên của mỗi thư mục nhớ đoạn nào đã gửi để không gửi lại.
- **Bản desktop:**
  - Máy chủ đọc báo chạy ngay trong tiến trình chính của Electron.
  - Mã Electron và máy chủ được esbuild gộp thành một file, nên bản đóng gói không cần `node_modules`. Giao diện đã build nằm ở `resources/web`.
  - Chỉ cho chạy một bản cùng lúc: mở lần hai (kể cả qua link `paper-reader://paper/<mã bài>`) thì chuyển link cho cửa sổ đang mở, bài được mở trong tab.
- **PDF trên 17 MB:** chữ của mỗi trang là một content block, nên trích dẫn vẫn đổi được ra số trang.
  - Ảnh các trang là JPEG chụp bằng PDF.js: cạnh dài 1200 px, hoặc 1000 px với bài trên 50 trang.
  - Ảnh được lưu ở `papers/<mã bài>/page-images` và gửi kèm ở lượt đầu của phiên.
- **Ghi chú thích vào file PDF** bằng *incremental update*:
  - Các byte cũ giữ nguyên. Cuối file được thêm đối tượng mới, bảng xref mới và trailer có `/Prev`.
  - Mỗi chú thích của Paper Reader mang `/NM (paper-reader:<id>)`.
  - Lần lưu sau cắt bỏ đoạn cũ của mình rồi thêm đoạn mới, nên file không phình ra.
  - File được ghi ra file tạm rồi đổi tên đè lên file cũ. Nếu file đang bị khóa thì thử lại sau.
- **Hiển thị chú thích:** trình xem và Claude nhận bản PDF đã bỏ các chú thích của Paper Reader, để không bị vẽ hai lần.
- **Tọa độ chú thích** lưu dạng tỉ lệ (0..1) theo trang, nên phóng to hay thu nhỏ không làm lệch.
  - Khi xuất PDF, tọa độ được đổi sang hệ tọa độ PDF bằng PDF.js, rồi ghi thành annotation chuẩn (`Highlight`, `Text`, `FreeText`, `Ink`) bằng pdf-lib.
  - Ô chữ được vẽ sẵn thành ảnh để hiển thị đúng tiếng Việt ở mọi trình đọc PDF.

## Giấy phép

Paper Reader dùng:

- PDF.js (Apache-2.0);
- pdf-lib, Preact, marked, KaTeX, graphology (MIT);
- d3-force (ISC);
- DOMPurify (Apache-2.0/MPL-2.0);
- hình icon của Lucide (ISC, <https://lucide.dev>);
- phông Be Vietnam Pro (SIL Open Font License 1.1).

Bản desktop dùng Electron (MIT; giấy phép của Chromium đi kèm trong thư mục cài đặt) và được đóng gói bằng electron-builder (MIT).

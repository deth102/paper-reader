; Thêm vào bộ cài NSIS của electron-builder (tự nạp vì nằm ở build/installer.nsh).
; Đăng ký link paper-reader://open/<id> (mở một bài trong tab, ví dụ link dán trong ghi chú) khi cài,
; và gỡ khi gỡ cài đặt. electron-builder chỉ tự đăng ký giao thức trên macOS/Linux, nên trên Windows
; phải tự ghi registry. Cài cho người dùng hiện tại nên SHELL_CONTEXT là HKCU (không cần quyền admin).

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\paper-reader" "" "URL:Paper Reader"
  WriteRegStr SHELL_CONTEXT "Software\Classes\paper-reader" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\paper-reader\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\paper-reader\shell\open\command" "" '"$appExe" "%1"'
!macroend

!macro customUnInstall
  ; Khi cập nhật lên bản mới, bộ cài mới sẽ ghi lại khóa này: không xóa.
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\paper-reader"
  ${endIf}
!macroend

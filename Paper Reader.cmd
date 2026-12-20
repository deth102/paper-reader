@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Paper Reader

rem Tìm Node.js (cần bản 24 trở lên vì máy chủ viết bằng TypeScript).
set "NODE=node"
where node >nul 2>nul || set "NODE=%ProgramFiles%\nodejs\node.exe"
if /i not "%NODE%"=="node" if not exist "%NODE%" (
  echo Không tìm thấy Node.js. Hãy cài Node.js từ https://nodejs.org rồi chạy lại.
  goto :fail
)

rem Lần đầu: cài thư viện và dựng giao diện.
if not exist "apps\reader\dist\index.html" (
  echo Đang chuẩn bị lần đầu, có thể mất vài phút...
  call pnpm install || goto :fail
  call pnpm -F paper-reader-app build || goto :fail
)

echo Đang mở Paper Reader trong trình duyệt...
echo Giữ cửa sổ này mở trong lúc đọc; đóng nó để tắt phần mềm.
echo.
"%NODE%" "apps\reader\server\main.ts" %*
if errorlevel 1 goto :fail
exit /b 0

:fail
echo.
echo Có lỗi xảy ra, xem thông báo ở trên.
pause
exit /b 1

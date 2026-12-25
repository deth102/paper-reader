/*
 * Hộp thoại chọn file PDF và chọn thư mục của Windows, dùng khi chạy trong trình duyệt
 * (bản desktop dùng hộp thoại của Electron). Trình duyệt không cho biết đường dẫn thật của file.
 * Kiểm thử tự động đặt sẵn kết quả qua PAPER_READER_PICK_FILE (nhiều file cách nhau bởi "|")
 * và PAPER_READER_PICK_FOLDER; rỗng = như bấm Hủy.
 */
import { execFile } from "node:child_process";
import { t } from "../shared/i18n.ts";

const OWNER = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; StartPosition = 'CenterScreen'; Width = 1; Height = 1; Opacity = 0 }
$owner.Show()
$owner.Activate()
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
`;

/** Chuỗi PowerShell trong nháy đơn: nháy đơn bên trong viết đôi. */
function psString(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/** Tiêu đề hộp thoại theo ngôn ngữ giao diện lúc mở (nên dựng script mỗi lần gọi). */
const filesScript = () => `${OWNER}
$dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{ Filter = 'PDF (*.pdf)|*.pdf'; Title = ${psString(t("Paper Reader - Thêm file PDF vào thư viện"))}; Multiselect = $true }
$result = $dialog.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write(($dialog.FileNames -join "\`n")) }
`;

const folderScript = () => `${OWNER}
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = ${psString(t("Chọn thư mục thư viện của Paper Reader"))}; ShowNewFolderButton = $true }
if ($env:PAPER_READER_PICK_START) { $dialog.SelectedPath = $env:PAPER_READER_PICK_START }
$result = $dialog.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }
`;

export function canPickFile(): boolean {
  return process.platform === "win32" || process.env.PAPER_READER_PICK_FILE !== undefined;
}

export function canPickFolder(): boolean {
  return process.platform === "win32" || process.env.PAPER_READER_PICK_FOLDER !== undefined;
}

function runDialog(script: string, extraEnv: Record<string, string> = {}): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 30 * 60_000, env: { ...process.env, ...extraEnv } },
      (error, stdout) => {
        if (error) reject(new Error(t("Không mở được hộp thoại.")));
        else resolve(String(stdout).trim());
      },
    );
  });
}

/** Hộp thoại chọn một hoặc nhiều file PDF; trả về danh sách đường dẫn (rỗng nếu bấm Hủy). */
export async function pickPdfFiles(): Promise<string[]> {
  const preset = process.env.PAPER_READER_PICK_FILE;
  if (preset !== undefined) return preset.split("|").map((p) => p.trim()).filter(Boolean);
  if (process.platform !== "win32") return [];
  return (await runDialog(filesScript())).split(/\r?\n/).map((p) => p.trim()).filter(Boolean);
}

/** Hộp thoại chọn thư mục; trả về đường dẫn hoặc null nếu bấm Hủy. */
export async function pickFolderDialog(startDir?: string): Promise<string | null> {
  const preset = process.env.PAPER_READER_PICK_FOLDER;
  if (preset !== undefined) return preset || null;
  if (process.platform !== "win32") return null;
  return (await runDialog(folderScript(), startDir ? { PAPER_READER_PICK_START: startDir } : {})) || null;
}

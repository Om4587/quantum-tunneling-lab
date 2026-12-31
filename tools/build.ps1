# Builds "dist\Quantum Tunneling Lab.exe" with the C# compiler that is part of Windows.
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$lib = Join-Path $root 'host\lib'
$dist = Join-Path $root 'dist'
$out = Join-Path $dist 'Quantum Tunneling Lab.exe'
New-Item -ItemType Directory -Force $dist | Out-Null

# Pack the app folder.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = Join-Path $dist 'app.zip'
if (Test-Path $zip) { Remove-Item $zip }
$app = (Resolve-Path (Join-Path $root 'app')).Path
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
Get-ChildItem $app -Recurse -File | ForEach-Object {
  $name = $_.FullName.Substring($app.Length + 1).Replace('\', '/')
  [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $name) | Out-Null
}
$archive.Dispose()

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$parts = 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll'
$arguments = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', "/out:$out",
  "/win32icon:$root\host\app.ico", "/win32manifest:$root\host\app.manifest", "/resource:$zip,app.zip",
  "/reference:$lib\Microsoft.Web.WebView2.Core.dll", "/reference:$lib\Microsoft.Web.WebView2.WinForms.dll",
  '/reference:System.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/reference:System.IO.Compression.dll')
$parts | ForEach-Object { $arguments += "/resource:$lib\$_,$_" }
& $csc @arguments "$root\host\Program.cs"
if ($LASTEXITCODE) { throw 'The compiler reported errors.' }
Remove-Item $zip
$file = Get-Item $out
"built $($file.FullName)  $([math]::Round($file.Length / 1MB, 2)) MB"

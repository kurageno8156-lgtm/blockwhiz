param(
  [string]$OutputDirectory = (Join-Path $env:TEMP 'CraftMate-release')
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
$version = $package.version
$payloadPath = Join-Path $OutputDirectory 'app_payload.zip'
$setupPath = Join-Path $OutputDirectory 'CraftMate_Setup.exe'
$uninstallPath = Join-Path $OutputDirectory 'Uninstall.exe'
$updaterPath = Join-Path $OutputDirectory 'CraftMate_Updater.exe'
$screenViewerPath = Join-Path $OutputDirectory 'CraftMate_ScreenViewer.exe'
$iconPath = Join-Path $projectRoot 'public\app.ico'
$manifestPath = Join-Path $PSScriptRoot 'app.manifest'
$launcherSourcePath = Join-Path $projectRoot 'Launcher.cs'

foreach ($required in @('node.exe', 'Launcher.cs', 'installer\Updater.cs', 'installer\ReleasePagination.cs', 'installer\ScreenViewer.cs', 'installer\app.manifest')) {
  if (-not (Test-Path (Join-Path $projectRoot $required))) {
    throw "Required release file is missing: $required"
  }
}
if (-not (Test-Path -LiteralPath $iconPath -PathType Leaf)) {
  throw "Required application icon is missing: $iconPath"
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
npm run build --prefix $projectRoot
if ($LASTEXITCODE -ne 0) { throw 'TypeScript build failed.' }

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) { throw 'The .NET Framework C# compiler was not found.' }
& $compiler /nologo /target:winexe "/out:$updaterPath" "/win32icon:$iconPath" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Web.Extensions.dll (Join-Path $projectRoot 'installer\ReleasePagination.cs') (Join-Path $projectRoot 'installer\Updater.cs')
if ($LASTEXITCODE -ne 0) { throw 'Updater compilation failed.' }
if (-not (Test-Path -LiteralPath $updaterPath -PathType Leaf)) { throw 'Updater compilation did not create CraftMate_Updater.exe.' }
& $compiler /nologo /target:winexe "/out:$(Join-Path $projectRoot 'Launcher.exe')" "/win32icon:$iconPath" /r:System.dll /r:System.Windows.Forms.dll $launcherSourcePath
if ($LASTEXITCODE -ne 0) { throw 'Launcher compilation failed.' }
# CraftMate.exe はデスクトップショートカットが指す実行ファイル。
# 必ず最新の Launcher.exe と同一内容にする（古いバイナリが残ると起動しない）。
Copy-Item -LiteralPath (Join-Path $projectRoot 'Launcher.exe') -Destination (Join-Path $projectRoot 'CraftMate.exe') -Force
& $compiler /nologo /target:winexe "/out:$screenViewerPath" "/win32icon:$iconPath" /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'ScreenViewer.cs')
if ($LASTEXITCODE -ne 0) { throw 'ScreenViewer compilation failed.' }
if (-not (Test-Path -LiteralPath $screenViewerPath -PathType Leaf)) { throw 'ScreenViewer compilation did not create CraftMate_ScreenViewer.exe.' }
& $compiler /nologo /target:winexe "/out:$uninstallPath" "/win32icon:$iconPath" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'Uninstall.cs')
if ($LASTEXITCODE -ne 0) { throw 'Uninstaller compilation failed.' }

# Setup.cs のバージョン定数を今回のリリースバージョンに合わせる
$setupSourcePath = Join-Path $PSScriptRoot 'Setup.cs'
$setupContent = [System.IO.File]::ReadAllText($setupSourcePath)
$setupContent = [regex]::Replace($setupContent, 'private const string CurrentVersion = "[^"]*";', "private const string CurrentVersion = `"$version`";")
# ダウンロード URL は Setup.cs 内で最新リリースのアセットから実行時に解決するため、
# ここではバージョン定数のみ更新する（app_payload.zip 固定参照は廃止済み）。
[System.IO.File]::WriteAllText($setupSourcePath, $setupContent)

& $compiler /nologo /target:winexe "/out:$setupPath" "/win32icon:$iconPath" "/win32manifest:$manifestPath" "/resource:$iconPath,CraftMate.app.ico" "/resource:$uninstallPath,CraftMate.Uninstall.exe" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'ReleasePagination.cs') (Join-Path $PSScriptRoot 'Setup.cs')
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$fileStream = [System.IO.File]::Open($payloadPath, [System.IO.FileMode]::Create)
try {
  $archive = [System.IO.Compression.ZipArchive]::new($fileStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
  try {
    $addFile = {
      param([string]$SourcePath, [string]$ArchivePath)
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive, $SourcePath, $ArchivePath, [System.IO.Compression.CompressionLevel]::Fastest
      ) | Out-Null
    }
    $addDirectory = {
      param([string]$SourceDirectory, [string]$ArchivePrefix)
      $base = (Resolve-Path $SourceDirectory).Path.TrimEnd('\') + '\'
      foreach ($file in Get-ChildItem -LiteralPath $SourceDirectory -File -Recurse -Force) {
        $relative = $file.FullName.Substring($base.Length).Replace('\', '/')
        & $addFile $file.FullName "$ArchivePrefix/$relative"
      }
    }

    foreach ($directory in @('dist', 'public', 'node_modules')) {
      & $addDirectory (Join-Path $projectRoot $directory) $directory
    }
    # oauth-clients.json は Client Secret を含むため配布物に同梱しない。
    # ユーザーは %LOCALAPPDATA%\CraftMate\oauth-clients.json に自分で配置する。
    foreach ($file in @('CraftMate.exe', 'Launcher.exe', 'node.exe', '.env.example', 'auth-server.json', 'package.json', 'package-lock.json', 'README.md')) {
      $src = Join-Path $projectRoot $file
      if (Test-Path -LiteralPath $src -PathType Leaf) { & $addFile $src $file }
    }
    & $addFile $uninstallPath 'Uninstall.exe'
    & $addFile $updaterPath 'CraftMate_Updater.exe'
    & $addFile $screenViewerPath 'CraftMate_ScreenViewer.exe'
  } finally {
    $archive.Dispose()
  }
} finally {
  $fileStream.Dispose()
}

$check = [System.IO.Compression.ZipFile]::OpenRead($payloadPath)
try {
  if ($check.Entries.FullName -contains '.env' -or $check.Entries.FullName -match '^\.appdata/') {
    throw 'The payload contains a local environment file or browser cache.'
  }
} finally {
  $check.Dispose()
}

# --- Optional Authenticode signing (SmartScreen対策) ---
# 環境変数 CRAFTMATE_PFX_PATH（.pfx証明書パス）と CRAFTMATE_PFX_PASSWORD を
# 設定すると、生成した全 exe を signtool で署名する。未設定時はスキップ。
$pfxPath = $env:CRAFTMATE_PFX_PATH
$pfxPassword = $env:CRAFTMATE_PFX_PASSWORD
# CI 用: base64 エンコードされた .pfx をデコードして一時ファイル化
if (-not $pfxPath -and $env:CRAFTMATE_PFX_BASE64) {
  $pfxPath = Join-Path $env:TEMP 'craftmate-signing-cert.pfx'
  try {
    [System.IO.File]::WriteAllBytes($pfxPath, [System.Convert]::FromBase64String($env:CRAFTMATE_PFX_BASE64))
  } catch {
    Write-Warning "Failed to decode CRAFTMATE_PFX_BASE64: $($_.Exception.Message)"
    $pfxPath = $null
  }
}
if ($pfxPath -and (Test-Path -LiteralPath $pfxPath)) {
  $signtool = $null
  $kitsBin = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path -LiteralPath $kitsBin) {
    $signtool = Get-ChildItem -LiteralPath $kitsBin -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
  }
  if (-not $signtool) {
    $signtool = (Get-Command signtool.exe -ErrorAction SilentlyContinue).Source
  }
  if ($signtool) {
    $signTargets = @(
      (Join-Path $projectRoot 'CraftMate.exe'),
      (Join-Path $projectRoot 'Launcher.exe'),
      $setupPath, $uninstallPath, $updaterPath, $screenViewerPath
    ) | Where-Object { Test-Path -LiteralPath $_ }
    foreach ($target in $signTargets) {
      $signArgs = @('sign', '/fd', 'SHA256', '/f', $pfxPath)
      if ($pfxPassword) { $signArgs += @('/p', $pfxPassword) }
      $signArgs += @('/tr', 'http://timestamp.digicert.com', '/td', 'SHA256', $target)
      & $signtool @signArgs | Out-Null
      if ($LASTEXITCODE -eq 0) {
        Write-Output "Signed: $(Split-Path $target -Leaf)"
      } else {
        Write-Warning "Signing failed for $(Split-Path $target -Leaf) (exit $LASTEXITCODE)"
      }
    }
  } else {
    Write-Warning 'CRAFTMATE_PFX_PATH is set but signtool.exe was not found (Windows SDK required). Skipping signing.'
  }
} else {
  Write-Output 'Code signing skipped (CRAFTMATE_PFX_PATH not set).'
}

# SmartScreen対策の代替配布形式: Setup.exe を ZIP にまとめる。
# ZIP 解凍後の exe 実行は SmartScreen の評価対象になりにくい場合がある。
$setupZipPath = Join-Path $OutputDirectory 'CraftMate_Setup.zip'
$zipFs = [System.IO.File]::Open($setupZipPath, [System.IO.FileMode]::Create)
try {
  $zip = [System.IO.Compression.ZipArchive]::new($zipFs, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $zip, $setupPath, 'CraftMate_Setup.exe', [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  } finally { $zip.Dispose() }
} finally { $zipFs.Dispose() }

Write-Output "Built release $($version): $setupPath, $setupZipPath, $uninstallPath, and $payloadPath"

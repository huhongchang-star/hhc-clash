# 等主程序退出后覆盖补丁文件并重新启动
param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$StageDir,
  [Parameter(Mandatory = $true)][string]$ExePath
)

$ErrorActionPreference = 'Stop'
try {
  Wait-Process -Id $AppPid -Timeout 60
} catch {
}

Get-ChildItem -Path $StageDir -Recurse -File | ForEach-Object {
  $relative = $_.FullName.Substring($StageDir.Length).TrimStart('\', '/')
  $target = Join-Path $InstallDir $relative
  $parent = Split-Path -Parent $target
  if (-not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent | Out-Null
  }
  Copy-Item -Path $_.FullName -Destination $target -Force
}

Start-Process -FilePath $ExePath

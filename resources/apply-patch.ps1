# 等主程序退出后覆盖补丁文件并重新启动
param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$StageDir,
  [Parameter(Mandatory = $true)][string]$ExePath
)

$ErrorActionPreference = 'Stop'
$logFile = Join-Path $StageDir 'apply-patch.log'

function Write-Log([string]$Message) {
  $line = "$(Get-Date -Format o) $Message"
  try { Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 } catch {}
}

function Test-DirWritable([string]$Dir) {
  try {
    if (-not (Test-Path -LiteralPath $Dir)) {
      New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    }
    $probe = Join-Path $Dir ('.hhc-write-' + [guid]::NewGuid().ToString('n'))
    [System.IO.File]::WriteAllText($probe, '1')
    Remove-Item -LiteralPath $probe -Force
    return $true
  } catch {
    return $false
  }
}

function Test-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

try {
  Write-Log "start pid=$AppPid install=$InstallDir stage=$StageDir exe=$ExePath"

  if ($AppPid -gt 0) {
    try {
      Wait-Process -Id $AppPid -Timeout 90
      Write-Log "process $AppPid exited"
    } catch {
      Write-Log "wait process skipped: $($_.Exception.Message)"
      Start-Sleep -Seconds 2
    }
  }

  $resourcesDir = Join-Path $InstallDir 'resources'
  if (-not (Test-DirWritable $resourcesDir)) {
    if (-not (Test-IsAdmin)) {
      Write-Log 'install dir not writable, elevating'
      $argList = @(
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-File', $MyInvocation.MyCommand.Path,
        '-AppPid', '0',
        '-InstallDir', $InstallDir,
        '-StageDir', $StageDir,
        '-ExePath', $ExePath
      )
      $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList -PassThru -Wait
      exit $(if ($p.ExitCode -ne $null) { $p.ExitCode } else { 1 })
    }
    throw "无法写入安装目录：$resourcesDir"
  }

  Get-ChildItem -Path $StageDir -Recurse -File | Where-Object {
    $_.Name -ne 'apply-patch.log'
  } | ForEach-Object {
    $relative = $_.FullName.Substring($StageDir.Length).TrimStart('\', '/')
    $target = Join-Path $InstallDir $relative
    $parent = Split-Path -Parent $target
    if (-not (Test-Path -LiteralPath $parent)) {
      New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    Write-Log "copy $relative"
    Copy-Item -LiteralPath $_.FullName -Destination $target -Force
  }

  Write-Log 'restart app'
  Start-Process -FilePath $ExePath
  Write-Log 'done'
  exit 0
} catch {
  Write-Log "error: $($_.Exception.Message)"
  try {
    Start-Process -FilePath $ExePath
  } catch {}
  exit 1
}

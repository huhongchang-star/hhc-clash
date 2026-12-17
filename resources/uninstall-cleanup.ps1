param(
  [string]$InstallDir = ''
)

$ErrorActionPreference = 'Continue'
$userData = Join-Path $env:APPDATA 'hhc-clash'
$dirtyPath = Join-Path $userData 'proxy.dirty'
$regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'

function Stop-HhcProcesses {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $name = $_.Name
      $path = $_.ExecutablePath
      if ($name -eq 'hhc-clash.exe') { return $true }
      if ($name -eq 'mihomo.exe' -and $path) {
        if ($InstallDir -and $path.StartsWith($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
        if ($path -like '*\hhc-clash\*') { return $true }
      }
      return $false
    } |
    ForEach-Object {
      try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
    }
}

function Restore-SystemProxy {
  $enable = 0
  $server = $null
  $override = $null
  if (Test-Path $dirtyPath) {
    try {
      $dirty = Get-Content -Raw -Path $dirtyPath | ConvertFrom-Json
      if ($dirty.previous) {
        $enable = [int]$dirty.previous.enable
        $server = [string]$dirty.previous.server
        $override = [string]$dirty.previous.override
      }
    } catch {}
  } else {
    $current = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue
    $currentServer = [string]$current.ProxyServer
    if ($current.ProxyEnable -eq 1 -and $currentServer -like '127.0.0.1:*') {
      $enable = 0
    } else {
      return
    }
  }
  New-ItemProperty -Path $regPath -Name ProxyEnable -PropertyType DWord -Value $enable -Force | Out-Null
  if ($server) {
    New-ItemProperty -Path $regPath -Name ProxyServer -PropertyType String -Value $server -Force | Out-Null
  }
  if ($override) {
    New-ItemProperty -Path $regPath -Name ProxyOverride -PropertyType String -Value $override -Force | Out-Null
  }
  $code = @'
using System;
using System.Runtime.InteropServices;
public class HhcUninstallWinINet {
  [DllImport("wininet.dll", SetLastError=true)]
  public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
}
'@
  Add-Type -TypeDefinition $code
  [void][HhcUninstallWinINet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
  [void][HhcUninstallWinINet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)
}

function Remove-AutoStart {
  $run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  foreach ($name in @('hhc-clash', 'HHC Clash', 'electron.app.hhc-clash', 'electron.app.HHC Clash')) {
    Remove-ItemProperty -Path $run -Name $name -ErrorAction SilentlyContinue
  }
}

Stop-HhcProcesses
Start-Sleep -Milliseconds 400
Restore-SystemProxy
Remove-AutoStart
if (Test-Path $dirtyPath) { Remove-Item -Force $dirtyPath -ErrorAction SilentlyContinue }
if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }

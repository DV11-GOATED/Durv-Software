<#
  Makes Durv Software your Windows shell, so this user boots straight into it instead of the normal desktop.
  Safe by design: it backs up what was there first, only touches YOUR user (HKCU), and scripts/restore-shell.ps1 undoes it.

  Usage (in PowerShell):
      .\install-shell.ps1                                   uses the installed app in %LOCALAPPDATA%\Programs
      .\install-shell.ps1 -ExePath "D:\Apps\Durv Software.exe"
  Add -Force to skip the confirmation question.
#>
param([string]$ExePath = "", [switch]$Force)
$ErrorActionPreference = 'Stop'
if (-not $ExePath) {                                     # the installer folder can be named either way
  $ExePath = "$env:LOCALAPPDATA\Programs\Durv-Software\Durv Software.exe"
  if (-not (Test-Path -LiteralPath $ExePath)) { $ExePath = "$env:LOCALAPPDATA\Programs\Durv Software\Durv Software.exe" }
}
$key    = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
$backup = Join-Path $env:APPDATA 'Durv Software\shell-backup.json'

if (-not (Test-Path -LiteralPath $ExePath)) { throw "Can't find Durv Software at: $ExePath`nInstall it first, or pass -ExePath." }
Write-Host ""
Write-Host "This will make Windows start Durv Software instead of the desktop, for the user '$env:USERNAME'." -ForegroundColor Yellow
Write-Host "  Program:  $ExePath"
Write-Host "  If it ever fails to start, the 3rd attempt boots in Safe Mode and starts the normal desktop too."
Write-Host "  Emergency exit while it runs:  Ctrl + Alt + Shift + E   (or Power > Desktop)"
Write-Host "  To undo this completely:       .\restore-shell.ps1"
Write-Host ""
if (-not $Force) { if ((Read-Host "Type YES to continue") -ne 'YES') { Write-Host "Cancelled. Nothing was changed."; exit 0 } }

# 1. back up what is there now (or the fact that there was nothing)
$current = (Get-ItemProperty -Path $key -Name Shell -ErrorAction SilentlyContinue).Shell
New-Item -ItemType Directory -Force -Path (Split-Path $backup) | Out-Null
if ($current -like '*Durv Software*') { $current = $null }   # set up by hand earlier: don't back ourselves up, or restore would bring us back
if (-not (Test-Path -LiteralPath $backup)) {            # never overwrite the first backup: that is the original setting
  @{ hadValue = ($null -ne $current); value = $current; savedAt = (Get-Date).ToString('s') } | ConvertTo-Json | Set-Content -LiteralPath $backup -Encoding UTF8
}
# 2. set it
New-ItemProperty -Path $key -Name Shell -Value ('"' + $ExePath + '"') -PropertyType String -Force | Out-Null
Write-Host "Done. Sign out and back in (or restart) to boot into Durv Software." -ForegroundColor Green
Write-Host "Backup of the previous setting: $backup"

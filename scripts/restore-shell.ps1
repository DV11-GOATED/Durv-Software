<#
  Puts the Windows shell back the way it was before install-shell.ps1 (normally: the regular desktop, explorer.exe).
  Run this BEFORE uninstalling Durv Software. If you can't get to PowerShell because Durv Software is your shell:
  press Ctrl + Alt + Shift + E, or Ctrl + Shift + Esc > File > Run new task > explorer.exe, then run this.
#>
$ErrorActionPreference = 'Stop'
$key    = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
$backup = Join-Path $env:APPDATA 'Durv Software\shell-backup.json'

$restored = $false
if (Test-Path -LiteralPath $backup) {
  $b = Get-Content -LiteralPath $backup -Raw | ConvertFrom-Json
  if ($b.hadValue -and $b.value -and $b.value -notlike '*Durv Software*') { Set-ItemProperty -Path $key -Name Shell -Value $b.value; Write-Host "Restored the previous shell: $($b.value)" }
  else                           { Remove-ItemProperty -Path $key -Name Shell -ErrorAction SilentlyContinue; Write-Host "Removed the custom shell: Windows will use its normal desktop." }
  Remove-Item -LiteralPath $backup -Force
  $restored = $true
}
if (-not $restored) {                                    # no backup (set up by hand): just remove our value
  Remove-ItemProperty -Path $key -Name Shell -ErrorAction SilentlyContinue
  Write-Host "No backup found. Removed the custom shell value, so Windows will use its normal desktop."
}
Write-Host "Sign out and back in (or restart) for it to take effect." -ForegroundColor Green

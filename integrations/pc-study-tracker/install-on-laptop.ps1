# One-line installer / updater for FitPulse Smart Python Study Tracker (Windows 10/11)
# Usage in PowerShell:
#   irm https://raw.githubusercontent.com/R1ch1131/fitness-bot/main/integrations/pc-study-tracker/install-on-laptop.ps1 | iex
$ErrorActionPreference = 'Stop'

$installDir = Join-Path $env:LOCALAPPDATA 'FitPulseStudyTracker'
$baseUrl = 'https://raw.githubusercontent.com/R1ch1131/fitness-bot/main/integrations/pc-study-tracker'
$files = @(
  'study_tracker_pc.py',
  'study-tracker-config.example.json',
  'start-tracker.vbs',
  'setup-and-start.ps1',
  'setup-and-start.bat'
)

Write-Host ""
Write-Host "=== Installing FitPulse Study Tracker to $installDir ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Path $installDir -Force | Out-Null

$wc = [System.Net.WebClient]::new()
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
try {
  foreach ($f in $files) {
    $src = "$baseUrl/$f`?t=$ts"
    $dst = Join-Path $installDir $f
    Write-Host "Downloading $f ..." -ForegroundColor DarkGray
    $wc.DownloadFile($src, $dst)
  }
} finally {
  $wc.Dispose()
}

Write-Host "Files downloaded. Starting setup..." -ForegroundColor Green
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $installDir 'setup-and-start.ps1')

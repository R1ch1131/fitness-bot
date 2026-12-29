$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfgPath = Join-Path $dir 'study-tracker-config.json'
$examplePath = Join-Path $dir 'study-tracker-config.example.json'
$vbsPath = Join-Path $dir 'start-tracker.vbs'

function Find-RealPythonW {
  $vers = @('315','314','313','312','311','310','39')
  foreach ($v in $vers) {
    $candidates = @(
      (Join-Path $env:LOCALAPPDATA "Programs\Python\Python$v\pythonw.exe"),
      (Join-Path $env:ProgramFiles "Python$v\pythonw.exe"),
      "C:\Python$v\pythonw.exe"
    )
    foreach ($c in $candidates) {
      if (Test-Path $c) { return $c }
    }
  }
  if (Test-Path 'C:\Windows\pyw.exe') { return 'C:\Windows\pyw.exe' }
  $cmd = Get-Command pythonw.exe -ErrorAction SilentlyContinue | Where-Object { $_.Source -notlike '*WindowsApps*' } | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  return $null
}

Write-Host ""
Write-Host "=== FitPulse Smart Python Study Tracker ===" -ForegroundColor Green

$pyw = Find-RealPythonW
if (-not $pyw) {
  Write-Host "ERROR: Python 3 (pythonw.exe) not found. Install Python from python.org first." -ForegroundColor Red
  exit 1
}
Write-Host "Python found: $pyw" -ForegroundColor DarkGray

$cfg = $null
if (Test-Path $cfgPath) {
  try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
}
if (-not $cfg) {
  $cfg = Get-Content $examplePath -Raw -Encoding UTF8 | ConvertFrom-Json
}

$changed = $false
$hasToken = ($cfg.api_token -and $cfg.api_token -notmatch 'HEALTH_IMPORT_TOKEN' -and $cfg.api_token.Length -ge 16)
if (-not $hasToken) {
  Write-Host "Paste your HEALTH_IMPORT_TOKEN (same key as in FitPulse iPhone app):" -ForegroundColor Cyan
  $tok = (Read-Host "HEALTH_IMPORT_TOKEN").Trim()
  if (-not $tok -or $tok.Length -lt 16) {
    Write-Host "Token is empty or too short. Please retry." -ForegroundColor Red
    exit 1
  }
  $cfg.api_token = $tok
  $changed = $true
} else {
  Write-Host "API token already configured in study-tracker-config.json" -ForegroundColor DarkGray
}

$hasDevice = ($cfg.PSObject.Properties.Name -contains 'device_name') -and $cfg.device_name -and $cfg.device_name.Trim().Length -gt 0
if (-not $hasDevice) {
  $defaultName = $env:COMPUTERNAME
  Write-Host "Device label for FitPulse (e.g. PC or Laptop; press Enter for '$defaultName'):" -ForegroundColor Cyan
  $dev = (Read-Host "Device name").Trim()
  if (-not $dev) { $dev = $defaultName }
  if ($cfg.PSObject.Properties.Name -contains 'device_name') {
    $cfg.device_name = $dev
  } else {
    $cfg | Add-Member -NotePropertyName 'device_name' -NotePropertyValue $dev
  }
  $changed = $true
}

if ($changed -or -not (Test-Path $cfgPath)) {
  $jsonText = $cfg | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($cfgPath, $jsonText, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Saved config to $cfgPath" -ForegroundColor Green
}

# Register Windows autostart (hidden background launch via wscript.exe)
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
Set-ItemProperty -Path $runKey -Name "FitPulse_StudyTracker" -Value "wscript.exe `"$vbsPath`""
Write-Host "Windows autostart registered (FitPulse_StudyTracker)" -ForegroundColor Green

# Restart background tracker cleanly
Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe' OR Name='pyw.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Process wscript.exe -ArgumentList "`"$vbsPath`""
Start-Sleep -Seconds 2

$running = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe' OR Name='pyw.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' }

if ($running) {
  Write-Host "Tracker is running in background! PID: $($running[0].ProcessId) | Device: $($cfg.device_name)" -ForegroundColor Green
  Write-Host "Tracks VS Code, PyCharm, IDLE, Python terminals, and Python browser tabs with smart AFK rollback." -ForegroundColor Cyan
} else {
  Write-Host "Could not verify running process - check tracker.log in $dir" -ForegroundColor Yellow
}

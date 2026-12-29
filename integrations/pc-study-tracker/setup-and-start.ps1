$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfgPath = Join-Path $dir 'study-tracker-config.json'
$examplePath = Join-Path $dir 'study-tracker-config.example.json'
$vbsPath = Join-Path $dir 'start-tracker.vbs'

Write-Host "`n=== FitPulse PC Study Tracker (Python) ===" -ForegroundColor Green

$cfg = $null
if (Test-Path $cfgPath) {
  try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
}
if (-not $cfg) {
  $cfg = Get-Content $examplePath -Raw -Encoding UTF8 | ConvertFrom-Json
}

$hasToken = ($cfg.api_token -and $cfg.api_token -notmatch 'ВСТАВЬ_СЮДА' -and $cfg.api_token.Length -ge 16)
if (-not $hasToken) {
  Write-Host "Вставь свой HEALTH_IMPORT_TOKEN (тот же ключ, что в FitPulse на iPhone и расширении):" -ForegroundColor Cyan
  $tok = (Read-Host "HEALTH_IMPORT_TOKEN").Trim()
  if (-not $tok -or $tok.Length -lt 16) {
    Write-Host "Ключ пустой или слишком короткий. Повтори запуск." -ForegroundColor Red
    exit 1
  }
  $cfg.api_token = $tok
  $jsonText = $cfg | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($cfgPath, $jsonText, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Ключ сохранён в study-tracker-config.json" -ForegroundColor Green
} else {
  Write-Host "Ключ уже настроен в study-tracker-config.json" -ForegroundColor DarkGray
}

# Register Windows autostart (hidden background launch via wscript.exe)
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
Set-ItemProperty -Path $runKey -Name "FitPulse_StudyTracker" -Value "wscript.exe `"$vbsPath`""
Write-Host "Автозапуск Windows настроен (FitPulse_StudyTracker)" -ForegroundColor Green

# Restart background tracker cleanly
Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Process wscript.exe -ArgumentList "`"$vbsPath`""
Start-Sleep -Seconds 2

$running = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' }

if ($running) {
  Write-Host "Трекер успешно запущен в фоне (PID: $($running[0].ProcessId))!" -ForegroundColor Green
  Write-Host "Он автоматически считает VS Code, PyCharm, IDLE и вкладки браузера с Python." -ForegroundColor Cyan
} else {
  Write-Host "Не удалось найти процесс трекера — проверь tracker.log в этой папке." -ForegroundColor Yellow
}

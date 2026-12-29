$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfgPath = Join-Path $dir 'study-tracker-config.json'
$examplePath = Join-Path $dir 'study-tracker-config.example.json'
$vbsPath = Join-Path $dir 'start-tracker.vbs'
$pyPathFile = Join-Path $dir 'python-path.txt'

function Resolve-PythonExecutable([string]$exePath) {
  if (-not $exePath -or -not (Test-Path $exePath)) { return $null }
  $parent = Split-Path -Parent $exePath
  $pyw = Join-Path $parent 'pythonw.exe'
  if (Test-Path $pyw) { return $pyw }
  return $exePath
}

function Try-ProbeCommand([string]$cmd, [string[]]$argsList) {
  try {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { return $null }
    $out = & $cmd @argsList 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) {
      $line = ($out | Select-Object -Last 1).ToString().Trim()
      if ($line -and (Test-Path $line)) {
        return (Resolve-PythonExecutable $line)
      }
    }
  } catch { }
  return $null
}

function Find-AnyPython {
  # 1. Ask live Python launchers / PATH commands (handles python.org, Store Python, pymanager, conda, custom drives)
  $probes = @(
    @{ cmd = 'py'; args = @('-3', '-c', 'import sys; print(sys.executable)') },
    @{ cmd = 'python'; args = @('-c', 'import sys; print(sys.executable)') },
    @{ cmd = 'python3'; args = @('-c', 'import sys; print(sys.executable)') }
  )
  foreach ($p in $probes) {
    $found = Try-ProbeCommand $p.cmd $p.args
    if ($found) { return $found }
  }

  # 2. Check Windows Registry (PEP 514: PythonCore + pymanager installs)
  $regRoots = @(
    'HKCU:\Software\Python\PythonCore',
    'HKLM:\Software\Python\PythonCore',
    'HKLM:\Software\WOW6432Node\Python\PythonCore'
  )
  foreach ($root in $regRoots) {
    if (Test-Path $root) {
      $subkeys = Get-ChildItem $root -ErrorAction SilentlyContinue | Sort-Object Name -Descending
      foreach ($sk in $subkeys) {
        $ip = Join-Path $sk.PSPath 'InstallPath'
        if (Test-Path $ip) {
          $props = Get-ItemProperty $ip -ErrorAction SilentlyContinue
          if ($props.WindowedExecutablePath -and (Test-Path $props.WindowedExecutablePath)) {
            return $props.WindowedExecutablePath
          }
          if ($props.ExecutablePath -and (Test-Path $props.ExecutablePath)) {
            return (Resolve-PythonExecutable $props.ExecutablePath)
          }
          if ($props.'(default)') {
            $cand = Join-Path $props.'(default)' 'python.exe'
            $res = Resolve-PythonExecutable $cand
            if ($res) { return $res }
          }
        }
      }
    }
  }

  # 3. Scan standard directories (python.org, new Python Install Manager, conda, custom C:\Python*)
  $scanGlobs = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python*\pythonw.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Python\Launcher\pyw.exe'),
    (Join-Path $env:LOCALAPPDATA 'Python\*\pythonw.exe'),
    (Join-Path $env:LOCALAPPDATA 'Python\*\python.exe'),
    (Join-Path $env:APPDATA 'uv\python\*\pythonw.exe'),
    (Join-Path $env:USERPROFILE 'scoop\apps\python\current\pythonw.exe'),
    (Join-Path $env:ProgramFiles 'Python*\pythonw.exe'),
    'C:\Python*\pythonw.exe',
    (Join-Path $env:USERPROFILE 'anaconda3\pythonw.exe'),
    (Join-Path $env:USERPROFILE 'miniconda3\pythonw.exe'),
    (Join-Path $env:LOCALAPPDATA 'anaconda3\pythonw.exe'),
    (Join-Path $env:LOCALAPPDATA 'miniconda3\pythonw.exe'),
    'C:\ProgramData\anaconda3\pythonw.exe',
    'C:\ProgramData\miniconda3\pythonw.exe'
  )
  foreach ($glob in $scanGlobs) {
    $hit = Get-Item $glob -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if ($hit) { return (Resolve-PythonExecutable $hit.FullName) }
  }

  if (Test-Path 'C:\Windows\pyw.exe') { return 'C:\Windows\pyw.exe' }
  return $null
}

Write-Host ""
Write-Host "=== FitPulse Smart Python Study Tracker ===" -ForegroundColor Green

$pyw = Find-AnyPython
if (-not $pyw) {
  Write-Host "ERROR: Python 3 was not found automatically." -ForegroundColor Red
  Write-Host "If Python is installed in a custom folder, paste full path to python.exe or pythonw.exe (or press Enter to exit):" -ForegroundColor Yellow
  $manualPy = (Read-Host "Python path").Trim().Trim('"')
  if ($manualPy -and (Test-Path $manualPy)) {
    $pyw = Resolve-PythonExecutable $manualPy
  }
}
if (-not $pyw) {
  Write-Host "Tip: install Python quickly via: winget install Python.Python.3.13" -ForegroundColor Cyan
  exit 1
}

[System.IO.File]::WriteAllText($pyPathFile, $pyw, [System.Text.UTF8Encoding]::new($false))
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
Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe' OR Name='pyw.exe' OR Name='python3.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Process wscript.exe -ArgumentList "`"$vbsPath`""
Start-Sleep -Seconds 2

$running = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe' OR Name='pyw.exe' OR Name='python3.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*study_tracker_pc.py*' }

if ($running) {
  Write-Host "Tracker is running in background! PID: $($running[0].ProcessId) | Device: $($cfg.device_name)" -ForegroundColor Green
  Write-Host "Tracks VS Code, PyCharm, IDLE, Python terminals, and Python browser tabs with smart AFK rollback." -ForegroundColor Cyan
} else {
  Write-Host "Could not verify running process - check tracker.log in $dir" -ForegroundColor Yellow
}

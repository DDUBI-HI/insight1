# AI 사무실 켜기 — 이미 켜져 있으면 화면만 엽니다.
param([switch]$NoBrowser)
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Test-Cmd 'node')) { Write-Bad 'Node.js 가 없습니다. SETUP-AI-OFFICE.bat 을 먼저 실행하세요.'; exit 1 }
$port = Get-Port
# 예전 상태로 켜져 있으면(새 기능을 받은 뒤 다시 안 켬) 하던 일이 없을 때 다시 켠다
try { $h = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 3 } catch { $h = $null }
if ($h -and $h.app -eq 'ai-office' -and $h.restartNeeded) {
  if ($h.busy) { Write-Warn2 '새 기능이 있지만 지금 작업 중이라 그대로 둡니다. 작업이 끝나면 RESTART-AI-OFFICE.bat 을 실행하세요.' }
  else { Write-Warn2 '새 기능을 반영하려고 AI 사무실을 다시 켭니다'; & (Join-Path $PSScriptRoot 'stop.ps1') }
}
if (-not (Test-Health $port)) {
  $logDir = Join-Path (Get-DataDir) 'logs'
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $server = Join-Path $Script:AppRoot 'bridge\server.mjs'
  Start-Process -FilePath 'node' -ArgumentList "`"$server`"" -WorkingDirectory $Script:AppRoot -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDir 'bridge.log') -RedirectStandardError (Join-Path $logDir 'bridge-error.log')
  $ok = $false
  for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; if (Test-Health $port) { $ok = $true; break } }
  if (-not $ok) { Write-Bad "AI 사무실을 켜지 못했습니다. 기록: $logDir\bridge-error.log"; exit 1 }
  Write-Ok "AI 사무실을 켰습니다 (http://127.0.0.1:$port/)"
} else { Write-Ok 'AI 사무실이 이미 켜져 있습니다' }
if (-not $NoBrowser) {
  Start-Process "http://127.0.0.1:$port/"
  Start-Process "http://127.0.0.1:$port/control.html"
}

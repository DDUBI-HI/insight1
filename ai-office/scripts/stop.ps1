# AI 사무실 끄기 (진행 중인 작업이 있으면 중단됩니다)
# 1) 기록된 번호(run\bridge.pid)로 끄고, 2) 그래도 주소(포트)를 쥐고 있는 node 가 있으면 그것도 끈다.
. (Join-Path $PSScriptRoot 'common.ps1')
$port = Get-Port
$pidFile = Join-Path (Get-DataDir) 'run\bridge.pid'
$stopped = $false
if (Test-Path $pidFile) {
  try {
    $info = [System.IO.File]::ReadAllText($pidFile) | ConvertFrom-Json
    $p = Get-Process -Id $info.pid -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $info.pid -Force; $stopped = $true }
  } catch { }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
if (Test-Health $port) {
  # 번호 기록이 없거나 틀린 경우: 이 포트를 쓰는 node 를 찾아 끈다(다른 프로그램은 건드리지 않음)
  $owners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($o in $owners) {
    $p = Get-Process -Id $o -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $o -Force; $stopped = $true }
  }
}
for ($i = 0; $i -lt 10 -and (Test-Health $port); $i++) { Start-Sleep -Milliseconds 500 }
if (Test-Health $port) { Write-Bad "끄지 못했습니다. 작업 관리자에서 'Node.js' 를 끝내거나 PC 를 다시 시작하세요."; exit 1 }
if ($stopped) { Write-Ok 'AI 사무실을 껐습니다' } else { Write-Warn2 '켜져 있지 않습니다' }

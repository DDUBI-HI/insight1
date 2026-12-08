# 밖에서 보기 (Tailscale) — 초대한 사람만, 3D 사무실을 '보기만' 하게 연다. 승인·업무 요청은 사무실 PC 에서만.
#   REMOTE-VIEW.bat       켜기
#   REMOTE-VIEW-OFF.bat   끄기
param([switch]$Off)
. (Join-Path $PSScriptRoot 'common.ps1')
$ErrorActionPreference = 'Continue'
$port = Get-Port
$ruleName = 'AI-OFFICE remote view (Tailscale)'
$setConfig = Join-Path $Script:AppRoot 'bridge\set-config.mjs'

function Invoke-Admin([string]$command) {
  try {
    Start-Process -FilePath 'powershell' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $command)
    return $true
  } catch { return $false }
}

function Restart-Office {
  & (Join-Path $PSScriptRoot 'stop.ps1')
  Start-Sleep -Seconds 1
  & (Join-Path $PSScriptRoot 'start.ps1') -NoBrowser
}

if ($Off) {
  Write-Step '밖에서 보기 끄기'
  & node $setConfig --remote-off
  if (Invoke-Admin "Remove-NetFirewallRule -DisplayName '$ruleName' -ErrorAction SilentlyContinue") { Write-Ok '방화벽 허용 규칙을 지웠습니다' } else { Write-Warn2 '방화벽 규칙을 지우지 못했습니다(관리자 승인 거절). Windows 방화벽에서 직접 지울 수 있습니다.' }
  Restart-Office
  exit 0
}

Write-Step '1/5 Tailscale 확인'
$ts = $null
$cmd = Get-Command tailscale -ErrorAction SilentlyContinue
if ($cmd) { $ts = $cmd.Source } elseif (Test-Path 'C:\Program Files\Tailscale\tailscale.exe') { $ts = 'C:\Program Files\Tailscale\tailscale.exe' }
if (-not $ts) {
  Write-Warn2 'Tailscale 이 없습니다.'
  if ((Test-Cmd 'winget') -and (Ask-YesNo 'Tailscale(무료)을 설치할까요?' $true)) {
    & winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements
    Write-Host ''
    Write-Host '  설치가 끝나면 작업 표시줄의 Tailscale 아이콘 → Log in 으로 로그인한 뒤, REMOTE-VIEW.bat 을 다시 실행하세요.' -ForegroundColor Cyan
  } else { Write-Host '  https://tailscale.com/download 에서 Windows 용을 설치·로그인한 뒤 다시 실행하세요.' }
  exit 1
}
Write-Ok "Tailscale: $ts"

Write-Step '2/5 Tailscale 주소 확인'
$ip = (& $ts ip -4 2>$null | Select-Object -First 1)
if (-not $ip -or $ip -notmatch '^100\.') {
  Write-Warn2 'Tailscale 에 로그인되어 있지 않습니다. 브라우저 로그인 창을 엽니다.'
  & $ts up
  $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
}
if (-not $ip -or $ip -notmatch '^100\.') { Write-Bad 'Tailscale 주소를 받지 못했습니다. 작업 표시줄 Tailscale 아이콘에서 로그인 상태를 확인하세요.'; exit 1 }
$ip = $ip.Trim()
$hosts = @()
try {
  $st = (& $ts status --json | Out-String) | ConvertFrom-Json
  $dns = ([string]$st.Self.DNSName).TrimEnd('.').ToLower()
  if ($dns) { $hosts += ($dns -split '\.')[0]; $hosts += $dns }
} catch { }
Write-Ok "Tailscale 주소 $ip  이름 $($hosts -join ', ')"

Write-Step '3/5 AI 사무실 설정(보기 전용 주소 추가)'
& node $setConfig --remote-on --bind $ip --hosts ($hosts -join ',')
if ($LASTEXITCODE -ne 0) { Write-Bad '설정을 바꾸지 못했습니다'; exit 1 }

Write-Step '4/5 Windows 방화벽 — Tailscale 주소(100.64.0.0/10)에서 오는 접속만 허용 (관리자 승인 창이 뜹니다)'
$fw = "Remove-NetFirewallRule -DisplayName '$ruleName' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName '$ruleName' -Direction Inbound -Protocol TCP -LocalPort $port -LocalAddress $ip -RemoteAddress 100.64.0.0/10 -Action Allow -Profile Any | Out-Null"
if (Invoke-Admin $fw) { Write-Ok '방화벽 허용 규칙을 만들었습니다' } else { Write-Warn2 '관리자 승인이 거절되어 방화벽 규칙을 못 만들었습니다. 접속이 안 되면 다시 실행해 승인해 주세요.' }

Write-Step '5/5 AI 사무실 다시 켜기'
Restart-Office

$name = $ip
if ($hosts.Count) { $name = $hosts[0] }
Write-Host ''
Write-Host "밖에서 보는 주소(보기 전용):  http://${name}:$port/" -ForegroundColor Green
Write-Host '  - 보는 사람도 Tailscale 앱을 깔고, 내가 이 PC 를 공유해 줘야 열립니다(사용 설명서 3-3).'
Write-Host '  - 밖에서는 3D 사무실만 보입니다. 승인·업무 요청은 이 PC 의 업무 패널에서 하세요.'
Write-Host '  - 끄기: REMOTE-VIEW-OFF.bat'

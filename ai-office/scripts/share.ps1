# 사무실 사람들과 함께 쓰기 — 사무실 와이파이(그리고 원하면 Tailscale 로 밖에서도)로 업무 패널·3D 사무실을 연다.
# 들어오는 사람은 모두 로그인해야 한다(계정은 이 PC 의 업무 패널 → 사람 관리).
#   SHARE-OFFICE.bat       켜기
#   SHARE-OFFICE-OFF.bat   끄기(이 PC 에서만 사용)
param([switch]$Off)
. (Join-Path $PSScriptRoot 'common.ps1')
$ErrorActionPreference = 'Continue'
$port = Get-Port
$ruleName = 'AI-OFFICE share'
$oldRule = 'AI-OFFICE remote view (Tailscale)'
$setConfig = Join-Path $Script:AppRoot 'bridge\set-config.mjs'

function Invoke-Admin([string]$command) {
  try { Start-Process -FilePath 'powershell' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-Command', $command); return $true } catch { return $false }
}
function Restart-Office {
  & (Join-Path $PSScriptRoot 'stop.ps1')
  Start-Sleep -Seconds 1
  & (Join-Path $PSScriptRoot 'start.ps1') -NoBrowser
}

if ($Off) {
  Write-Step '사무실 공유 끄기'
  & node $setConfig --share-off
  if (Invoke-Admin "Remove-NetFirewallRule -DisplayName '$ruleName' -ErrorAction SilentlyContinue; Remove-NetFirewallRule -DisplayName '$oldRule' -ErrorAction SilentlyContinue") { Write-Ok '방화벽 허용 규칙을 지웠습니다' } else { Write-Warn2 '방화벽 규칙을 지우지 못했습니다(관리자 승인 거절)' }
  Restart-Office
  exit 0
}

Write-Step '1/5 사무실 와이파이(유선) 주소 찾기'
$lan = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
  $_.IPAddress -notmatch '^(127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)' -and
  $_.InterfaceAlias -notmatch 'vEthernet|WSL|Docker|Loopback|Tailscale|VirtualBox|VMware' -and
  ($_.PrefixOrigin -eq 'Dhcp' -or $_.PrefixOrigin -eq 'Manual') } | ForEach-Object { $_.IPAddress })
if ($lan.Count) { Write-Ok "사무실 네트워크 주소: $($lan -join ', ')" } else { Write-Warn2 '사무실 네트워크 주소를 찾지 못했습니다(와이파이·랜선 연결 확인)' }

Write-Step '2/5 밖에서도 쓰기(Tailscale)'
$tsIp = $null; $hosts = @($env:COMPUTERNAME.ToLower())
$ts = $null
$cmd = Get-Command tailscale -ErrorAction SilentlyContinue
if ($cmd) { $ts = $cmd.Source } elseif (Test-Path 'C:\Program Files\Tailscale\tailscale.exe') { $ts = 'C:\Program Files\Tailscale\tailscale.exe' }
if ($ts) {
  $tsIp = (& $ts ip -4 2>$null | Select-Object -First 1)
  if ($tsIp -and $tsIp -match '^100\.') {
    $tsIp = $tsIp.Trim()
    try { $st = (& $ts status --json | Out-String) | ConvertFrom-Json; $dns = ([string]$st.Self.DNSName).TrimEnd('.').ToLower(); if ($dns) { $hosts += ($dns -split '\.')[0]; $hosts += $dns } } catch { }
    Write-Ok "Tailscale 주소: $tsIp"
  } else { $tsIp = $null; Write-Warn2 'Tailscale 이 로그인되어 있지 않습니다 — 밖에서 쓰려면 작업 표시줄 Tailscale 아이콘에서 로그인 후 다시 실행하세요' }
} else {
  Write-Warn2 'Tailscale 이 없습니다(밖에서 쓰지 않으면 괜찮습니다).'
  if ((Test-Cmd 'winget') -and (Ask-YesNo '밖에서도 쓰도록 Tailscale(무료, 3명까지)을 설치할까요?' $false)) {
    & winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements
    Write-Host '  설치 뒤 작업 표시줄 Tailscale 아이콘 → Log in, 그리고 SHARE-OFFICE.bat 을 다시 실행하세요.' -ForegroundColor Cyan
  }
}
$binds = @($lan) + @($tsIp) | Where-Object { $_ } | Select-Object -Unique
if (-not $binds.Count) { Write-Bad '공유할 주소가 없습니다'; exit 1 }

Write-Step '3/5 AI 사무실 설정'
& node $setConfig --share-on --binds ($binds -join ',') --hosts (($hosts | Select-Object -Unique) -join ',')
if ($LASTEXITCODE -ne 0) { Write-Bad '설정을 바꾸지 못했습니다'; exit 1 }

Write-Step '4/5 Windows 방화벽 — 같은 네트워크·Tailscale 에서 오는 접속만 허용 (관리자 승인 창이 뜹니다)'
$local = ($binds | ForEach-Object { "'$_'" }) -join ','
$fw = "Remove-NetFirewallRule -DisplayName '$ruleName' -ErrorAction SilentlyContinue; Remove-NetFirewallRule -DisplayName '$oldRule' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName '$ruleName' -Direction Inbound -Protocol TCP -LocalPort $port -LocalAddress $local -RemoteAddress LocalSubnet,100.64.0.0/10 -Action Allow -Profile Any | Out-Null"
if (Invoke-Admin $fw) { Write-Ok '방화벽 허용 규칙을 만들었습니다' } else { Write-Warn2 '관리자 승인이 거절되어 방화벽 규칙을 못 만들었습니다. 다른 PC 에서 안 열리면 다시 실행해 승인해 주세요.' }

Write-Step '5/5 AI 사무실 다시 켜기'
Restart-Office

Write-Host ''
Write-Host '사무실 사람들 접속 주소(로그인 필요):' -ForegroundColor Green
foreach ($b in $binds) { Write-Host "  http://${b}:$port/control.html" -ForegroundColor Green }
Write-Host ''
Write-Host '다음 할 일:'
Write-Host "  1. 이 PC 의 업무 패널(http://127.0.0.1:$port/control.html) 에서 '사람 관리' 탭을 열고 계정을 만듭니다."
Write-Host '  2. 나온 임시 비밀번호와 위 주소를 본인에게 전합니다(첫 로그인 뒤 비밀번호 변경).'
Write-Host '  3. 와이파이 주소는 공유기에 따라 바뀔 수 있습니다. 바뀌면 이 파일을 다시 실행하세요.'
Write-Host '  끄기: SHARE-OFFICE-OFF.bat'

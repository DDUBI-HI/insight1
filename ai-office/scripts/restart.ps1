# AI 사무실 다시 켜기 — 새 기능을 받은 뒤(git pull) 이것만 실행하면 됩니다.
param([switch]$NoBrowser)
. (Join-Path $PSScriptRoot 'common.ps1')
& (Join-Path $PSScriptRoot 'stop.ps1')
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit 1 }
& (Join-Path $PSScriptRoot 'start.ps1') -NoBrowser:$NoBrowser

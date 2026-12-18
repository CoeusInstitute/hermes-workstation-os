# Restarts the development copy of Hermes Workstation OS (never the packaged app the user has open).
# It opens two debugging ports (9333 for the window, 9229 for main), which any local process can use: stop the copy when
# probing ends.   -Stop   only stop it, and say whether the ports are closed
param([switch]$Stop)
$repo = Split-Path $PSScriptRoot -Parent
$electron = Join-Path $repo 'node_modules\electron\dist\electron.exe'
function Dev { @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -eq $electron -and $_.CommandLine -notmatch '--type=' }) }
function Listening([int]$port) { try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $c.Close(); $true } catch { $false } }

Dev | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
for ($i = 0; $i -lt 20 -and (Dev).Count; $i++) { Start-Sleep -Milliseconds 500 }  # its single-instance lock must be gone before the next start
$devBridge = Join-Path $env:APPDATA 'hermes-workstation-os-dev\tabs-bridge.json'
if (Test-Path $devBridge) { Remove-Item $devBridge -Force -ErrorAction SilentlyContinue }
if ($Stop) {
  for ($i = 0; $i -lt 10 -and ((Listening 9333) -or (Listening 9229)); $i++) { Start-Sleep -Milliseconds 500 }  # a port outlives its process for a moment
  Write-Output ('DEV STOPPED. Port 9333 ' + $(if (Listening 9333) { 'STILL OPEN' } else { 'closed' }) + ', port 9229 ' + $(if (Listening 9229) { 'STILL OPEN' } else { 'closed' }) + '.')
  exit 0
}
if ((Listening 9333) -or (Listening 9229)) { Write-Output 'DEV NOT STARTED: port 9333 or 9229 is held by another program, so the copy could not be driven.'; exit 1 }
Start-Process -FilePath $electron -ArgumentList '.', '--remote-debugging-port=9333', '--inspect=9229' -WorkingDirectory $repo
for ($i = 0; $i -lt 40 -and -not (Listening 9333); $i++) { Start-Sleep -Milliseconds 500 }
Write-Output $(if (Listening 9333) { 'DEV STARTED with debugging ports 9333 and 9229 open. Stop it when probing ends: scripts\dev-restart.ps1 -Stop' } else { 'DEV FAILED: the window did not open its debugging port within 20 s.' })

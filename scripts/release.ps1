# Rebuilds the packaged app that the taskbar pin starts.
# The new build is made beside the running one (release-next) and swapped in only when it is complete, so a failed build
# leaves the working app untouched. The build it replaces is kept as release\win-unpacked.prev until the next release, and
# is put back if the new one does not start. Sessions live in the Hermes gateway: closing the window loses no conversation
# and a running turn keeps running. Unsaved edits in a file tab are NOT in the gateway, so the app is never force-closed
# while it asks about them unless -Force is given.
#   -Force   close the app even when it does not close by itself (unsaved edits are lost)
#   -Verify  when the app was not running, start the new build once to prove it starts, then close it again
param([switch]$Force, [switch]$Verify)
$leftOpen = $false
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$release = Join-Path $repo 'release'
$live = Join-Path $release 'win-unpacked'
$prev = Join-Path $release 'win-unpacked.prev'
$failed = Join-Path $release 'win-unpacked.failed'
$next = Join-Path $repo 'release-next'
$exe = Join-Path $live 'Hermes Workstation.exe'
$data = if ($env:HERMES_WORKSTATION_DATA_DIR) {
  if ($env:HERMES_WORKSTATION_DATA_DIR.Trim() -notmatch '^[a-zA-Z]:[\\/]') { throw 'Use an absolute local OS data directory.' }
  $env:HERMES_WORKSTATION_DATA_DIR.Trim()
} else { Join-Path $env:APPDATA 'hermes-workstation-os' }
$bridge = Join-Path $data 'tabs-bridge.json'

# Match only processes started from THIS repository's packaged exe so sibling Workstation builds are never disturbed.
function App {
  @(Get-CimInstance Win32_Process -Filter "Name='Hermes Workstation.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $exe } |
    ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
}
function Kill-App { App | ForEach-Object { cmd /c "taskkill /PID $($_.Id) /T /F >nul 2>&1" }; Start-Sleep -Milliseconds 800 }  # the tree, so a terminal tab's console host does not keep files locked
function Start-App { Start-Process -FilePath $exe -WorkingDirectory $live }  # retain selected profile and vault overrides
# The Workstation window itself, by its exact title. CloseMainWindow takes whichever of the app's windows is in front, which may be a
# browser window or a popup in a window of its own: that one closed, the app stayed, and the release waited for nothing.
Add-Type -Namespace Hw -Name Win -UsingNamespace System.Text -MemberDefinition @'
public delegate bool Each(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(Each e, IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
public static IntPtr Find(uint[] pids, string title) {
  IntPtr found = IntPtr.Zero;
  EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var s = new StringBuilder(200); if (Array.IndexOf(pids, p) >= 0 && GetWindowTextW(h, s, 200) > 0 && s.ToString() == title) { found = h; return false; } return true; }, IntPtr.Zero);
  return found;
}
'@
function App-Window { $ids = [uint32[]]@(App | ForEach-Object { $_.Id }); if ($ids.Count) { [Hw.Win]::Find($ids, 'Hermes Workstation') } else { [IntPtr]::Zero } }
function Close-App { $h = App-Window; if ($h -ne [IntPtr]::Zero) { [void][Hw.Win]::PostMessageW($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) } }  # WM_CLOSE, as its close button
function Retry([scriptblock]$step) { for ($i = 0; $i -lt 6; $i++) { try { & $step; return $true } catch { Start-Sleep -Seconds 1 } }; return $false }
# The app writes its tab-bridge file at start with its own pid: a fresh one whose process lives proves the window came up.
function Came-Up([datetime]$since) {
  for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      if ((Test-Path $bridge) -and (Get-Item $bridge).LastWriteTime -ge $since.AddSeconds(-2)) {
        $b = Get-Content $bridge -Raw | ConvertFrom-Json
        if (App | Where-Object { $_.Id -eq $b.pid }) { return $true }
      }
    } catch { }
  }
  return $false
}

# 1. Build beside the running app. Nothing of the live build is touched until this has succeeded.
Push-Location $repo
try {
  $out = cmd /c "npx tsc --noEmit 2>&1"
  if ($LASTEXITCODE -ne 0) { $out | Select-Object -Last 40; Write-Output 'RELEASE FAILED: the type check failed. Nothing was changed and the app was not closed.'; exit 1 }
  if (Test-Path $next) { Remove-Item $next -Recurse -Force }
  $out = cmd /c "npx electron-vite build 2>&1 && npx electron-builder --win dir --config.directories.output=release-next 2>&1"
  $built = $LASTEXITCODE -eq 0
} finally { Pop-Location }
$nextDir = Join-Path $next 'win-unpacked'
$nextExe = Join-Path $nextDir 'Hermes Workstation.exe'
$nextAsar = Join-Path $nextDir 'resources\app.asar'
if (-not $built -or -not (Test-Path $nextExe) -or -not (Test-Path $nextAsar) -or (Get-Item $nextAsar).Length -lt 1MB) {
  $out | Select-Object -Last 40
  Write-Output 'RELEASE FAILED: the build did not finish. Nothing was changed and the app was not closed.'
  exit 1
}

# A fresh clone has no ignored release directory. Fail before closing any running build.
[void][IO.Directory]::CreateDirectory($release)
$hadPrevious = Test-Path -LiteralPath $live

# 2. Close the running app the normal way (that saves the window position and ends its terminals).
$wasOpen = (App).Count -gt 0
Close-App
for ($i = 0; $i -lt 20 -and (App).Count; $i++) { Start-Sleep -Milliseconds 500 }
if ((App).Count) {
  if (-not $Force) { Write-Output 'RELEASE WAITING: the app did not close, most likely because it asks about unsaved edits in a file tab. Answer it, then run the release again (or pass -Force to close it anyway).'; exit 2 }
  Kill-App
}

# 3. Swap. A step that fails puts the old build back.
$swapped = $true
if ($hadPrevious) {
  $swapped = (Retry { if (Test-Path $prev) { Remove-Item $prev -Recurse -Force } }) -and (Retry { Rename-Item $live 'win-unpacked.prev' })
}
if ($swapped) { $swapped = Retry { Move-Item -LiteralPath $nextDir -Destination $live } }
if (-not $swapped) {
  if ($hadPrevious -and -not (Test-Path $live) -and (Test-Path $prev)) { [void](Retry { Rename-Item $prev 'win-unpacked' }) }
  if ($wasOpen -and (Test-Path $exe)) { Start-App }
  Write-Output "RELEASE FAILED: could not place release-next. Check permissions and locks. Previous deployment existed: $hadPrevious. Executable present now: $(Test-Path $exe)."
  exit 1
}
Remove-Item $next -Recurse -Force -ErrorAction SilentlyContinue

# 4. Start it and prove it came up; put the old build back if it did not.
if ($wasOpen -or $Verify) {
  $since = Get-Date
  Start-App
  if (-not (Came-Up $since)) {
    Kill-App
    if (Test-Path $failed) { Remove-Item $failed -Recurse -Force -ErrorAction SilentlyContinue }
    $moved = Retry { Rename-Item $live 'win-unpacked.failed' }
    if (-not $hadPrevious) {
      Write-Output "RELEASE FAILED: first startup did not verify. No previous deployment. Moved to win-unpacked.failed: $moved."
      exit 1
    }
    $back = $moved -and (Test-Path $prev) -and (Retry { Rename-Item $prev 'win-unpacked' })
    if ($back -and $wasOpen) { Start-App }
    Write-Output ('RELEASE ROLLED BACK: the new build did not start within 60 s. ' + $(if ($back) { 'The previous build is in place again; the new one is kept in release\win-unpacked.failed.' } else { 'The previous build could NOT be put back: look at the release folder.' }))
    exit 1
  }
  if (-not $wasOpen) {
    # The window's handle exists a moment after the bridge file: wait for it, close the normal way, and say so if it stayed.
    for ($i = 0; $i -lt 30 -and (App-Window) -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 500 }
    Close-App
    for ($i = 0; $i -lt 30 -and (App).Count; $i++) { Start-Sleep -Milliseconds 500 }
    $leftOpen = (App).Count -gt 0
  }
}
Write-Output ('RELEASED ' + (Get-Item $exe).LastWriteTime.ToString('s') + $(if ($wasOpen) { ' (restarted, start verified)' } elseif ($Verify) { ' (was not running; started once to verify, ' + $(if ($leftOpen) { 'and it is still open)' } else { 'closed again)' }) } else { ' (was not running; not started, pass -Verify to prove it starts)' }))

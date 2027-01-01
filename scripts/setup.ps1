<#
.SYNOPSIS
  Hermes Workstation OS setup, dependency installer, preflight inspector, and wiring script for Windows 11.

.DESCRIPTION
  Supports granular flags for agent-driven or human setup:
    -PreflightJson   Output a read-only JSON report of Windows 11, displays, Node/Git/Python,
                     Hermes CLI/gateway, provider readiness (booleans only, never key values),
                     Obsidian vaults, GPU, and elevation status.
    -InstallDeps     Ensure supported Node.js and Git are installed (via winget if missing), run npm ci,
                     and repair blocked postinstall binaries (Electron, esbuild, node-pty).
    -Sync            Run npm run sync against the local hermes-agent checkout (when present).
    -Verify          Run the 5-gate verification suite (tsc, vitest, design lint, eslint, vite build).
    -Build           Build the packaged Windows app (scripts/release.ps1 -Verify).
    -InstallCli      Create portable `canvas` and `canvas.cmd` shims in %USERPROFILE%\.local\bin
                     and add that folder to the user PATH.
    -InstallSkills   Install the bundled Workstation skills into <HERMES_HOME>\skills\workstation\.
    -InstallPlugins  Request missing plugins at the 5 pins in hermes-pack.yaml; review consent individually
                     (workflow-record, hermes-memory-ui, hermes-memory-wiki, hermes-security, obsidian-memory).
    -CreateShortcut  Create a Start Menu shortcut for Hermes Workstation.
    -InstallHarnessSkills  OPTIONAL, never part of -All. Offer the general Hermes skills in harness-skills\
                     (lessons-learned and others) into <HERMES_HOME>\skills\harness\. A skill the user already
                     has under the same name, or an installed copy with local edits, is left untouched.
    -InstallCompanion  OPTIONAL, never part of -All. Copy plugins\workstation-companion into the profile
                     without enabling it. Read plugins\workstation-companion\README.md first.
    -All             Run Preflight safety check + drift check + InstallDeps + Verify + Build + InstallCli
                     + InstallSkills + CreateShortcut + InstallPlugins.

  Never run elevated (as Administrator): elevated and non-elevated Windows processes cannot pair
  over Hermes gateway tickets or UI sessions.
#>
[CmdletBinding()]
param(
  [switch]$PreflightJson,
  [switch]$InstallDeps,
  [switch]$Sync,
  [switch]$Verify,
  [switch]$Build,
  [switch]$InstallCli,
  [switch]$InstallSkills,
  [switch]$InstallPlugins,
  [switch]$CreateShortcut,
  [switch]$InstallHarnessSkills,
  [switch]$InstallCompanion,
  [switch]$All
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Test-IsElevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $pr = [Security.Principal.WindowsPrincipal]::new($id)
    return $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    throw 'Unable to determine elevation.'
  }
}

function Get-HermesHome {
  if (Get-Command hermes -ErrorAction SilentlyContinue) {
    $config = & hermes config path
    if ($LASTEXITCODE -ne 0 -or @($config).Count -ne 1 -or $config -notmatch '^[A-Za-z]:[\\/].*[\\/]config\.yaml$') {
      throw 'Cannot identify a local profile. Check hermes config path and the CLI on PATH.'
    }
    $selected = Split-Path -Parent $config
    if ($env:HERMES_HOME -and ([IO.Path]::GetFullPath($env:HERMES_HOME.Trim()).TrimEnd('\') -ine [IO.Path]::GetFullPath($selected).TrimEnd('\'))) {
      throw 'HERMES_HOME and hermes config path disagree. Select the intended profile first.'
    }
    return $selected
  }
  if ($env:HERMES_HOME) { return $env:HERMES_HOME }
  return (Join-Path $env:LOCALAPPDATA 'hermes')
}

function Get-InstallRoot([string]$HomeDir) {
  $parent = Split-Path $HomeDir -Parent
  if ((Split-Path $parent -Leaf) -ieq 'profiles') { return (Split-Path $parent -Parent) }
  return $HomeDir
}

function Get-Checkout([string]$HomeDir) {
  if ($env:HERMES_WORKSTATION_CHECKOUT) { return $env:HERMES_WORKSTATION_CHECKOUT.Trim() }
  return (Join-Path (Get-InstallRoot $HomeDir) 'hermes-agent')
}

function Test-Node([string]$Value) {
  if ($Value -notmatch '^v(\d+)\.(\d+)\.(\d+)$') { return $false }
  $v = [version]$Value.Substring(1)
  return (($v.Major -eq 22 -and $v -ge [version]'22.22.2') -or ($v.Major -eq 24 -and $v -ge [version]'24.15.0') -or $v.Major -ge 26)
}

function Find-HermesPython([string]$HermesHome) {
  $toolsDir = Join-Path (Get-InstallRoot $HermesHome) 'tools'
  if (Test-Path $toolsDir) {
    $pyDirs = Get-ChildItem -Path $toolsDir -Directory -Filter 'python-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending
    foreach ($d in $pyDirs) {
      $cand = Join-Path $d.FullName 'python.exe'
      if (Test-Path $cand) { return @{ path = $cand; mode = 'pm' } }
    }
  }
  $venvPy = Join-Path (Get-Checkout $HermesHome) 'venv\Scripts\python.exe'
  if (Test-Path $venvPy) { return @{ path = $venvPy; mode = 'venv' } }
  return $null
}

function Get-Displays {
  $list = @()
  try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    foreach ($scr in [System.Windows.Forms.Screen]::AllScreens) {
      $list += [ordered]@{
        device     = $scr.DeviceName
        width      = [int]$scr.Bounds.Width
        height     = [int]$scr.Bounds.Height
        workWidth  = [int]$scr.WorkingArea.Width
        workHeight = [int]$scr.WorkingArea.Height
        primary    = [bool]$scr.Primary
        widescreen = ([int]$scr.Bounds.Width -ge 1680)
      }
    }
  } catch {
    # Headless or non-interactive session
  }
  return $list
}

function Get-ObsidianVaults {
  $out = @()
  $cfg = Join-Path $env:APPDATA 'obsidian\obsidian.json'
  if (-not (Test-Path $cfg)) { return $out }
  try {
    $json = Get-Content $cfg -Raw | ConvertFrom-Json
    if ($json.vaults) {
      foreach ($prop in $json.vaults.PSObject.Properties) {
        $p = [string]$prop.Value.path
        if ($p) {
          $out += [ordered]@{
            name   = (Split-Path $p -Leaf)
            path   = $p
            exists = (Test-Path $p)
          }
        }
      }
    }
  } catch {
    # Ignore malformed obsidian.json
  }
  return $out
}

function Get-EnvKeyPresence([string]$HermesHome) {
  # Returns booleans only. Never print file contents.
  $keys = @('OPENROUTER_API_KEY', 'HONCHO_API_KEY', 'ELEVENLABS_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'XAI_API_KEY')
  $result = [ordered]@{}
  foreach ($k in $keys) { $result[$k] = $false }
  $envFile = Join-Path $HermesHome '.env'
  if (Test-Path $envFile) {
    foreach ($line in (Get-Content $envFile -ErrorAction SilentlyContinue)) {
      if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$') {
        $name = $Matches[1]
        $val = $Matches[2].Trim().Trim('"').Trim("'")
        if ($result.Contains($name) -and $val.Length -gt 0) {
          $result[$name] = $true
        }
      }
    }
  }
  return $result
}

function Get-WorkstationPlugins([string]$HermesHome) {
  $pluginRoot = Join-Path $HermesHome 'plugins'
  $specs = @(
    @{ catalog = 'workflow-record'; dir = 'workflow-record' }
    @{ catalog = 'hermes-memory-ui'; dir = 'hermes-memory-ui' }
    @{ catalog = 'hermes-memory-wiki'; dir = 'memory-wiki' }
    @{ catalog = 'hermes-security'; dir = 'hermes-security' }
    @{ catalog = 'obsidian-memory'; dir = 'obsidian-memory' }
  )
  $out = [ordered]@{}
  foreach ($sp in $specs) {
    $d1 = Join-Path $pluginRoot $sp.dir
    $d2 = Join-Path $pluginRoot $sp.catalog
    $out[$sp.catalog] = ((Test-Path (Join-Path $d1 'plugin.yaml')) -or (Test-Path (Join-Path $d2 'plugin.yaml')))
  }
  return $out
}

# Windows PowerShell 5.1 turns a native command's redirected stderr into a terminating error under 'Stop'.
# Text of a native command, or $null when it printed nothing. Never throws on a warning line.
function Get-NativeText([scriptblock]$Call) {
  $ErrorActionPreference = 'Continue'
  try { $text = ((& $Call 2>$null | Out-String)).Trim() } catch { $text = '' }
  if ($text) { return $text }
  return $null
}

# True when this Hermes comes before the client shipped in vendor\, as an official release often does. The client is then kept: syncing would take it back.
function Test-OlderHermes([string]$Checkout) {
  $ErrorActionPreference = 'Continue'
  if (-not (Get-Command git -ErrorAction SilentlyContinue) -or -not (Test-Path (Join-Path $Checkout '.git'))) { return $false }
  try { $shipped = Get-Content (Join-Path $RepoRoot 'vendor\hermes-shared\UPSTREAM.json') -Raw | ConvertFrom-Json } catch { return $false }
  $headTime = Get-NativeText { git -C $Checkout log -1 --format=%ct HEAD }
  if (-not $headTime -or -not $shipped.sha -or -not $shipped.syncedAt) { return $false }
  & git -C $Checkout merge-base --is-ancestor $shipped.sha HEAD 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { return $false }
  return ([DateTimeOffset]::FromUnixTimeSeconds([long]$headTime) -lt [DateTimeOffset]([datetime]$shipped.syncedAt))
}

function Get-Preflight {
  $os = Get-CimInstance Win32_OperatingSystem
  $buildNum = 0
  [void][int]::TryParse([string]$os.BuildNumber, [ref]$buildNum)
  $isWin11 = ($buildNum -ge 22000 -and $os.ProductType -eq 1 -and $env:PROCESSOR_ARCHITECTURE -eq 'AMD64')

  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  $nodeVer = if ($nodeCmd) { Get-NativeText { node -v } } else { $null }
  $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  $npmVer = if ($npmCmd) { Get-NativeText { npm.cmd -v } } else { $null }

  $gitCmd = Get-Command git -ErrorAction SilentlyContinue
  $gitVer = if ($gitCmd) { Get-NativeText { git --version } } else { $null }

  $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
  $hermesCmd = Get-Command hermes -ErrorAction SilentlyContinue
  $hermesVer = if ($hermesCmd) { Get-NativeText { hermes --version } } else { $null }
  if ($hermesVer) { $hermesVer = ($hermesVer -split "`r?`n")[0].Trim() }

  $hermesHome = Get-HermesHome
  $checkout = Get-Checkout $hermesHome
  $checkoutSha = $null
  if ($gitCmd -and (Test-Path (Join-Path $checkout '.git'))) {
    $checkoutSha = Get-NativeText { git -C $checkout rev-parse HEAD }
  }

  $vendoredSha = $null
  $upFile = Join-Path $RepoRoot 'vendor\hermes-shared\UPSTREAM.json'
  if (Test-Path $upFile) {
    try { $vendoredSha = [string](Get-Content $upFile -Raw | ConvertFrom-Json).sha } catch {}
  }
  $olderHermes = Test-OlderHermes $checkout
  $sameSha = ($checkoutSha -and $vendoredSha -and ($checkoutSha.StartsWith($vendoredSha) -or $vendoredSha.StartsWith($checkoutSha)))

  $gatewayReachable = $false
  if ($hermesCmd) {
    try {
      $attachOut = [string](Get-NativeText { hermes gateway status 2>&1 })
      if ($LASTEXITCODE -eq 0 -and $attachOut -match '(?im)\bgateway (?:process )?(?:is )?running\b') {
        $gatewayReachable = $true
      }
    } catch {}
  }

  $pyInfo = Find-HermesPython $hermesHome
  $displays = @(Get-Displays)
  $hasWidescreen = @($displays | Where-Object { $_.widescreen }).Count -gt 0
  $nvidiaCmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  $canvasCmd = Get-Command canvas -ErrorAction SilentlyContinue
  $electronExe = Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe'
  $packagedExe = Join-Path $RepoRoot 'release\win-unpacked\Hermes Workstation.exe'
  $configYaml = Join-Path $hermesHome 'config.yaml'
  $nousAuth = Test-Path (Join-Path $hermesHome 'auth.json')

  return [ordered]@{
    repoRoot          = $RepoRoot
    isElevated        = (Test-IsElevated)
    os                = [ordered]@{
      caption      = $os.Caption
      version      = $os.Version
      buildNumber  = $buildNum
      architecture = $os.OSArchitecture
      isWindows11  = $isWin11
    }
    displays          = $displays
    hasWidescreen     = $hasWidescreen
    toolchain         = [ordered]@{
      nodePath      = if ($nodeCmd) { $nodeCmd.Source } else { $null }
      nodeVersion   = $nodeVer
      nodeOk        = (Test-Node $nodeVer)
      npmVersion    = $npmVer
      gitVersion    = $gitVer
      wingetReady   = [bool]$wingetCmd
      electronReady = (Test-Path $electronExe)
      packagedReady = (Test-Path $packagedExe)
      canvasOnPath  = if ($canvasCmd) { $canvasCmd.Source } else { $null }
    }
    hermes            = [ordered]@{
      cliPath          = if ($hermesCmd) { $hermesCmd.Source } else { $null }
      cliVersion       = $hermesVer
      home             = $hermesHome
      homeExists       = (Test-Path $hermesHome)
      configYamlExists = (Test-Path $configYaml)
      checkoutPath     = $checkout
      checkoutExists   = (Test-Path (Join-Path $checkout 'apps\shared\src'))
      checkoutSha      = if ($checkoutSha) { $checkoutSha.Substring(0, [Math]::Min(10, $checkoutSha.Length)) } else { $null }
      vendoredSha      = if ($vendoredSha) { $vendoredSha.Substring(0, [Math]::Min(10, $vendoredSha.Length)) } else { $null }
      olderThanClient  = $olderHermes
      needsSync        = [bool]($checkoutSha -and $vendoredSha -and (-not $sameSha) -and (-not $olderHermes))
      python           = $pyInfo
      gatewayRunning      = $gatewayReachable
      authFilePresent     = $nousAuth
      envKeysPresent      = (Get-EnvKeyPresence $hermesHome)
      workstationPlugins  = (Get-WorkstationPlugins $hermesHome)
    }
    obsidianVaults    = @(Get-ObsidianVaults)
    hasNvidiaGpu      = [bool]$nvidiaCmd
  }
}

function Step([string]$Msg) {
  Write-Host "`n==> $Msg" -ForegroundColor Cyan
}

function Ensure-NotElevated {
  if (Test-IsElevated) {
    throw "Do not run Hermes Workstation OS setup elevated (as Administrator). Close this Admin terminal and re-run from a normal Windows 11 terminal so Hermes gateway pairing works."
  }
}

function Invoke-InstallDeps {
  Ensure-NotElevated
  Step 'Checking prerequisites (supported Node.js, Git)'
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd -or -not (Test-Node (& node -v))) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) { throw 'A supported Node.js LTS is required and winget was not found. Install Node.js LTS from https://nodejs.org/ and re-run.' }
    Write-Host 'Installing Node.js LTS via winget...'
    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) { throw "winget install OpenJS.NodeJS.LTS failed ($LASTEXITCODE)" }
    $env:PATH += ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  }

  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) { throw 'Git is required and winget was not found. Install Git for Windows and re-run.' }
    Write-Host 'Installing Git via winget...'
    & winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) { throw "winget install Git.Git failed ($LASTEXITCODE)" }
    $env:PATH += ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  }

  if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Test-Node (& node -v)) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue) -or -not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw 'Open a fresh non-admin shell with supported Node.js, npm and Git on PATH.'
  }
  Step 'Installing npm dependencies (npm ci)'
  Push-Location $RepoRoot
  try {
    & npm.cmd ci --include=dev
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }

    # Newer npm releases can block postinstall scripts; verify and repair required native binaries explicitly.
    $electronExe = Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe'
    if (-not (Test-Path $electronExe)) {
      Write-Host 'Electron binary missing (postinstall skipped); running node_modules/electron/install.js...'
      & node (Join-Path $RepoRoot 'node_modules\electron\install.js')
      if (-not (Test-Path $electronExe)) { throw 'Electron binary failed to install. Check internet/proxy access and retry.' }
    }

    $esbuildInstall = Join-Path $RepoRoot 'node_modules\esbuild\install.js'
    if (Test-Path $esbuildInstall) {
      & node $esbuildInstall
      if ($LASTEXITCODE -ne 0) { throw 'esbuild installation failed' }
    }

    $ptyNode = Join-Path $RepoRoot 'node_modules\node-pty\prebuilds\win32-x64\pty.node'
    if (-not (Test-Path $ptyNode)) {
      Write-Host 'node-pty win32-x64 prebuild missing; running node-pty prebuild helper...'
      $prebuildScript = Join-Path $RepoRoot 'node_modules\node-pty\scripts\prebuild.js'
      if (Test-Path $prebuildScript) { & node $prebuildScript }
      if (-not (Test-Path $ptyNode)) { throw 'node-pty win32-x64 native addon missing. Install Visual Studio C++ Build Tools or re-run npm ci.' }
    }
    & node -e "require('esbuild').transformSync('let x=1'); require('node-pty')"
    if ($LASTEXITCODE -ne 0) { throw 'Native dependency load failed' }
    Write-Host 'Dependencies verified: Electron, esbuild, and node-pty ready.' -ForegroundColor Green
  } finally {
    Pop-Location
  }
}

function Invoke-Sync {
  Step 'Syncing vendored Hermes shared client and settings metadata'
  $hermesHome = Get-HermesHome
  $checkout = Get-Checkout $hermesHome
  if (-not (Test-Path (Join-Path $checkout 'apps\shared\src'))) {
    Write-Warning "Local hermes-agent checkout not found at $checkout; keeping vendored snapshot."
    return
  }
  if (-not (Test-Path (Join-Path $checkout '.git')) -or -not (Test-Path (Join-Path $checkout 'apps\desktop\src')) -or -not (Find-HermesPython $hermesHome)) {
    Write-Warning 'Incomplete source install. Retaining vendored client and help; live compatibility is unverified.'
    return
  }
  if (Test-OlderHermes $checkout) {
    Write-Warning 'This Hermes is older than the shipped client, so there is nothing to sync. Keeping the shipped client; the app falls back where this Hermes lacks a feature.'
    return
  }
  Push-Location $RepoRoot
  try {
    $changes = & git status --porcelain -- vendor
    if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Preserve and review local vendor changes before syncing.' }
    & npm.cmd run sync
    if ($LASTEXITCODE -ne 0) { throw "npm run sync failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

function Invoke-Verify {
  Step 'Running 5-gate verification suite (typecheck, vitest, design check, eslint, build)'
  Push-Location $RepoRoot
  try {
    & npm.cmd run verify
    if ($LASTEXITCODE -ne 0) { throw "npm run verify failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

function Invoke-Build {
  Ensure-NotElevated
  Step 'Packaging Hermes Workstation OS (scripts/release.ps1 -Verify)'
  Push-Location $RepoRoot
  try {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'scripts\release.ps1') -Verify
    if ($LASTEXITCODE -ne 0) { throw "scripts/release.ps1 failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

# Appends one folder to the user PATH and leaves the stored text of every existing entry as it was.
# [Environment]::SetEnvironmentVariable would expand each %VAR% entry and store the whole value as plain text.
# Returns $true when the folder was added, $false when it was already there.
function Add-UserPathEntry([string]$Dir, [string]$SubKey = 'Environment') {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($SubKey)
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    foreach ($part in ($raw -split ';')) {
      if ([Environment]::ExpandEnvironmentVariables($part).Trim().TrimEnd('\') -ieq $Dir.TrimEnd('\')) { return $false }
    }
    $kind = if ($raw) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $joiner = if (-not $raw -or $raw.EndsWith(';')) { '' } else { ';' }
    $key.SetValue('Path', "$raw$joiner$Dir", $kind)
  } finally { $key.Close() }
  # Deleting a variable that does not exist changes nothing, and it tells open windows the environment changed.
  [Environment]::SetEnvironmentVariable('HERMES_WORKSTATION_OS_PATH_REFRESH', $null, 'User')
  return $true
}

function Invoke-InstallCli {
  Step 'Installing portable canvas CLI shims into %USERPROFILE%\.local\bin'
  $binDir = Join-Path $env:USERPROFILE '.local\bin'
  $other = @(Get-Command canvas -All -ErrorAction SilentlyContinue | Where-Object {
    $_.Source -notin @((Join-Path $binDir 'canvas'),(Join-Path $binDir 'canvas.cmd'))
  })
  if ($other.Count) { throw 'Another canvas is on PATH. Preserve it; run node cli/canvas.mjs until the user chooses a launcher.' }
  # A canvas.exe or canvas.bat already in that folder would answer before canvas.cmd once the folder is on PATH.
  $strays = @(Get-ChildItem -LiteralPath $binDir -Filter 'canvas.*' -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin @('canvas','canvas.cmd') })
  if ($strays.Count) { throw "Another launcher named canvas is in ${binDir}: $($strays.Name -join ', '). Preserve it; run node cli/canvas.mjs instead." }

  if ($RepoRoot -match '[!%$`"]') { throw 'Use a simple checkout path for portable shims, or run node cli/canvas.mjs directly.' }
  $posixRoot = ($RepoRoot -replace '\\', '/')
  $shContent = @"
#!/usr/bin/env sh
# Launcher for the Hermes Workstation OS canvas CLI.
PACKAGED="$posixRoot/release/win-unpacked/resources/cli/canvas.mjs"
SOURCE="$posixRoot/cli/canvas.mjs"
if [ -f "`$PACKAGED" ]; then
  exec node "`$PACKAGED" "`$@"
elif [ -f "`$SOURCE" ]; then
  exec node "`$SOURCE" "`$@"
else
  echo "canvas: CLI not found at `$PACKAGED or `$SOURCE" >&2
  exit 3
fi
"@
  $cmdContent = @"
@echo off
setlocal DisableDelayedExpansion
set "PACKAGED=$RepoRoot\release\win-unpacked\resources\cli\canvas.mjs"
set "SOURCE=$RepoRoot\cli\canvas.mjs"
if exist "%PACKAGED%" goto packaged
if not exist "%SOURCE%" goto missing
node "%SOURCE%" %*
exit /b %errorlevel%
:packaged
node "%PACKAGED%" %*
exit /b %errorlevel%
:missing
echo canvas: CLI not found 1>&2
exit /b 3
"@

  foreach ($file in @('canvas','canvas.cmd')) {
    $path = Join-Path $binDir $file
    $desired = if ($file -eq 'canvas') { $shContent } else { $cmdContent }
    if ((Test-Path -LiteralPath $path) -and ([IO.File]::ReadAllText($path).Replace("`r",'') -cne $desired.Replace("`r",''))) {
      throw "Existing launcher differs: $path. Keep it. Review and back up before changing; use node cli/canvas.mjs instead."
    }
  }
  [void][IO.Directory]::CreateDirectory($binDir)
  [IO.File]::WriteAllText((Join-Path $binDir 'canvas'), ($shContent -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText((Join-Path $binDir 'canvas.cmd'), ($cmdContent -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($false))

  if (Add-UserPathEntry $binDir) { Write-Host "Added $binDir to User PATH (restart terminals to pick it up automatically)." }
  Write-Host "Installed: $(Join-Path $binDir 'canvas') and $(Join-Path $binDir 'canvas.cmd')" -ForegroundColor Green
}

# What to copy for one bundled folder, or why not. Never overwrites: a differing destination file stops the plan.
function Get-CopyPlan($Dir, [string]$Target) {
  $pending = @()
  foreach ($file in (Get-ChildItem -LiteralPath $Dir.FullName -File -Recurse -Force)) {
    if ($file.Extension -in @('.pyc', '.tmp')) { continue }
    $dest = Join-Path $Target $file.FullName.Substring($Dir.FullName.Length+1)
    if (Test-Path -LiteralPath $dest) {
      if (-not (Test-Path -LiteralPath $dest -PathType Leaf) -or (Get-FileHash -LiteralPath $dest).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
        return @{ state = 'differs'; pending = @(); file = $dest }
      }
    } else { $pending += @{ src = $file.FullName; dest = $dest } }
  }
  return @{ state = 'ok'; pending = $pending }
}

# Same, for a skill: a skill of that name anywhere else in the profile wins over the bundled one.
function Get-SkillPlan($Dir, [string]$Target, $Hubs) {
  if (@($Hubs | Where-Object { $_.Names -contains $Dir.Name -and $_.FullName -ine $Target }).Count) { return @{ state = 'elsewhere'; pending = @() } }
  if (-not (Test-Path -LiteralPath (Join-Path $Dir.FullName 'SKILL.md'))) { throw "Missing SKILL.md: $Dir" }
  return (Get-CopyPlan $Dir $Target)
}

function Copy-Pending($Pending) {
  foreach ($item in $Pending) {
    [void][IO.Directory]::CreateDirectory((Split-Path $item.dest -Parent))
    [IO.File]::Copy($item.src, $item.dest, $false)
  }
}

# Every skill in the profile with the names it answers to. Hermes names a skill by the `name:` in its
# frontmatter and uses the folder name only as the fallback, so both count as taken.
function Get-SkillHubs([string]$SkillsRoot) {
  if (-not (Test-Path -LiteralPath $SkillsRoot)) { return @() }
  return @(Get-ChildItem -LiteralPath $SkillsRoot -Recurse -Filter SKILL.md -File | ForEach-Object {
    $names = @($_.Directory.Name)
    $head = @(Get-Content -LiteralPath $_.FullName -TotalCount 40 -ErrorAction SilentlyContinue)
    if ($head.Count -gt 1 -and $head[0].Trim() -eq '---') {
      foreach ($line in $head[1..($head.Count - 1)]) {
        if ($line.Trim() -eq '---') { break }
        if ($line -match '^name:\s*(.+?)\s*$') { $names += $Matches[1].Trim('"').Trim("'"); break }
      }
    }
    [pscustomobject]@{ FullName = $_.Directory.FullName; Names = $names }
  })
}

# True when the profile's config names skill folders outside the profile (skills.external_dirs).
# This installer cannot see into them, so it cannot rule out a skill of the same name there.
function Test-ExternalSkillDirs([string]$HermesHome) {
  $cfg = Join-Path $HermesHome 'config.yaml'
  if (-not (Test-Path -LiteralPath $cfg)) { return $false }
  return [bool]((Get-Content -LiteralPath $cfg -Raw) -match '(?m)^[ \t]*external_dirs:[ \t]*(\[[ \t]*[^\]\s][^\]]*\]|(#.*)?\r?\n[ \t]*-[ \t]*\S)')
}

function Invoke-InstallSkills {
  Step 'Installing bundled Workstation skills into Hermes skills directory'
  $hermesHome = Get-HermesHome
  $srcSkills = Join-Path $RepoRoot 'skills'
  if (-not (Test-Path $srcSkills)) { throw "Bundled skills folder not found at $srcSkills" }
  $destCategory = Join-Path $hermesHome 'skills\workstation'
  $hubs = @(Get-SkillHubs (Split-Path $destCategory -Parent))
  if (Test-ExternalSkillDirs $hermesHome) { Write-Warning 'This profile lists external skill folders (skills.external_dirs). Confirm by hand that none of them holds a skill named like the five Workstation skills.' }

  $dirs = @(Get-ChildItem -LiteralPath $srcSkills -Directory)
  $expected = @('workstation-canvas','hermes-workstation-doctor','hermes-workstation-shell','rapid-response','kanban')
  if ($dirs.Count -ne $expected.Count -or (Compare-Object $expected $dirs.Name)) { throw 'Unexpected skill bundle. Compare with git ls-files skills.' }
  $pending = @()
  foreach ($dir in $dirs) {
    $plan = Get-SkillPlan $dir (Join-Path $destCategory $dir.Name) $hubs
    if ($plan.state -eq 'elsewhere') { throw "Skill $($dir.Name) exists elsewhere. Reconcile it without shadowing the user's copy." }
    if ($plan.state -eq 'differs') { throw "Skill file differs: $($plan.file). Preserve local edits and merge with the user." }
    $pending += $plan.pending
  }
  Copy-Pending $pending
  Write-Host "Workstation skills checked. Added $($pending.Count) missing files."
}

function Invoke-InstallHarnessSkills {
  Step 'Offering optional harness skills (the user''s own skills always win; nothing is overwritten)'
  $hermesHome = Get-HermesHome
  $src = Join-Path $RepoRoot 'harness-skills'
  if (-not (Test-Path -LiteralPath $src)) { throw "Optional skills folder not found at $src" }
  $skillsRoot = Join-Path $hermesHome 'skills'
  if (Test-ExternalSkillDirs $hermesHome) {
    throw 'This profile lists external skill folders (skills.external_dirs). This installer cannot check them for skills of the same name or purpose. Compare them by hand, then copy only the chosen folders (AGENT_INSTALL.md section 5a). Nothing was copied.'
  }
  $hubs = @(Get-SkillHubs $skillsRoot)
  foreach ($dir in @(Get-ChildItem -LiteralPath $src -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'SKILL.md') })) {
    $plan = Get-SkillPlan $dir (Join-Path $skillsRoot "harness\$($dir.Name)") $hubs
    if ($plan.state -eq 'elsewhere') { Write-Host "HARNESS SKILL $($dir.Name): KEPT the user's existing skill of this name. Merge by hand (AGENT_INSTALL.md section 5a)."; continue }
    if ($plan.state -eq 'differs') { Write-Host "HARNESS SKILL $($dir.Name): KEPT local edits in the installed copy. Nothing changed."; continue }
    Copy-Pending $plan.pending
    Write-Host "HARNESS SKILL $($dir.Name): present, added $($plan.pending.Count) missing file(s)."
  }
  Write-Host 'Open a fresh Hermes session and confirm each skill appears once in the skill catalog.'
}

function Invoke-InstallCompanion {
  Step 'Copying the optional workstation-companion plugin (it stays disabled until the user enables it)'
  $hermesHome = Get-HermesHome
  $src = Get-Item -LiteralPath (Join-Path $RepoRoot 'plugins\workstation-companion')
  $py = Find-HermesPython $hermesHome
  $pyExe = if ($py) { $py.path } elseif (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { $null }
  if ($pyExe) {
    & $pyExe -B (Join-Path $src.FullName 'selfcheck.py') | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0) { throw 'Companion self-check failed. Nothing was copied.' }
  } else {
    throw 'No Python found, so the companion self-check cannot run. Nothing was copied. Use the Hermes Python that preflight reports (hermes.python.path).'
  }
  $target = Join-Path $hermesHome 'plugins\workstation-companion'
  $plan = Get-CopyPlan $src $target
  if ($plan.state -eq 'differs') { throw "A different workstation-companion is installed: $($plan.file). Keep it and compare by hand." }
  Copy-Pending $plan.pending
  Write-Host "Companion plugin files present ($($plan.pending.Count) added). NOT enabled. Read plugins\workstation-companion\README.md; the user may then run: hermes plugins enable workstation-companion"
}

function Get-Inventory {
  $json = & node (Join-Path $PSScriptRoot 'integrations.mjs') (Get-HermesHome)
  if ($LASTEXITCODE -ne 0) { throw 'Inventory unavailable. No plugin changes until profile and pack are verified.' }
  return ($json | ConvertFrom-Json)
}

function Invoke-InstallPlugins {
  Step 'Review pinned Hermes plugins. Respond to each consent prompt yourself.'
  & hermes plugins pack show (Join-Path $RepoRoot 'hermes-pack.yaml')
  if ($LASTEXITCODE -ne 0) { throw 'Hermes could not read this pack.' }
  $inventory = Get-Inventory
  $failed = @()
  foreach ($entry in $inventory.plugins) {
    if ($entry.state -ne 'missing') { continue }
    # Installed disabled on purpose: enabling makes a running gateway reload its plugins, so the user picks the moment.
    & hermes plugins install $entry.name --ref $entry.ref --no-enable
    if ($LASTEXITCODE -ne 0) { $failed += $entry.name; Write-Warning "Plugin $($entry.name) incomplete. Check consent and dependencies." }
  }
  $after = @((Get-Inventory).plugins)
  $waiting = @($after | Where-Object { $_.state -eq 'disabled-at-pin' })
  $incomplete = @($after | Where-Object { $_.state -notin @('enabled-at-pin','disabled-at-pin') })
  foreach ($item in $waiting) {
    Write-Host "PLUGIN $($item.name): installed at its pin, NOT enabled. The user enables it when no agent turn is running: hermes plugins enable $($item.installedAs)"
  }
  if ($incomplete.Count -or $failed.Count) {
    foreach ($item in $incomplete) { Write-Warning "$($item.name): $($item.state)" }
    throw 'Partial install: plugin set incomplete. Not all plugins are installed at their pins. Existing installations and consent choices were preserved. See AGENT_INSTALL.md.'
  }
  if ($waiting.Count) { Write-Host "$($waiting.Count) plugin(s) installed and waiting for the user to enable them (AGENT_INSTALL.md section 5, step 4). This script enabled nothing."; return }
  Write-Host 'Five enabled plugin receipts match. Verify live features in a fresh session.'
}

function Invoke-CreateShortcut {
  Step 'Creating Start Menu shortcut for Hermes Workstation'
  $exe = Join-Path $RepoRoot 'release\win-unpacked\Hermes Workstation.exe'
  if (-not (Test-Path $exe)) { throw "Packaged executable not found at $exe. Run with -Build first." }
  # A shortcut starts the app from the saved user environment, so a value that exists only in this window is lost.
  # A value saved as a user or system variable (the Hermes installer may save HERMES_HOME) is inherited and is fine.
  $onlyHere = { param($names) @($names | Where-Object {
    $now = [Environment]::GetEnvironmentVariable($_, 'Process')
    $now -and $now -ne [Environment]::GetEnvironmentVariable($_, 'User') -and $now -ne [Environment]::GetEnvironmentVariable($_, 'Machine')
  }) }
  # These four decide which profile, data folder and vaults the app opens. Without them it would open something else.
  $blocking = & $onlyHere @('HERMES_HOME','HERMES_WORKSTATION_DATA_DIR','HERMES_WORKSTATION_VAULTS','HERMES_WORKSTATION_CHECKOUT')
  if ($blocking.Count) {
    throw "Shortcut cannot preserve process overrides: $($blocking -join ', '). Use a local launcher with the same settings."
  }
  # An agent's terminal often inherits these from Hermes's own .env, so they are reported, not refused.
  $dropped = & $onlyHere @('OBSIDIAN_VAULT_PATH','HERMES_DESKTOP_EXE','HERMES_WORKSTATION_STREAMDECK','HERMES_STREAMDECK_URL')
  if ($dropped.Count) {
    Write-Warning "Set only in this window, so the shortcut will not carry them: $($dropped -join ', '). Save them as user variables or use a local launcher if the app needs them."
  }
  $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
  [void][IO.Directory]::CreateDirectory($startMenu)
  $lnkPath = Join-Path $startMenu 'Hermes Workstation OS.lnk'
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($lnkPath)
  if (Test-Path -LiteralPath $lnkPath) {
    if ($sc.TargetPath -ine $exe -or $sc.Arguments) { throw 'Existing OS shortcut differs; preserve it and reconcile manually.' }
    return
  }
  $sc.TargetPath = $exe
  $sc.WorkingDirectory = Split-Path $exe -Parent
  $sc.IconLocation = (Join-Path $RepoRoot 'build\icon.ico')
  $sc.Description = 'Hermes Workstation OS - Widescreen command center for Hermes Agent'
  $sc.Save()
  if (-not (Test-Path -LiteralPath $lnkPath) -or $ws.CreateShortcut($lnkPath).TargetPath -ine $exe) { throw 'Shortcut target not verified.' }
  Write-Host "Created Start Menu shortcut: $lnkPath" -ForegroundColor Green
}

if ($PreflightJson) {
  Get-Preflight | ConvertTo-Json -Depth 6
  exit 0
}

if (-not ($InstallDeps -or $Sync -or $Verify -or $Build -or $InstallCli -or $InstallSkills -or $InstallPlugins -or $CreateShortcut -or $InstallHarnessSkills -or $InstallCompanion -or $All)) {
  Write-Host 'No action flag passed. Running preflight summary (pass -All for full setup, or -PreflightJson for JSON).'
  Get-Preflight | ConvertTo-Json -Depth 6
  exit 0
}

Ensure-NotElevated
$os = Get-CimInstance Win32_OperatingSystem
if ([int]$os.BuildNumber -lt 22000 -or $os.ProductType -ne 1 -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  throw 'Requires a normal x64 Windows 11 workstation shell.'
}
if ($All -or $InstallSkills -or $InstallPlugins -or $Build -or $Sync -or $InstallHarnessSkills -or $InstallCompanion) {
  if (-not (Get-Command hermes -ErrorAction SilentlyContinue)) { throw 'Install and configure Hermes first.' }
  $selectedHome = Get-HermesHome
  if (-not (Test-Path -LiteralPath (Join-Path $selectedHome 'config.yaml'))) { throw 'Run Hermes setup for the intended profile first.' }
}
if ($All) {
  $pf = Get-Preflight
  if ($pf.hermes.needsSync) { throw 'Source differs from vendor. Review drift and run -Sync explicitly before continuing.' }
  if (-not $pf.hasWidescreen) {
    Write-Warning 'No display >= 1680px wide detected. Hermes Workstation OS is optimized for widescreen monitors (1920px+ recommended).'
  }
  Invoke-InstallDeps
  if (-not $pf.toolchain.gitVersion -and (Get-Preflight).hermes.needsSync) { throw 'Source drift detected after installing Git. Review -Sync first.' }
  Invoke-Verify
  Invoke-Build
  Invoke-InstallCli
  Invoke-InstallSkills
  Invoke-CreateShortcut
  Invoke-InstallPlugins
  if ($InstallHarnessSkills) { Invoke-InstallHarnessSkills }
  if ($InstallCompanion) { Invoke-InstallCompanion }
  Write-Host "`nSETUP STEPS FINISHED. Live checks still required. Launch 'Hermes Workstation OS' from the Start Menu or run: `"$RepoRoot\release\win-unpacked\Hermes Workstation.exe`"" -ForegroundColor Green
  exit 0
}

if ($InstallDeps) { Invoke-InstallDeps }
if ($Sync) { Invoke-Sync }
if ($Verify) { Invoke-Verify }
if ($Build) { Invoke-Build }
if ($InstallCli) { Invoke-InstallCli }
if ($InstallSkills) { Invoke-InstallSkills }
if ($CreateShortcut) { Invoke-CreateShortcut }
if ($InstallPlugins) { Invoke-InstallPlugins }
if ($InstallHarnessSkills) { Invoke-InstallHarnessSkills }
if ($InstallCompanion) { Invoke-InstallCompanion }

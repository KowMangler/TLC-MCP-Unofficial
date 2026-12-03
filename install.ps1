<#
install.ps1 - Windows installer for tlc-mcp-server

Run from PowerShell in the project directory:
    powershell -ExecutionPolicy Bypass -File .\install.ps1

Steps:
  1. Preflight (Windows, package.json present)
  2. Node.js >= 18: use system node if adequate; otherwise download the
     official Node LTS zip (win-x64 / win-arm64) and install user-local
     under %LOCALAPPDATA%\tlc-mcp\node with PATH updated (User scope). No admin needed.
  3. npm ci (falls back to npm install)
  4. mkdir state out (gitignored runtime dirs)
  5. npx playwright install chromium (pinned build; idempotent)
  6. Credentials: popup dialog captures email + password and stores them in the
     Windows Credential Manager (target 'tlc-mcp:traillifeconnect.com', via
     scripts\tlc-credential.ps1). An existing entry is left untouched unless -SetCredentials.
  7. Smoke test: spawn the MCP server over stdio, tools/list must show all tools

Flags:
  -NoNodeInstall   fail instead of installing a user-local Node
  -SetCredentials  (re)enter credentials into Windows Credential Manager
  -SkipSmoke       skip the stdio smoke test
  -Help            show this usage
#>
param(
    [switch]$NoNodeInstall,
    [switch]$SetCredentials,
    [switch]$SkipSmoke,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
$NodeMin = 18
$NodeLtsLine = 'latest-v22.x'

function Say($m)  { Write-Host $m }
function Ok($m)   { Write-Host "[ok]   $m" -ForegroundColor Green }
function Info($m) { Write-Host "[..]   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "[warn] $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "[error] $m" -ForegroundColor Red; exit 1 }

if ($Help) { Get-Content -LiteralPath $PSCommandPath | Select-Object -First 30 | Write-Host; exit 0 }

$Root = Split-Path -Parent $PSCommandPath

# ---------- 1. preflight ----------
Write-Host "tlc-mcp-server installer  (project: $Root)"

if ($env:OS -ne 'Windows_NT') { Die "this installer is Windows-only (use install.sh on Linux)" }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'package.json'))) {
    Die "run from the project root (package.json not found next to install.ps1)"
}
Info "Windows host, arch: $env:PROCESSOR_ARCHITECTURE"

# TLS 1.2 for older PowerShell 5.1 hosts
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ---------- 2. node ----------
function Get-NodeMajor {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return 0 }
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { return 0 }
    try { $v = (& node -v) 2>$null; if (-not $v) { return 0 } } catch { return 0 }
    $v = "$v".TrimStart('v'); $major = ($v -split '\.')[0]
    if ($major -match '^\d+$') { return [int]$major } else { return 0 }
}

$major = Get-NodeMajor
if ($major -ge $NodeMin) {
    Ok "node $(node -v) at $((Get-Command node).Source) (npm $(npm -v))"
} else {
    if ($NoNodeInstall) { Die "node >= $NodeMin with npm not found (-NoNodeInstall set)" }
    Warn "node >= $NodeMin not found -> installing Node LTS ($NodeLtsLine) user-local"

    switch ($env:PROCESSOR_ARCHITECTURE) {
        'AMD64'  { $narch = 'win-x64' }
        'x64'    { $narch = 'win-x64' }
        'ARM64'  { $narch = 'win-arm64' }
        default  { Die "unsupported architecture: $env:PROCESSOR_ARCHITECTURE" }
    }

    $base = "https://nodejs.org/dist/$NodeLtsLine/"
    try { $idx = (Invoke-WebRequest -Uri $base -UseBasicParsing).Content } catch { Die "could not fetch $base (network?)" }
    if ($idx -match "node-v[0-9.]+-$narch\.zip") { $zipName = $Matches[0] } else { Die "no $narch zip found under $base (network?)" }

    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) "tlc-node-install"
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force $tmp | Out-Null
    $zipPath = Join-Path $tmp $zipName
    Info "downloading $zipName"
    try { Invoke-WebRequest -Uri "$base$zipName" -OutFile $zipPath -UseBasicParsing } catch { Die "download failed: $base$zipName" }

    Info "extracting"
    Expand-Archive -LiteralPath $zipPath -DestinationPath $tmp -Force

    $src = Get-ChildItem -Path $tmp -Directory | Where-Object { $_.Name -like 'node-v*' } | Select-Object -First 1
    if (-not $src) { Die "extracted folder not found" }

    $installRoot = Join-Path $env:LOCALAPPDATA 'tlc-mcp'
    $nodeDir = Join-Path $installRoot 'node'
    New-Item -ItemType Directory -Force $installRoot | Out-Null
    if (Test-Path -LiteralPath $nodeDir) {
        $backup = "$nodeDir.old-$(Get-Date -Format 'yyyyMMddHHmmss')"
        Move-Item -LiteralPath $nodeDir $backup
        Warn "previous user-local node moved to $backup"
    }
    Move-Item -LiteralPath $src.FullName -Destination $nodeDir
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

    # session PATH (this run) + User-scope PATH (future shells)
    if (($env:Path -split ';') -notcontains $nodeDir) { $env:Path = "$nodeDir;$env:Path" }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $nodeDir) {
        [Environment]::SetEnvironmentVariable('Path', "$nodeDir;$userPath", 'User')
        Info "added $nodeDir to your User PATH (new shells pick it up automatically)"
    }

    $major = Get-NodeMajor
    if ($major -lt $NodeMin) { Die "node install finished but 'node' is still unusable in this session - open a new PowerShell and re-run" }
    Ok "installed $(node -v) -> $nodeDir"
}

# ---------- 3. npm dependencies ----------
Set-Location -LiteralPath $Root
Info "installing npm dependencies (npm ci)"
& npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
    Warn "npm ci failed; falling back to npm install"
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Die "npm install failed" }
}
Ok "npm dependencies installed"

# ---------- 4. runtime dirs ----------
New-Item -ItemType Directory -Force (Join-Path $Root 'state') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $Root 'out') | Out-Null
Ok "runtime dirs ready (state\, out\ - both gitignored)"

# ---------- 5. playwright chromium ----------
Info "installing Playwright Chromium (pinned build, idempotent)"
& npx playwright install chromium
if ($LASTEXITCODE -ne 0) { Die "playwright chromium install failed" }
Ok "playwright chromium ready (Windows needs no extra OS libraries)"

# ---------- 6. credentials: Windows Credential Manager (popup dialog) ----------
$credHelper = Join-Path $Root 'scripts\tlc-credential.ps1'
if (-not (Test-Path -LiteralPath $credHelper)) { Die 'missing scripts\tlc-credential.ps1 (repo incomplete?)' }
$credTarget = 'tlc-mcp:traillifeconnect.com'

if ($SetCredentials) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $credHelper -Action delete | Out-Null
    Info 'opening credentials dialog (Windows Credential Manager)'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $credHelper -Action set
    if ($LASTEXITCODE -ne 0) { Die 'credentials dialog failed or was cancelled' }
    Ok "credentials updated in Windows Credential Manager (target: $credTarget)"
} else {
    $null = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $credHelper -Action get 2>$null
    if ($LASTEXITCODE -eq 0) {
        Ok 'stored credentials found in Windows Credential Manager (left untouched)'
    } else {
        Info 'opening credentials dialog (Windows Credential Manager)'
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $credHelper -Action set
        if ($LASTEXITCODE -ne 0) {
            Warn 'dialog was cancelled - no credentials saved yet.'
            Warn 'when ready: powershell -ExecutionPolicy Bypass -File .\install.ps1 -SetCredentials'
        } else {
            Ok "credentials saved to Windows Credential Manager (target: $credTarget)"
        }
    }
}

# ---------- 7. smoke test ----------
if (-not $SkipSmoke) {
    Info "smoke test: stdio JSON-RPC tools/list against src\index.js"
    $smoke = @'
// spawn the MCP server, initialize, tools/list, assert the full tool surface
import { spawn } from 'child_process';
const p = spawn(process.execPath, ['src/index.js'], { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
p.stdout.on('data', (d) => (buf += d));
const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'install-smoke', version: '0' } } });
await wait(1500);
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
await wait(2500);
let found = null;
for (const l of buf.split('\n').filter(Boolean)) {
  let m; try { m = JSON.parse(l); } catch { continue; }
  if (m.id === 2 && m.result?.tools) found = m.result.tools;
}
p.kill();
if (!found) { console.error('SMOKE FAIL: no tools/list response from server'); process.exit(1); }
const EXPECT = ['tlc_login','tlc_calendar_report','tlc_event_details','tlc_event_create','tlc_event_update','tlc_event_delete','tlc_event_lessons','tlc_event_add_lesson','tlc_lessons_report','tlc_lesson_delete','tlc_advancement_report','tlc_ical_feeds','tlc_fetch_page'];
const missing = EXPECT.filter((n) => !found.some((t) => t.name === n));
if (missing.length) { console.error('SMOKE FAIL: missing tools:', missing.join(', ')); process.exit(1); }
console.log(`SMOKE OK: ${found.length} tools -> ${found.map((t) => t.name).join(', ')}`);
'@
    $smokePath = Join-Path $Root 'out\install-smoke.mjs'
    Set-Content -LiteralPath $smokePath -Encoding ASCII -Value $smoke
    & node $smokePath
    if ($LASTEXITCODE -ne 0) { Die "smoke test failed - see docs\USAGE.md troubleshooting" }
    Ok "MCP surface verified"
} else {
    Info "smoke test skipped (-SkipSmoke)"
}

# ---------- summary ----------
Say ""
Say 'Install complete. Next steps:'
Say '  1. Credentials live in Windows Credential Manager (target: tlc-mcp:traillifeconnect.com),'
Say '     encrypted for your Windows account - nothing credential-shaped is stored in the repo.'
Say '     Change them later: .\install.ps1 -SetCredentials, or scripts\tlc-credential.ps1'
Say '     -Action set / -Action delete, or Control Panel -> Credential Manager.'
Say "  2. Register the server with your MCP client (double the backslashes in JSON):"
Say "     {""mcpServers"": {""tlc"": {""command"": ""node"", ""args"": [""$($Root.Replace('\','\\'))\\src\\index.js""]}}}"
Say "     (if node was installed here, a new PowerShell window is needed for PATH, or use the"
Say "      absolute path: $nodeDir\node.exe as ""command"")"
Say "  3. First call to tlc_login may trigger SMS 2FA: it returns needs_sms_code, then"
Say "     re-call tlc_login with {""sms_code"": ""...""} to complete the trusted device (~30 days)."
Say "  4. Docs: docs\USAGE.md (tool reference) and docs\ARCHITECTURE.md (components & deps)."
Say "  Never commit state\ or out\ - both hold live session data and secret feed URLs."

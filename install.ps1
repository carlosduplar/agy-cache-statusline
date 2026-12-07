<#
.SYNOPSIS
  Install or uninstall agy-cache-statusline for Antigravity CLI (agy).

.DESCRIPTION
  Copies statusline.js into the Antigravity CLI config directory and wires
  settings.json statusLine.command safely (with .bak backup, preserving
  unrelated keys). Supports -DryRun, -Stack, -Uninstall, -TargetDir.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Stack
  .\install.ps1 -TargetDir "C:\Temp\agy-test" -DryRun
  .\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$Stack,
  [switch]$Uninstall,
  [string]$TargetDir = (Join-Path $env:USERPROFILE ".gemini\antigravity-cli")
)

$ErrorActionPreference = "Stop"
$RepoRawUrl = "https://raw.githubusercontent.com/carlosduplar/agy-cache-statusline/main/statusline.js"
$ScriptDir = ""
if ($MyInvocation.MyCommand.Path) {
  $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$LocalSource = ""
if ($ScriptDir) {
  $LocalSource = Join-Path $ScriptDir "statusline.js"
}
$StatusJs = Join-Path $TargetDir "statusline.js"
$SettingsJson = Join-Path $TargetDir "settings.json"

function Get-ForwardPath([string]$p) {
  return ($p -replace '\\', '/')
}

function Test-NodeVersion {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Error "install.ps1: error: node is not on PATH. Install Node.js 18+ first (https://nodejs.org)."
  }
  try {
    $ver = (& node --version) | Out-String
    $ver = $ver.Trim()
  } catch {
    Write-Error "install.ps1: error: could not run 'node --version'. Need Node.js 18+."
  }
  if ($ver -match '^v(\d+)\.') {
    $major = [int]$Matches[1]
    if ($major -lt 18) {
      Write-Error "install.ps1: error: node $ver found, but Node.js 18+ is required."
    }
  } else {
    Write-Error "install.ps1: error: could not parse node version ('$ver'). Need Node.js 18+."
  }
}

Test-NodeVersion

$ForwardJs = Get-ForwardPath $StatusJs
# agy on Windows tokenizes statusLine.command itself: literal quotes reach
# node and break module resolution, so never quote the path here.
$StatusCmd = "node $ForwardJs"
if ($ForwardJs -match '\s') {
  Write-Warning "install.ps1: warning: install path contains spaces; agy on Windows cannot run quoted paths. Use -TargetDir without spaces if the statusline fails to load."
}

if ($Uninstall) {
  if ($DryRun) {
    Write-Output "[DRY-RUN] Would remove file: $StatusJs"
    Write-Output "[DRY-RUN] Would update $SettingsJson : remove statusLine.type, statusLine.command, statusLine.stack_with_default (preserving unrelated keys)"
    exit 0
  }
  if (Test-Path $StatusJs) {
    Remove-Item $StatusJs -Force
    Write-Output "Removed $StatusJs."
  } else {
    Write-Output "No installed file at $StatusJs."
  }
  $env:AGY_TARGET_DIR = $TargetDir
  & node -e @'
const fs = require("fs");
const path = require("path");
const targetDir = process.env.AGY_TARGET_DIR;
const settingsPath = path.join(targetDir, "settings.json");
let raw = null;
try {
  raw = fs.readFileSync(settingsPath, "utf8");
} catch (e) {
  if (e && e.code === "ENOENT") { console.log("No settings.json to clean."); process.exit(0); }
  throw e;
}
if (!raw || !raw.trim()) { console.log("settings.json is empty; nothing to clean."); process.exit(0); }
let settings;
try {
  settings = JSON.parse(raw);
} catch (e) {
  console.error("install.ps1: error: existing settings.json contains invalid JSON: " + settingsPath);
  process.exit(1);
}
if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
  console.error("install.ps1: error: existing settings.json is not a JSON object: " + settingsPath);
  process.exit(1);
}
if (settings.statusLine && typeof settings.statusLine === "object") {
  try { fs.copyFileSync(settingsPath, settingsPath + ".bak"); } catch {}
  delete settings.statusLine.type;
  delete settings.statusLine.command;
  delete settings.statusLine.stack_with_default;
  if (Object.keys(settings.statusLine).length === 0) delete settings.statusLine;
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  console.log("Cleaned statusLine keys in " + settingsPath + " (backup: settings.json.bak).");
} else {
  console.log("No statusLine section to clean.");
}
'@
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  exit 0
}

if ($DryRun) {
  if ($LocalSource -and (Test-Path $LocalSource)) {
    Write-Output "[DRY-RUN] Would copy adjacent statusline.js:"
    Write-Output "[DRY-RUN]   Copy-Item `"$LocalSource`" `"$StatusJs`""
  } else {
    Write-Output "[DRY-RUN] Would download statusline.js:"
    Write-Output "[DRY-RUN]   Invoke-WebRequest `"$RepoRawUrl`" -OutFile `"$StatusJs`""
  }
  Write-Output "[DRY-RUN] Would ensure directory exists: $TargetDir"
  Write-Output "[DRY-RUN] Would backup $SettingsJson to $SettingsJson.bak (if it exists)"
  $stackNote = ""
  if ($Stack) { $stackNote = ", statusLine.stack_with_default=true" }
  Write-Output "[DRY-RUN] Would update $SettingsJson : set statusLine.type=`"command`", statusLine.command=`"node $ForwardJs`"$stackNote (preserving unrelated keys)"
  exit 0
}

if (-not (Test-Path $TargetDir)) {
  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

if ($LocalSource -and (Test-Path $LocalSource)) {
  Copy-Item $LocalSource $StatusJs -Force
  Write-Output "Copied $LocalSource -> $StatusJs"
} else {
  Write-Output "Adjacent statusline.js not found; downloading from $RepoRawUrl ..."
  Invoke-WebRequest -Uri $RepoRawUrl -OutFile $StatusJs -UseBasicParsing
  Write-Output "Downloaded $RepoRawUrl -> $StatusJs"
}

$env:AGY_TARGET_DIR = $TargetDir
$env:AGY_STACK = if ($Stack) { "1" } else { "0" }
$env:AGY_CMD = $StatusCmd
& node -e @'
const fs = require("fs");
const path = require("path");
const targetDir = process.env.AGY_TARGET_DIR;
const wantStack = process.env.AGY_STACK === "1";
const cmd = process.env.AGY_CMD;
const settingsPath = path.join(targetDir, "settings.json");
let settings = {};
let existed = false;
try {
  const raw = fs.readFileSync(settingsPath, "utf8");
  existed = true;
  if (raw && raw.trim()) {
    try {
      settings = JSON.parse(raw);
    } catch (e) {
      console.error("install.ps1: error: existing settings.json contains invalid JSON: " + settingsPath);
      process.exit(1);
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      console.error("install.ps1: error: existing settings.json is not a JSON object: " + settingsPath);
      process.exit(1);
    }
    try { fs.copyFileSync(settingsPath, settingsPath + ".bak"); } catch {}
  } else {
    settings = {};
  }
} catch (e) {
  if (e && e.code !== "ENOENT") throw e;
  settings = {};
  existed = false;
}
if (!settings.statusLine || typeof settings.statusLine !== "object" || Array.isArray(settings.statusLine)) {
  settings.statusLine = {};
}
settings.statusLine.type = "command";
settings.statusLine.command = cmd;
if (wantStack) settings.statusLine.stack_with_default = true;
fs.mkdirSync(targetDir, { recursive: true });
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
console.log("Updated " + settingsPath + (existed ? " (backup: settings.json.bak)" : " (created)"));
'@
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Output "Done. statusline installed at $StatusJs"
Write-Output "Point Antigravity at it via settings.json statusLine.command: $StatusCmd"

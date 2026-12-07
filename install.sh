#!/usr/bin/env bash
set -euo pipefail

REPO_RAW_URL="https://raw.githubusercontent.com/carlosduplar/agy-cache-statusline/main/statusline.js"
DEFAULT_TARGET="${HOME}/.gemini/antigravity-cli"

TARGET_DIR="${DEFAULT_TARGET}"
DRY_RUN=0
STACK=0
UNINSTALL=0

usage() {
  cat <<'USAGE'
Usage: install.sh [options]

Install agy-cache-statusline into Antigravity CLI config.

Options:
  --target-dir <dir>  Override install directory (default: ${HOME}/.gemini/antigravity-cli)
  --stack             Set statusLine.stack_with_default to true in settings.json
  --dry-run           Print planned file copy and settings.json changes without modifying disk
  --uninstall         Remove installed statusline.js and installer-written statusLine keys
  -h, --help          Print this help and exit 0

Examples:
  ./install.sh
  ./install.sh --stack
  ./install.sh --target-dir /tmp/agy-test --dry-run
  ./install.sh --uninstall
USAGE
}

while [ $# -gt 0 ]; do
  case "${1:-}" in
    --target-dir)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        echo "install.sh: --target-dir requires a non-empty directory argument" >&2
        exit 1
      fi
      TARGET_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --stack)
      STACK=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "install.sh: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

forward_path() {
  local p="$1"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$p"
  else
    printf '%s' "$p" | sed 's|\\|/|g'
  fi
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "install.sh: error: node is not on PATH. Install Node.js 18+ first (https://nodejs.org/)." >&2
    exit 1
  fi
  local ver
  ver="$(node --version 2>/dev/null || true)"
  # ver like v24.14.1
  local major
  major="$(printf '%s' "$ver" | sed -E 's/^v([0-9]+).*/\1/')"
  if ! printf '%s' "$major" | grep -Eq '^[0-9]+$'; then
    echo "install.sh: error: could not parse node version ('$ver'). Need Node.js 18+." >&2
    exit 1
  fi
  if [ "$major" -lt 18 ]; then
    echo "install.sh: error: node $ver found, but Node.js 18+ is required." >&2
    exit 1
  fi
}

check_node

case "$TARGET_DIR" in
  /*|[A-Za-z]:/*|[A-Za-z]:\\*)
    ;;
  *)
    TARGET_DIR="$(pwd)/${TARGET_DIR#./}"
    ;;
esac

STATUS_JS="${TARGET_DIR%/}/statusline.js"
SETTINGS_JSON="${TARGET_DIR%/}/settings.json"
NODE_TARGET_DIR="$(forward_path "${TARGET_DIR%/}")"
FWD_JS="$(forward_path "$STATUS_JS")"
SRC_LOCAL=""
if [ -n "$SCRIPT_DIR" ]; then
  SRC_LOCAL="${SCRIPT_DIR}/statusline.js"
fi

# agy on Windows tokenizes statusLine.command itself: literal quotes reach
# node and break module resolution, so never quote there. On Unix agy runs
# the command through `sh -c`, where quoting is correct (and required for
# paths containing spaces).
if command -v cygpath >/dev/null 2>&1; then
  STATUS_CMD="node $FWD_JS"
  case "$FWD_JS" in
    *[[:space:]]*)
      echo "install.sh: warning: install path contains spaces; agy on Windows cannot run quoted paths. Use --target-dir without spaces if the statusline fails to load." >&2
      ;;
  esac
else
  ESCAPED_JS="$(printf '%s' "$FWD_JS" | sed 's/[\\"$`]/\\&/g')"
  STATUS_CMD="node \"$ESCAPED_JS\""
fi

if [ "$UNINSTALL" -eq 1 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[DRY-RUN] Would remove file: $STATUS_JS"
    echo "[DRY-RUN] Would update $SETTINGS_JSON: remove statusLine.type, statusLine.command, statusLine.stack_with_default (preserving unrelated keys)"
    exit 0
  fi
  rm -f "$STATUS_JS"
  echo "Removed $STATUS_JS (if it existed)."
  AGY_TARGET_DIR="$NODE_TARGET_DIR" node -e '
const fs = require("fs");
const path = require("path");
const targetDir = process.env.AGY_TARGET_DIR || process.argv[1];
const settingsPath = path.join(targetDir, "settings.json");
let raw = null;
try {
  raw = fs.readFileSync(settingsPath, "utf8");
} catch (e) {
  if (e && e.code === "ENOENT") { console.log("No settings.json to clean."); process.exit(0); }
  throw e;
}
const cleaned = raw.replace(/^\uFEFF/, "");
if (!cleaned || !cleaned.trim()) { console.log("settings.json is empty; nothing to clean."); process.exit(0); }
let settings;
try {
  settings = JSON.parse(cleaned);
} catch (e) {
  console.error("install.sh: error: existing settings.json contains invalid JSON: " + settingsPath);
  process.exit(1);
}
if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
  console.error("install.sh: error: existing settings.json is not a JSON object: " + settingsPath);
  process.exit(1);
}
if (settings.statusLine && typeof settings.statusLine === "object" && !Array.isArray(settings.statusLine)) {
  const hasAny =
    Object.prototype.hasOwnProperty.call(settings.statusLine, "type") ||
    Object.prototype.hasOwnProperty.call(settings.statusLine, "command") ||
    Object.prototype.hasOwnProperty.call(settings.statusLine, "stack_with_default");
  if (!hasAny) {
    console.log("No installer statusLine keys to clean.");
    process.exit(0);
  }
  try { fs.copyFileSync(settingsPath, settingsPath + ".bak"); } catch {}
  delete settings.statusLine.type;
  delete settings.statusLine.command;
  delete settings.statusLine.stack_with_default;
  if (Object.keys(settings.statusLine).length === 0) delete settings.statusLine;
  const nextJson = JSON.stringify(settings, null, 2) + "\n";
  const tmpPath = settingsPath + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(tmpPath, nextJson, "utf8");
    fs.renameSync(tmpPath, settingsPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
  console.log("Cleaned statusLine keys in " + settingsPath + " (backup: settings.json.bak).");
} else {
  console.log("No statusLine section to clean.");
}
' "$NODE_TARGET_DIR"
  exit 0
fi

# ---- install path ----
if [ "$DRY_RUN" -eq 1 ]; then
  if [ -n "$SRC_LOCAL" ] && [ -f "$SRC_LOCAL" ]; then
    echo "[DRY-RUN] Would copy adjacent statusline.js:"
    echo "[DRY-RUN]   cp \"$SRC_LOCAL\" \"$STATUS_JS\""
  else
    echo "[DRY-RUN] Would download statusline.js:"
    echo "[DRY-RUN]   curl -fsSL \"$REPO_RAW_URL\" -o \"$STATUS_JS\""
  fi
  echo "[DRY-RUN] Would ensure directory exists: $TARGET_DIR"
  echo "[DRY-RUN] Would backup $SETTINGS_JSON to $SETTINGS_JSON.bak (if it exists)"
  echo "[DRY-RUN] Would update $SETTINGS_JSON: set statusLine.type=\"command\", statusLine.command=\"$STATUS_CMD\"$(if [ "$STACK" -eq 1 ]; then echo ', statusLine.stack_with_default=true'; fi) (preserving unrelated keys)"
  exit 0
fi

mkdir -p "$TARGET_DIR"

if [ -n "$SRC_LOCAL" ] && [ -f "$SRC_LOCAL" ]; then
  if [ "$SRC_LOCAL" -ef "$STATUS_JS" ]; then
    echo "statusline.js is already at $STATUS_JS"
  else
    cp "$SRC_LOCAL" "$STATUS_JS"
    echo "Copied $SRC_LOCAL -> $STATUS_JS"
  fi
else
  echo "Adjacent statusline.js not found; downloading from $REPO_RAW_URL ..."
  if ! command -v curl >/dev/null 2>&1; then
    echo "install.sh: error: curl is required for remote download but was not found." >&2
    exit 1
  fi
  TMP_JS="$(mktemp "${TARGET_DIR%/}/statusline.js.XXXXXX")"
  trap 'rm -f "${TMP_JS:-}"' EXIT
  curl -fsSL "$REPO_RAW_URL" -o "$TMP_JS"
  if [ ! -s "$TMP_JS" ]; then
    echo "install.sh: error: downloaded statusline.js is empty." >&2
    exit 1
  fi
  mv -f "$TMP_JS" "$STATUS_JS"
  trap - EXIT
  echo "Downloaded $REPO_RAW_URL -> $STATUS_JS"
fi

chmod +x "$STATUS_JS" 2>/dev/null || true

AGY_TARGET_DIR="$NODE_TARGET_DIR" AGY_STACK="$STACK" AGY_CMD="$STATUS_CMD" node -e '
const fs = require("fs");
const path = require("path");
const targetDir = process.env.AGY_TARGET_DIR;
const wantStack = process.env.AGY_STACK === "1";
const cmd = process.env.AGY_CMD;
const settingsPath = path.join(targetDir, "settings.json");
let settings = {};
let existed = false;
let raw = "";
try {
  raw = fs.readFileSync(settingsPath, "utf8");
  existed = true;
  const cleaned = raw.replace(/^\uFEFF/, "");
  if (cleaned && cleaned.trim()) {
    try {
      settings = JSON.parse(cleaned);
    } catch (e) {
      console.error("install.sh: error: existing settings.json contains invalid JSON: " + settingsPath);
      process.exit(1);
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      console.error("install.sh: error: existing settings.json is not a JSON object: " + settingsPath);
      process.exit(1);
    }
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
const nextJson = JSON.stringify(settings, null, 2) + "\n";
if (existed && raw === nextJson) {
  console.log("Already up to date: " + settingsPath);
  process.exit(0);
}
if (existed && raw.replace(/^\uFEFF/, "").trim()) {
  try { fs.copyFileSync(settingsPath, settingsPath + ".bak"); } catch {}
}
fs.mkdirSync(targetDir, { recursive: true });
const tmpPath = settingsPath + "." + process.pid + ".tmp";
try {
  fs.writeFileSync(tmpPath, nextJson, "utf8");
  fs.renameSync(tmpPath, settingsPath);
} catch (err) {
  try { fs.unlinkSync(tmpPath); } catch {}
  throw err;
}
console.log("Updated " + settingsPath + (existed ? " (backup: settings.json.bak)" : " (created)"));
'

echo "Done. statusline installed at $STATUS_JS"
echo "Point Antigravity at it via settings.json statusLine.command: $STATUS_CMD"

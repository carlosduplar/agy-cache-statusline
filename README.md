# agy-cache-statusline

**Antigravity CLI (`agy`) Statusline — zero-dependency Node.js 18+ prompt-cache, quota, and Git status line.**

A single-file, zero-dependency statusline for **Antigravity CLI (`agy` / `agy-cli`)** that renders live context usage, last-turn **prompt-cache hit ratio & uncached token delta**, wall-clock **cold-cache countdown (`cold ~HH:MM`)**, **approval / tool wait timers**, mid-cache **`MODEL CHANGED`** alerts, **5h / 7d quota & USD cost tracking**, **active subagent roles**, and lock-safe cached **Git branch / dirty / conflict / ahead-behind** indicators. Works on macOS, Linux, Windows, and Git Bash with Node.js 18+ and no npm packages.

Keywords: `antigravity`, `antigravity-cli`, `agy`, `agy-cli`, `statusline`, `prompt-cache`, `prompt-caching`, `nodejs`, `cli`, `git-status`, `quota-monitor`.

## What it shows

Wide terminal (1 row when it fits, e.g. `terminal_width >= 78`):

```text
Ctx: 128K/1M (13%) | Cache: 92% (+8K) | Last: 14:02 (cold ~14:07) | IDLE | Cost: $0.42 | 5h: 78% (2h) 7d: 91% (3d) | main ↑1
```

Compact terminal (`terminal_width < 78`, 2 rows):

```text
Ctx: 128K (13%) | Cache: 92% (+8K) | ~14:07 | IDLE
Cost: $0.42 | 5h: 78% | 7d: 91% | Sub:2 | main* | Art:3
```

Other states you will see:

```text
Ctx: 45K/1M (5%) | Cache: 64% (+12K) | APPROVAL (since 14:03, cold ~14:08)
Ctx: 210K/1M (21%) | Cache: 37% (+96K) | TOOL_USE (since 14:04, cold ~14:09)
Ctx: 128K/1M (13%) | Cache: 92% (+8K) | Last: 14:02 (cold ~14:07) | WORKING MODEL CHANGED
Ctx: 0 | Cache: -- | IDLE
```

- **Ctx** — used tokens (+ window size and `%` when reported by `agy`), yellow ≥200K, red ≥350K.
- **Cache** — last-turn hit `%` (`cache_read / (uncached + cache_read)`) plus uncached delta `(+NK)`.
- **Time** — `Active` while the LLM runs, `Idle Nm (cold ~HH:MM)` after 60s, `COLD` past the 5-minute Neon idle cliff, `cold ~HH:MM` wall-clock countdown otherwise. Fresh idle sessions omit `cold ~` entirely.
- **APPROVAL / TOOL_USE** — wait timers with `(since HH:MM)` and cold countdown.
- **MODEL CHANGED** — mid-cache model switch warning (same cache window, new model, no new tokens yet).
- **Cost / 5h / 7d** — `total_usd` (with `(sub $X)` split when wide) and Gemini vs. third-party (`3p`) quota routing with reset countdowns.
- **Sub / Art / Tasks / Queued** — running subagent count with roles (`Sub:2 (Explore, Plan +1)`), artifact/task/queue counts.
- **Git** — cached branch (`main`), dirty star (`main*` with `(+staged ~unstaged ?untracked !unmerged)` when wide), conflict `!N`, ahead `↑N` / behind `↓N`. Single `git status --porcelain=v2` call, 400ms timeout, 4s positive / 15s negative cache, `--no-optional-locks`, atomic per-session state files.

Zero dependencies: only Node.js 18+ built-ins (`fs`, `os`, `path`, `child_process`). Guaranteed exit-code-0 (silent empty output on bad input unless `AGY_STATUS_DEBUG=1`).

## Quick Install

### macOS / Linux / Git Bash

One-liner (downloads installer + statusline):

```bash
curl -fsSL https://raw.githubusercontent.com/carlosduplar/agy-cache-statusline/main/install.sh | bash -s -- --stack
```

Or clone and install locally:

```bash
git clone https://github.com/carlosduplar/agy-cache-statusline.git
cd agy-cache-statusline
./install.sh --stack
```

Preview without touching disk:

```bash
./install.sh --dry-run
./install.sh --target-dir /tmp/agy-test --dry-run
```

Useful flags: `--stack` (stack with default statusline), `--target-dir <dir>` (override `~/.gemini/antigravity-cli`), `--uninstall`, `-h/--help`.

### Windows PowerShell (5.1+ and 7+)

One-liner:

```powershell
irm https://raw.githubusercontent.com/carlosduplar/agy-cache-statusline/main/install.ps1 | iex
```

Or clone and install locally:

```powershell
git clone https://github.com/carlosduplar/agy-cache-statusline.git
cd agy-cache-statusline
.\install.ps1 -Stack
```

Preview / custom dir:

```powershell
.\install.ps1 -DryRun
.\install.ps1 -TargetDir "C:\Temp\agy-test" -DryRun
```

### Manual setup (`/statusline` or `settings.json`)

1. Copy `statusline.js` to `~/.gemini/antigravity-cli/statusline.js`.
2. In Antigravity, run `/statusline` and point it at the file, or edit `~/.gemini/antigravity-cli/settings.json` directly:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"C:/Users/you/.gemini/antigravity-cli/statusline.js\"",
    "stack_with_default": true
  }
}
```

Tip: set `"stack_with_default": true` to stack this line with the default statusline instead of replacing it. Use forward slashes in `command` for cross-shell safety in `agy` (the installers do this automatically via `cygpath -m` on Git Bash).

Check it works:

```bash
node ~/.gemini/antigravity-cli/statusline.js --version
# agy-cache-statusline 1.0.0
echo '{}' | node ~/.gemini/antigravity-cli/statusline.js
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `AGY_STATUS_TTL_MS` | `300000` (5 min) | Cold-cache idle cliff in ms. Set to a finite positive integer to override (e.g. `60000`). |
| `AGY_STATUS_SHOW_MODE` | unset | Set to `1` to also show `cycle_mode`/`mode` and sandbox state. |
| `AGY_STATUS_DEBUG` | unset | Set to `1` to log `agy-status` errors and Git timeouts to stderr. |
| `XDG_CACHE_HOME` | OS tmp dir | Per-session state goes to `$XDG_CACHE_HOME/agy-status/<session>.json` (else `%TMP%/agy-status-<user>`). Override to isolate tests. |
| `COLUMNS` | `terminal_width` | Fallback width when JSON omits `terminal_width`. Width `< 78` forces compact 2-row layout. |

Examples:

```bash
AGY_STATUS_TTL_MS=60000 agy          # 1-minute cold cliff
AGY_STATUS_SHOW_MODE=1 agy            # show mode + sandbox
AGY_STATUS_DEBUG=1 agy                # debug stderr
XDG_CACHE_HOME=/tmp/agy-cache agy     # isolated state dir
```

## Uninstall

Bash:

```bash
./install.sh --uninstall
# or: ~/.gemini/antigravity-cli/install.sh --uninstall
# manual: rm ~/.gemini/antigravity-cli/statusline.js and remove
# statusLine.type / .command / .stack_with_default from settings.json
```

PowerShell:

```powershell
.\install.ps1 -Uninstall
```

Uninstall removes only `statusline.js` and the three installer-written `statusLine` keys, preserving all unrelated `settings.json` keys (a `settings.json.bak` backup is written first). The `tests/` suite is git-ignored and never installed.

## Development / smoke test

Zero-dependency, git-ignored local check (not published):

```bash
node tests/smoke.test.js
bash -n install.sh
```

Covers `--version`, fresh-idle `ts: 0`, TTL override, quota routing (Gemini / 3p / fallback, empty model, `bicarbonate-v1`), Git clean/dirty/conflict/ahead-behind/negative-cache, and `install.sh` dry-run/install/stack/uninstall against a temp `--target-dir`.

## License

MIT © 2026 Carlos Mello. See [LICENSE](LICENSE).

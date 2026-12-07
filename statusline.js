#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const VERSION = "1.0.2";

const getTtlMs = (modelObj) => {
  const envTtl = Number(process.env.AGY_STATUS_TTL_MS);
  if (Number.isFinite(envTtl) && envTtl > 0) return Math.floor(envTtl);
  return 5 * 60 * 1000; // 5-minute Neon idle cliff
};

const C = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
};

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const stripCtrl = (s) =>
  String(s || "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x1f\x7f]/g, "");
const nonNegNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const fmtTok = (n) => {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(Math.round(n));
};

const fmtClock = (ms) => {
  if (!Number.isFinite(ms)) return "--:--";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const fmtUsd = (n) => {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "$0.00";
  if (n < 0.0001) return "<$0.0001";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
};

const fmtDuration = (sec) => {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  const s = Math.floor(sec);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
};

const parseBucket = (q) => {
  if (
    !q ||
    typeof q !== "object" ||
    Array.isArray(q) ||
    q.disabled ||
    typeof q.remaining_fraction !== "number" ||
    !Number.isFinite(q.remaining_fraction)
  ) {
    return null;
  }
  let resetSec =
    typeof q.reset_in_seconds === "number" &&
    Number.isFinite(q.reset_in_seconds) &&
    q.reset_in_seconds >= 0
      ? q.reset_in_seconds
      : null;
  if (resetSec === null && q.reset_time) {
    const delta = (Date.parse(q.reset_time) - Date.now()) / 1000;
    if (Number.isFinite(delta) && delta > 0) resetSec = delta;
  }
  const pct = Math.max(0, Math.min(100, Math.round(q.remaining_fraction * 100)));
  return { pct, resetSec };
};

const pickQuotas = (quotaObj, modelObj) => {
  if (!quotaObj || typeof quotaObj !== "object" || Array.isArray(quotaObj)) return [];
  const entries = Object.entries(quotaObj);
  const findBucket = (exactKey, fallbackRe) => {
    if (Object.prototype.hasOwnProperty.call(quotaObj, exactKey) && quotaObj[exactKey]) {
      const parsed = parseBucket(quotaObj[exactKey]);
      if (parsed) return parsed;
    }
    for (const [k, v] of entries) {
      if (fallbackRe.test(k)) {
        const parsed = parseBucket(v);
        if (parsed) return parsed;
      }
    }
    return null;
  };

  const modelStr = `${modelObj?.id || ""} ${modelObj?.display_name || ""}`.toLowerCase();
  const isGemini = !modelStr.trim() || /\b(gemini|neon|hydrogen|argon|carbon)\b/i.test(modelStr);

  const out = [];
  if (isGemini) {
    const q5h = findBucket("gemini-5h", /gemini.*5h/i);
    const q7d = findBucket("gemini-weekly", /gemini.*week/i);
    if (q5h) out.push({ label: "5h", ...q5h });
    if (q7d) out.push({ label: "7d", ...q7d });
  } else {
    const q5h = findBucket("3p-5h", /(3p|third|claude).*5h/i);
    const q7d = findBucket("3p-weekly", /(3p|third|claude).*week/i);
    if (q5h) out.push({ label: "5h", ...q5h });
    if (q7d) out.push({ label: "7d", ...q7d });
  }
  if (out.length === 0) {
    for (const [k, v] of entries) {
      const parsed = parseBucket(v);
      if (parsed) {
        const cleanKey = stripCtrl(k).trim() || "quota";
        out.push({ label: cleanKey.length > 12 ? `${cleanKey.slice(0, 11)}…` : cleanKey, ...parsed });
        if (out.length >= 2) break;
      }
    }
  }
  return out;
};

const sanitizeKey = (k) => {
  const cleaned = String(k || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128);
  return !cleaned || cleaned === "." || cleaned === ".." ? "default" : cleaned;
};

const getCacheDir = () => {
  if (process.env.XDG_CACHE_HOME) return path.join(process.env.XDG_CACHE_HOME, "agy-status");
  let user = "";
  try {
    const ui = os.userInfo();
    if (ui && ui.username) user = ui.username;
  } catch {}
  if (!user) user = process.env.USER || process.env.USERNAME || "default";
  user = String(user).replace(/[^a-zA-Z0-9._-]/g, "_") || "default";
  return path.join(os.tmpdir(), `agy-status-${user}`);
};

const pruneStateDir = (dir) => {
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const f of files) {
    if (!f.endsWith(".tmp")) continue;
    try {
      const fp = path.join(dir, f);
      const st = fs.lstatSync(fp);
      if (now - (st.mtimeMs || 0) > 60000) {
        try {
          fs.unlinkSync(fp);
        } catch {}
      }
    } catch {}
  }
  const jsonFiles = files.filter((f) => f.endsWith(".json"));
  if (jsonFiles.length <= 50) return;
  const withMtime = [];
  for (const f of jsonFiles) {
    try {
      const st = fs.lstatSync(path.join(dir, f));
      withMtime.push({ f, mtimeMs: st.mtimeMs || 0 });
    } catch {}
  }
  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const entry of withMtime.slice(50)) {
    try {
      fs.unlinkSync(path.join(dir, entry.f));
    } catch {}
  }
};

const loadPrevState = (filePath) => {
  const fallbackState = { ts: 0, sig: "", lastTurnModel: "", approvalTs: 0, toolTs: 0, agentState: "", git: null };
  try {
    const rawJson = fs.readFileSync(filePath, "utf8");
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && typeof parsed === "object") {
        let git = null;
        const rawGit = parsed.git || parsed.gitCache || null;
        if (rawGit && typeof rawGit === "object") {
          const ts = Number(rawGit.ts) || 0;
          const cwd = typeof rawGit.cwd === "string" ? rawGit.cwd : "";
          if (ts > 0 && cwd) {
            git = {
              ts,
              cwd,
              branch: typeof rawGit.branch === "string" ? rawGit.branch : "",
              staged: Number(rawGit.staged) || 0,
              unstaged: Number(rawGit.unstaged) || 0,
              untracked: Number(rawGit.untracked) || 0,
              unmerged: Number(rawGit.unmerged) || 0,
              ahead: Number(rawGit.ahead) || 0,
              behind: Number(rawGit.behind) || 0,
            };
          }
        }
        return {
          state: {
            ts: Number(parsed.ts) || 0,
            sig: typeof parsed.sig === "string" ? parsed.sig : "",
            lastTurnModel: typeof parsed.lastTurnModel === "string" ? parsed.lastTurnModel : "",
            approvalTs: Number(parsed.approvalTs) || 0,
            toolTs: Number(parsed.toolTs) || 0,
            agentState:
              typeof parsed.agentState === "string"
                ? parsed.agentState
                : typeof parsed.state === "string"
                ? parsed.state
                : "",
            git,
          },
          existed: true,
          rawJson,
        };
      }
    } catch {}
    return { state: fallbackState, existed: true, rawJson };
  } catch {}
  return { state: fallbackState, existed: false, rawJson: "" };
};

const parseGitPorcelain = (out) => {
  let head = "";
  let oid = "";
  let ahead = 0;
  let behind = 0;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  let unmerged = 0;
  const lines = String(out || "").split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("# branch.head ")) {
      head = line.slice("# branch.head ".length).trim();
    } else if (line.startsWith("# branch.oid ")) {
      oid = line.slice("# branch.oid ".length).trim();
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number(m[1]) || 0;
        behind = Number(m[2]) || 0;
      }
    } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
      const xy = line.slice(2, 4);
      if (xy.length >= 2) {
        if (xy[0] !== ".") staged += 1;
        if (xy[1] !== ".") unstaged += 1;
      }
    } else if (line.startsWith("u ")) {
      unmerged += 1;
    } else if (line.startsWith("? ")) {
      untracked += 1;
    }
  }
  let branch = head;
  if (!branch || branch === "(detached)") {
    if (branch === "(detached)") {
      branch = oid && oid !== "(initial)" && oid.length >= 7 ? oid.slice(0, 7) : "detached";
    } else {
      if (oid && oid !== "(initial)") branch = oid.slice(0, 7);
      else return null;
    }
  }
  branch = stripCtrl(branch).trim();
  if (!branch) return null;
  if (branch.length > 20) branch = `${branch.slice(0, 19)}…`;
  return { branch, ahead, behind, staged, unstaged, untracked, unmerged };
};

const saveStateAtomic = (filePath, jsonStr, shouldPrune) => {
  try {
    const dir = path.dirname(filePath);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {}
    const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, jsonStr, { encoding: "utf8", mode: 0o600 });
    } catch {
      return;
    }
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      return;
    }
    if (shouldPrune) {
      try {
        pruneStateDir(dir);
      } catch {}
    }
  } catch {}
};

const _statusArgs = process.argv.slice(2);
if (_statusArgs.includes("--version") || _statusArgs.includes("-v")) {
  process.stdout.write(`agy-cache-statusline ${VERSION}\n`);
  process.exit(0);
}

const MAX_STDIN_BYTES = 2 * 1024 * 1024;
let raw = "";
let stdinOverflow = false;

const render = (inputStr) => {
  try {
    const cleaned = String(inputStr || "").replace(/^\uFEFF/, "").trim();
    const d = JSON.parse(cleaned || "{}");
    if (!d || typeof d !== "object" || Array.isArray(d)) return;
    const cw = d.context_window && typeof d.context_window === "object" ? d.context_window : {};
    const cu = cw.current_usage && typeof cw.current_usage === "object" ? cw.current_usage : null;
    const realConvId = typeof (d.conversation_id || d.session_id) === "string" ? d.conversation_id || d.session_id : "";
    const convKey = realConvId || "default";
    const width = nonNegNum(d.terminal_width) || nonNegNum(process.env.COLUMNS);
    const compact = width > 0 && width < 78;
    const now = Date.now();
    const ttlMs = getTtlMs(d.model);
    const ttlSec = Math.max(1, Math.floor(ttlMs / 1000));

    // 1. Agent state separation: approval > running tool > active LLM call
    const state = stripCtrl(d.agent_state || d.state || "idle").trim().toLowerCase() || "idle";
    const needsApproval = Boolean(d.tool_confirmation_pending) || state === "reviewing";
    const isToolRunning = !needsApproval && state === "tool_use";
    const isActive = !needsApproval && (state === "working" || state === "thinking");

    // 2. Context usage
    const winSize = nonNegNum(cw.context_window_size);
    const pct =
      typeof cw.used_percentage === "number" &&
      Number.isFinite(cw.used_percentage) &&
      cw.used_percentage >= 0
        ? cw.used_percentage
        : null;
    const usedFromPct = pct !== null && pct > 0 && winSize > 0;
    let used = 0;
    if (usedFromPct) {
      used = Math.round((pct / 100) * winSize);
    } else if (cu) {
      used =
        nonNegNum(cu.input_tokens) +
        nonNegNum(cu.cache_creation_input_tokens) +
        nonNegNum(cu.cache_read_input_tokens);
    } else {
      used = nonNegNum(cw.total_input_tokens);
    }

    const exceeds200k = Boolean(d.exceeds_200k_tokens);
    const ctxColor = used >= 350000 ? C.red : used >= 200000 || exceeds200k ? C.yellow : C.green;
    const winStr = !compact && winSize > 0 ? `/${fmtTok(winSize)}` : "";
    const pctStr = pct !== null ? ` (${Math.round(pct)}%)` : "";
    const ctxPart = `${C.dim}Ctx:${C.reset} ${ctxColor}${fmtTok(used)}${winStr}${pctStr}${C.reset}`;

    // 3. Last-turn cache hit ratio + uncached token delta
    let cachePart = `${C.dim}Cache: --${C.reset}`;
    if (cu) {
      const cacheRead = nonNegNum(cu.cache_read_input_tokens);
      const cacheCreate = nonNegNum(cu.cache_creation_input_tokens);
      const rawInput = nonNegNum(cu.input_tokens);
      const sumPrompt = rawInput + cacheCreate + cacheRead;
      let inclusive = false;
      if (usedFromPct) {
        inclusive =
          used > 0 && rawInput >= cacheRead && Math.abs(rawInput - used) < Math.abs(sumPrompt - used);
      }
      const uncached = inclusive
        ? Math.max(0, rawInput - cacheRead) + cacheCreate
        : rawInput + cacheCreate;
      const denom = uncached + cacheRead;

      if (denom > 0) {
        const hitPct = Math.max(0, Math.min(100, Math.round((cacheRead / denom) * 100)));
        const cacheColor = hitPct >= 80 ? C.green : hitPct >= 40 ? C.yellow : C.red;
        const deltaColor = uncached >= 100000 ? C.red : uncached >= 25000 ? C.yellow : C.dim;
        const deltaStr = uncached > 0 ? ` ${deltaColor}(+${fmtTok(uncached)})${C.reset}` : "";
        cachePart = `${C.dim}Cache:${C.reset} ${cacheColor}${hitPct}%${C.reset}${deltaStr}`;
      }
    }

    // 4. Persist per-conversation timestamps & model signature (atomic per-session files)
    const cacheDir = getCacheDir();
    const stateFile = path.join(cacheDir, `${sanitizeKey(convKey)}.json`);
    const prevLoad = loadPrevState(stateFile);
    const prev = prevLoad.state;

    const tokSig = `${nonNegNum(cw.total_input_tokens)}:${nonNegNum(cw.total_output_tokens)}`;
    const modelStr = `${d.model?.id || ""} ${d.model?.display_name || ""}`.toLowerCase();
    const isOrchestrator = /orchestrator/.test(modelStr);
    const modelSig = typeof d.model?.id === "string" ? d.model.id : "";
    const turnAdvanced = tokSig !== "0:0" && tokSig !== prev.sig;
    const isFreshSession = used === 0 && tokSig === "0:0" && (!prev.sig || prev.sig === "0:0");

    // Cache clock only refreshes on active LLM work or when token totals advance
    // (throttled while active to avoid sub-second rewrites); stays 0 while fresh+inactive.
    const prevTs = prev.ts > 0 ? Math.min(prev.ts, now) : 0;
    let lastTs = prevTs;
    if (isFreshSession && !isActive && !turnAdvanced) {
      lastTs = 0;
    } else if (isActive || turnAdvanced || (used > 0 && !prevTs)) {
      if (isActive && !turnAdvanced) {
        if (!prevTs || now - prevTs >= 1000) lastTs = now;
        else lastTs = prevTs;
      } else {
        lastTs = now;
      }
    }

    // Lock timestamps per approval/tool wait; reset if a new turn advanced straight into another tool/approval
    const prevApprovalTs = prev.approvalTs > 0 ? Math.min(prev.approvalTs, now) : 0;
    const prevToolTs = prev.toolTs > 0 ? Math.min(prev.toolTs, now) : 0;
    const approvalTs = needsApproval ? (turnAdvanced ? now : prevApprovalTs || now) : 0;
    const toolTs = isToolRunning ? (turnAdvanced ? now : prevToolTs || now) : 0;
    const elapsedSec = lastTs > 0 ? Math.max(0, Math.floor((now - lastTs) / 1000)) : 0;

    let lastTurnModel = prev.lastTurnModel || "";
    if (realConvId && !isOrchestrator) {
      if ((!lastTurnModel && modelSig && used > 0) || (turnAdvanced && modelSig)) {
        lastTurnModel = modelSig;
      }
    }
    const modelSwitched = Boolean(
      realConvId &&
        !isOrchestrator &&
        lastTs > 0 &&
        elapsedSec < ttlSec &&
        lastTurnModel &&
        modelSig &&
        lastTurnModel !== modelSig &&
        !turnAdvanced &&
        used > 0
    );

    // 4b. Git branch + dirty-worktree tracking (cached, single-call, 400ms timeout)
    const rawGitCwd = d.workspace?.current_dir || d.workspace?.project_dir || d.cwd;
    const gitCwd = typeof rawGitCwd === "string" && rawGitCwd.trim() ? rawGitCwd : "";
    const vcsType = d.vcs?.type;
    const skipGit = !gitCwd || (vcsType && vcsType !== "git");
    let gitInfo = null;
    let gitToSave = null;
    if (!skipGit) {
      const prevGit = prev.git || null;
      let useCache = false;
      const forceFresh =
        turnAdvanced || (state === "idle" && Boolean(prev.agentState) && prev.agentState !== "idle");
      if (prevGit && prevGit.cwd === gitCwd && typeof prevGit.ts === "number") {
        const gitAge = now - prevGit.ts;
        if (gitAge >= 0) {
          if (prevGit.branch === "") {
            if (gitAge < 15000) useCache = true;
          } else if (gitAge < 4000 && !forceFresh) {
            useCache = true;
          }
        }
      }
      if (useCache) {
        gitInfo = prevGit;
        gitToSave = prevGit;
      } else {
        const negSentinel = () => ({
          ts: now,
          cwd: gitCwd,
          branch: "",
          staged: 0,
          unstaged: 0,
          untracked: 0,
          unmerged: 0,
          ahead: 0,
          behind: 0,
        });
        try {
          const out = execFileSync(
            "git",
            ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-unormal"],
            { cwd: gitCwd, encoding: "utf8", timeout: 400, stdio: ["ignore", "pipe", "ignore"] }
          );
          const parsed = parseGitPorcelain(out);
          if (parsed) {
            gitToSave = {
              ts: now,
              cwd: gitCwd,
              branch: parsed.branch,
              staged: Number(parsed.staged) || 0,
              unstaged: Number(parsed.unstaged) || 0,
              untracked: Number(parsed.untracked) || 0,
              unmerged: Number(parsed.unmerged) || 0,
              ahead: Number(parsed.ahead) || 0,
              behind: Number(parsed.behind) || 0,
            };
            gitInfo = gitToSave;
          } else {
            gitToSave = negSentinel();
            gitInfo = null;
          }
        } catch (gitErr) {
          if (process.env.AGY_STATUS_DEBUG === "1") {
            try {
              process.stderr.write(`agy-status git: ${gitErr && gitErr.message ? gitErr.message : String(gitErr)}\n`);
            } catch {}
          }
          gitInfo = null;
          gitToSave = negSentinel();
        }
      }
    }

    const nextState = {
      ts: lastTs,
      sig: tokSig,
      lastTurnModel,
      approvalTs,
      toolTs,
      agentState: state,
      git: gitToSave,
    };
    const nextJson = JSON.stringify(nextState);
    if (nextJson !== prevLoad.rawJson) {
      saveStateAtomic(stateFile, nextJson, !prevLoad.existed);
    }

    // 5. Idle / cold-cache anchor & state badge
    let timePart = "";
    let statePart = "";

    if (needsApproval) {
      const waitClock = fmtClock(approvalTs || lastTs);
      const coldClock = fmtClock(lastTs + ttlMs);
      if (lastTs === 0) {
        const detail = compact ? `(${waitClock})` : `(since ${waitClock})`;
        statePart = `${C.bold}${C.yellow}APPROVAL${C.reset} ${C.dim}${detail}${C.reset}`;
      } else if (elapsedSec >= ttlSec) {
        const detail = compact ? `(${waitClock}, COLD)` : `(since ${waitClock}, COLD)`;
        statePart = `${C.bold}${C.yellow}APPROVAL${C.reset} ${C.red}${detail}${C.reset}`;
      } else {
        const detail = compact
          ? `(${waitClock}, ~${coldClock})`
          : `(since ${waitClock}, cold ~${coldClock})`;
        statePart = `${C.bold}${C.yellow}APPROVAL${C.reset} ${C.dim}${detail}${C.reset}`;
      }
    } else if (isToolRunning) {
      const startClock = fmtClock(toolTs || lastTs);
      const coldClock = fmtClock(lastTs + ttlMs);
      if (lastTs === 0) {
        const detail = compact ? `(${startClock})` : `(since ${startClock})`;
        statePart = `${C.cyan}TOOL_USE${C.reset} ${C.dim}${detail}${C.reset}`;
      } else if (elapsedSec >= ttlSec) {
        const detail = compact ? `(${startClock}, COLD)` : `(since ${startClock}, COLD)`;
        statePart = `${C.cyan}TOOL_USE${C.reset} ${C.red}${detail}${C.reset}`;
      } else {
        const detail = compact
          ? `(${startClock}, ~${coldClock})`
          : `(since ${startClock}, cold ~${coldClock})`;
        statePart = `${C.cyan}TOOL_USE${C.reset} ${C.dim}${detail}${C.reset}`;
      }
    } else {
      if ((isFreshSession || lastTs === 0) && !isActive) {
        timePart = "";
      } else if (isActive) {
        timePart = `${C.cyan}Active${C.reset}`;
      } else if (elapsedSec >= ttlSec) {
        timePart = compact
          ? `${C.red}COLD ${Math.floor(elapsedSec / 60)}m${C.reset}`
          : `${C.red}Idle ${Math.floor(elapsedSec / 60)}m (COLD · ${fmtClock(lastTs)})${C.reset}`;
      } else if (elapsedSec >= 60) {
        timePart = compact
          ? `${C.yellow}${Math.floor(elapsedSec / 60)}m (~${fmtClock(lastTs + ttlMs)})${C.reset}`
          : `${C.yellow}Idle ${Math.floor(elapsedSec / 60)}m (cold ~${fmtClock(lastTs + ttlMs)})${C.reset}`;
      } else {
        timePart = compact
          ? `${C.dim}~${fmtClock(lastTs + ttlMs)}${C.reset}`
          : `${C.dim}Last:${C.reset} ${fmtClock(lastTs)} ${C.dim}(cold ~${fmtClock(lastTs + ttlMs)})${C.reset}`;
      }

      statePart =
        state === "error"
          ? `${C.red}ERROR${C.reset}`
          : state === "idle"
          ? `${C.dim}IDLE${C.reset}`
          : `${C.cyan}${state.toUpperCase()}${C.reset}`;
    }

    if (modelSwitched) {
      statePart += ` ${C.bold}${C.red}MODEL CHANGED${C.reset}`;
    }

    // 6. Secondary row: Cost, 5h & 7d Quotas, Subagents/Artifacts/Tasks/Queue
    const secondary = [];

    const costObj = d.cost;
    const totalUsd = costObj?.total_usd ?? costObj?.total_cost_usd;
    if (typeof totalUsd === "number" && Number.isFinite(totalUsd) && totalUsd > 0) {
      const prefix = costObj.estimated ? "~" : "";
      const subUsd = nonNegNum(costObj.subagent_usd);
      const subStr = !compact && subUsd >= 0.01 ? ` ${C.dim}(sub ${fmtUsd(subUsd)})${C.reset}` : "";
      secondary.push(`${C.dim}Cost:${C.reset} ${prefix}${fmtUsd(totalUsd)}${subStr}`);
    }

    const quotas = pickQuotas(d.quota, d.model);
    if (quotas.length) {
      const formatted = quotas.map((q) => {
        const qColor = q.pct >= 50 ? C.green : q.pct >= 20 ? C.yellow : C.red;
        const rst = !compact ? fmtDuration(q.resetSec) : "";
        const rstStr = rst ? ` ${C.dim}(${rst})${C.reset}` : "";
        return `${C.dim}${q.label}:${C.reset} ${qColor}${q.pct}%${C.reset}${rstStr}`;
      });
      secondary.push(formatted.join(" "));
    }

    const subagents = Array.isArray(d.subagents) ? d.subagents : [];
    const runningList = subagents.filter((s) => String(s?.status || "").toLowerCase() === "running");
    const runningSubs = runningList.length;
    if (runningSubs > 0) {
      if (!compact) {
        const names = [
          ...new Set(
            runningList.map((s) => stripCtrl(s?.role || s?.name || "").trim()).filter(Boolean)
          ),
        ];
        if (names.length > 0) {
          const shown =
            names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
          secondary.push(`${C.magenta}Sub:${runningSubs} (${shown})${C.reset}`);
        } else {
          secondary.push(`${C.magenta}Sub:${runningSubs}${C.reset}`);
        }
      } else {
        secondary.push(`${C.magenta}Sub:${runningSubs}${C.reset}`);
      }
    }

    const artCount = Math.floor(nonNegNum(d.artifact_count));
    if (artCount > 0) {
      secondary.push(`${C.cyan}Art:${artCount}${C.reset}`);
    }

    const taskCount = Math.floor(nonNegNum(d.task_count));
    if (taskCount > 0) {
      secondary.push(`${C.cyan}Tasks:${taskCount}${C.reset}`);
    }

    const queued = Math.floor(nonNegNum(d.pending_input_count));
    if (queued > 0) {
      secondary.push(`${C.yellow}Queued:${queued}${C.reset}`);
    }

    if (process.env.AGY_STATUS_SHOW_MODE === "1") {
      const mode = stripCtrl(d.cycle_mode || d.mode || "").trim();
      if (mode) {
        secondary.push(`${C.dim}Mode:${C.reset} ${mode}`);
      }
      const sandboxOn = Boolean(d.sandbox?.enabled ?? d.sandbox_enabled);
      if (sandboxOn) {
        secondary.push(`${C.dim}Sandbox:on${C.reset}`);
      }
    }

    if (gitInfo && gitInfo.branch) {
      const cleanBranch = stripCtrl(gitInfo.branch).trim();
      if (cleanBranch) {
        const stagedN = Math.floor(nonNegNum(gitInfo.staged));
        const unstagedN = Math.floor(nonNegNum(gitInfo.unstaged));
        const untrackedN = Math.floor(nonNegNum(gitInfo.untracked));
        const unmergedN = Math.floor(nonNegNum(gitInfo.unmerged));
        const aheadN = Math.floor(nonNegNum(gitInfo.ahead));
        const behindN = Math.floor(nonNegNum(gitInfo.behind));
        const aheadStr = aheadN > 0 ? ` ${C.cyan}↑${aheadN}${C.reset}` : "";
        const behindStr = behindN > 0 ? ` ${C.magenta}↓${behindN}${C.reset}` : "";
        const aheadBehind = `${aheadStr}${behindStr}`;
        let gitSegment = "";
        if (stagedN + unstagedN + untrackedN + unmergedN === 0) {
          gitSegment = `${C.dim}${C.green}${cleanBranch}${C.reset}${aheadBehind}`;
        } else {
          const base = `${C.bold}${C.yellow}${cleanBranch}*${C.reset}`;
          if (compact) {
            gitSegment = `${base}${aheadBehind}`;
          } else {
            const parts = [];
            if (stagedN > 0) parts.push(`+${stagedN}`);
            if (unstagedN > 0) parts.push(`~${unstagedN}`);
            if (untrackedN > 0) parts.push(`?${untrackedN}`);
            if (unmergedN > 0) parts.push(`${C.reset}${C.red}!${unmergedN}${C.reset}${C.dim}`);
            const counts = parts.length ? ` ${C.dim}(${parts.join(" ")})${C.reset}` : "";
            gitSegment = `${base}${counts}${aheadBehind}`;
          }
        }
        if (gitSegment) secondary.unshift(gitSegment);
      }
    }

    // 7. Width-aware layout (1 row wide, 2 rows narrow)
    const sep = ` ${C.dim}|${C.reset} `;
    const primaryParts =
      needsApproval || isToolRunning
        ? [ctxPart, cachePart, statePart]
        : [ctxPart, cachePart, timePart, statePart].filter(Boolean);
    const primaryLine = primaryParts.join(sep);

    if (!secondary.length) {
      process.stdout.write(`${primaryLine}\n`);
      return;
    }

    const secondaryLine = secondary.join(sep);
    const combined = `${primaryLine}${sep}${secondaryLine}`;
    const maxLen = width > 0 ? width - 2 : 130;

    if (stripAnsi(combined).length <= maxLen) {
      process.stdout.write(`${combined}\n`);
    } else {
      process.stdout.write(`${primaryLine}\n${secondaryLine}\n`);
    }
  } catch (err) {
    if (process.env.AGY_STATUS_DEBUG === "1") {
      try {
        process.stderr.write(`agy-status error: ${err && err.stack ? err.stack : String(err)}\n`);
      } catch {}
    }
    try {
      process.stdout.write("");
    } catch {}
  }
};

process.stdout.on("error", () => process.exit(0));
process.stdin.on("error", () => process.exit(0));

if (process.stdin.isTTY) {
  render("{}");
} else {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (stdinOverflow) return;
    if (raw.length + chunk.length > MAX_STDIN_BYTES) {
      stdinOverflow = true;
      raw = "";
      process.stdin.destroy();
      return;
    }
    raw += chunk;
  });
  process.stdin.on("end", () => {
    if (!stdinOverflow) render(raw);
  });
}

#!/usr/bin/env bun
// PreToolUse hook for Claude Code's Bash and Read tools.
// Exits 2 with a concise stderr redirect on forbidden anti-patterns; exits 0 otherwise.
// Modes via PEER_BASH_GUARD_MODE:
//   - "conductor" (default): blocks Gradle daemon=false, sleep/nohup polling loops, and exit-masking pipes.
//   - "worker": also blocks Bash file-inspection/search (cat/sed/head/nl/grep/rg/find, git grep),
//     inline python3 file-editing heredocs, and unbounded Read calls on logs, tool-results, or large files.

import { readFileSync, statSync } from "node:fs";

type HookInput = {
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string; offset?: number; limit?: number };
};

const MAX_WORKER_READ_BYTES = 25_000;
const MAX_WORKER_READ_LIMIT = 300;

const BUILD_OR_CLI =
  /(?:^|[\s;&|(])(?:git|gh|(?:\.\/)?gradlew|(?:scripts\/)?gates\.sh|(?:scripts\/)?e2e-run\.sh|(?:scripts\/)?e2e-shards\.sh|(?:scripts\/)?slot\.sh|(?:scripts\/)?it-preflight\.sh|(?:scripts\/)?create-it-tenants\.sh|(?:scripts\/)?e2e-template\.sh|check_docs_links\.py|bun|bunx|npm|npx|uv|docker|psql|curl|jq|mkdir|cp|mv|rm|chmod|kill|ps|pgrep|ls|wc|diff|peer\.ts|gate\.ts|unittest|pytest|cargo|rustc|java|javac)(?=\s|$)/;

export function checkCommand(cmd: string, mode: "conductor" | "worker"): string | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;

  // 1. Never disable the Gradle daemon when invoking Gradle / gates.sh.
  if (
    /(?:GRADLE_OPTS=[^\s;|&]*daemon=false|\b(?:\.\/)?gradlew\b[^\n]*(?:--no-daemon|-Dorg\.gradle\.daemon=false)|\bscripts\/gates\.sh\b[^\n]*daemon=false)/.test(
      trimmed,
    )
  ) {
    return "Blocked: keep the Gradle daemon warm (never set -Dorg.gradle.daemon=false or --no-daemon).";
  }

  // 2. Never use sleep/nohup polling loops.
  if (
    /\b(?:for|while|until)\b[^\n;]*;\s*do\b[^\n]*\bsleep\b/.test(trimmed) ||
    /\bnohup\b[^\n]*&/.test(trimmed) ||
    /\bsleep\s+\d+[^\n]*(?:gh\s+pr\s+checks|pgrep|tail|cat|grep)/.test(trimmed) ||
    /^\s*sleep\s+(?:[1-9]\d+|\d{3,})\b/.test(trimmed)
  ) {
    return "Blocked: never use sleep/nohup polling loops. Use Bash(run_in_background: true) + t3_background_wait (or end turn), or watch_pull_request for PR checks.";
  }

  // 2b. Never mask exit codes of gate.ts, gates.sh, e2e-run.sh, or ./gradlew by piping to tail/head/cut without pipefail.
  if (!/(?:^|[\s;&(])set\s+-[a-zA-Z]*o\s+pipefail\b/.test(trimmed)) {
    const guarded = /(?:(?:\b|\$)(?:gate\.ts|gate)\s+(?:verify-fast|exec)\b|(?:scripts\/)?gates\.sh\b|(?:scripts\/)?e2e-(?:run|shards)\.sh\b|\b(?:\.\/)?gradlew\b)/;
    for (const stmt of trimmed.split(/\s*(?:;|\n)\s*/)) {
      if (guarded.test(stmt) && /\|\s*(?:tail|head|cut)\b/.test(stmt)) {
        return "Blocked: piping gate.ts / gates.sh / e2e-run.sh / ./gradlew to tail/head/cut without `set -o pipefail` masks non-zero exit codes as 0. Drop the pipe (gate.ts already logs to exec-<k>.log) or prefix with `set -o pipefail;`.";
      }
    }
  }

  if (mode !== "worker") return null;

  // 3. Worker-only: block inline python3 file-editing heredocs / -c open/write_text.
  if (
    /\bpython3?\s+-\s*<</.test(trimmed) &&
    /(?:open\(|write_text|read_text|Path\()/.test(trimmed)
  ) {
    return "Blocked: use native Edit or Write instead of inline python3 file-editing scripts.";
  }

  // 4. Worker-only: block git grep and pure shell file inspection / search per chained segment so
  // `git status && cat Foo.java` cannot bypass the guard. Allow targeted log inspection
  // (grep/rg/head/tail on .log, /tmp/, or /evidence/ files).
  const segments = trimmed.split(/\s*(?:&&|\|\||;|\n)\s*/);
  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/^(?:cd\s+\S+\s*)/, "").trim();
    if (!seg) continue;
    if (/(?:^|\|\s*)git\s+(?:-[^\s]+\s+\S+\s+)*grep\b/.test(seg)) {
      return "Blocked: use native Grep instead of git grep.";
    }
    if (!/(?:^|\|\s*)(?:cat|sed|head|nl|rg|grep|find)\s/.test(seg)) continue;
    // Allow inspecting a redirected build/test log file with grep/rg/head/tail (never raw `cat` of a whole log).
    if (/^(?:rg|grep|head|tail)\s/.test(seg) && !/\b(?:cat|sed|nl)\b/.test(seg) && /(?:\.log\b|\/tmp\/|\/evidence\/)/.test(seg)) continue;
    if (BUILD_OR_CLI.test(seg)) continue;
    return "Blocked: use native Read (with line ranges), Grep, or Glob instead of shell cat/sed/head/nl/grep/rg/find.";
  }

  return null;
}

export function checkRead(
  input: { file_path?: string; offset?: number; limit?: number },
  mode: "conductor" | "worker",
): string | null {
  if (mode !== "worker") return null;
  const filePath = input.file_path?.trim();
  if (!filePath) return null;
  const limit = input.limit;
  const bounded = typeof limit === "number" && limit > 0 && limit <= MAX_WORKER_READ_LIMIT;

  if ((/\/tool-results\//.test(filePath) || /\.log$/i.test(filePath)) && !bounded) {
    return `Blocked: never Read a full tool-results or .log file into context. Use Grep to find the failure line, then Read with offset and limit <= ${MAX_WORKER_READ_LIMIT}.`;
  }

  if (bounded) return null;

  try {
    const st = statSync(filePath);
    if (st.isFile() && st.size > MAX_WORKER_READ_BYTES) {
      let lines = 0;
      const buf = readFileSync(filePath);
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 10) lines++;
      }
      return `Blocked: ${filePath} is ${Math.round(st.size / 1024)}KB (${lines} lines). Use Grep to locate the target symbol, then Read with offset and limit <= ${MAX_WORKER_READ_LIMIT}.`;
    }
  } catch {
    return null;
  }
  return null;
}

if (import.meta.main) {
  const raw = await Bun.stdin.text();
  let input: HookInput = {};
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }
  const mode = process.env.PEER_BASH_GUARD_MODE === "worker" ? "worker" : "conductor";
  let reason: string | null = null;
  if (input.tool_name === "Bash" || !input.tool_name) {
    reason = checkCommand(input.tool_input?.command ?? "", mode);
  } else if (input.tool_name === "Read") {
    reason = checkRead(input.tool_input ?? {}, mode);
  }
  if (reason) {
    console.error(reason);
    process.exit(2);
  }
}

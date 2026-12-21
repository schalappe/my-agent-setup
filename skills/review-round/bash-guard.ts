#!/usr/bin/env bun
// PreToolUse hook for Claude Code's Bash tool.
// Exits 2 with a concise stderr redirect on forbidden anti-patterns; exits 0 otherwise.
// Modes via PEER_BASH_GUARD_MODE:
//   - "conductor" (default): blocks Gradle daemon=false and sleep/nohup polling loops.
//   - "worker": also blocks Bash file-inspection/search (cat/sed/head/nl/grep/rg/find)
//     and inline python3 file-editing heredocs so workers use native Read/Grep/Glob/Edit/Write.

type HookInput = {
  tool_name?: string;
  tool_input?: { command?: string };
};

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

  // 4. Worker-only: block pure shell file inspection / search per chained segment so `git status && cat Foo.java`
  // cannot bypass the guard. Allow targeted log inspection (grep/rg/tail/head on .log or /tmp/ files).
  const segments = trimmed.split(/\s*(?:&&|\|\||;|\n)\s*/);
  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/^(?:cd\s+\S+\s*)/, "").trim();
    if (!seg) continue;
    if (!/(?:^|\|\s*)(?:cat|sed|head|nl|rg|grep|find)\s/.test(seg)) continue;
    if (BUILD_OR_CLI.test(seg)) continue;
    // Allow inspecting a redirected build/test log file with grep/rg/head (never raw `cat` of a whole log).
    if (/^(?:rg|grep|head)\s/.test(seg) && /(?:\.log\b|\/tmp\/|\/evidence\/)/.test(seg)) continue;
    return "Blocked: use native Read (with line ranges), Grep, or Glob instead of shell cat/sed/head/nl/grep/rg/find.";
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
  if (input.tool_name && input.tool_name !== "Bash") process.exit(0);
  const command = input.tool_input?.command ?? "";
  const mode = process.env.PEER_BASH_GUARD_MODE === "worker" ? "worker" : "conductor";
  const reason = checkCommand(command, mode);
  if (reason) {
    console.error(reason);
    process.exit(2);
  }
}

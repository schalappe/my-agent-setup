#!/usr/bin/env bun
// PreToolUse hook for Claude Code's Bash and Read tools.
// Exits 2 with a concise stderr redirect on forbidden anti-patterns; exits 0 otherwise.
// An input it cannot read is refused too: a guard that fails open protects nothing.
// Modes via PEER_BASH_GUARD_MODE:
//   - "conductor" (default): blocks sleep/nohup polling loops and commands that mask a gate's exit code.
//   - "worker": also blocks Bash file-inspection/search (cat/sed/head/tail/nl/awk/less/grep/rg/find, git grep),
//     inline python3 file-editing heredocs, and unbounded Read calls on logs, tool-results, or large files.

import { readFileSync, statSync } from "node:fs";
import { type Command, invocation, parseShell } from "./shell-commands";

type HookInput = {
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string; offset?: number; limit?: number };
};

const MAX_WORKER_READ_BYTES = 25_000;
const MAX_WORKER_READ_LIMIT = 300;

const FILE_READERS = new Set(["cat", "sed", "head", "tail", "nl", "grep", "rg", "find", "awk", "less", "more"]);
const LOG_READERS = new Set(["grep", "rg", "head", "tail", "awk"]);
const POLL_CHECKS = new Set(["pgrep", "tail", "cat", "grep"]);

const POLLING =
  "Blocked: never use sleep/nohup polling loops. Use Bash(run_in_background: true) + t3_background_wait (or end turn), or watch_pull_request for PR checks.";
const MASKED =
  "Blocked: a pipe without `set -o pipefail`, or `|| true`, hides the exit code of gate.ts / gates.sh / e2e-run.sh / ./gradlew. Drop it (gate.ts already logs to exec-<k>.log) or, for a pipe, prefix with `set -o pipefail;`.";

function sleepSeconds(duration = ""): number {
  const [, value, unit] = /^([\d.]+)([smhd]?)$/.exec(duration) ?? [];
  return Number(value ?? 0) * ({ m: 60, h: 3600, d: 86400 }[unit] ?? 1);
}

function checkPolling(commands: Command[]): string | null {
  let loops = 0;
  let slept = false;
  for (const [index, command] of commands.entries()) {
    const { name, args, wrappers } = invocation(command);
    if (command.words[0] === "do") loops++;
    if (command.words[0] === "done") loops--;
    if (wrappers.includes("nohup") && command.next === "&") return POLLING;
    if (name === "sleep") {
      if (loops > 0 || (index === 0 && sleepSeconds(args[0]) >= 10)) return POLLING;
      slept = true;
    } else if (slept && (POLL_CHECKS.has(name) || (name === "gh" && args[0] === "pr" && args[1] === "checks"))) {
      return POLLING;
    }
  }
  return null;
}

/** Whether a command is a build or gate whose exit code decides if the work is green. */
function isGate(command: Command): boolean {
  const words = command.words.map((word) => word.split("/").pop() ?? "");
  if (words.includes("--dry-run") || words.includes("--help")) return false;
  const { name, args } = invocation(command);
  if (/^(?:gradlew|gates\.sh|e2e-run\.sh|e2e-shards\.sh)$/.test(name)) return true;
  if (name === "bash" || name === "sh") return /(?:^|\/)(?:gradlew|gates\.sh|e2e-(?:run|shards)\.sh)$/.test(args[0] ?? "");
  const [script = "", action = ""] = name === "bun" ? args.filter((arg) => arg !== "run") : [name, ...args];
  return /(?:gate\.ts$|^\$)/.test(script) && /^(?:verify-fast|exec)$/.test(action);
}

function checkMaskedExit(commands: Command[]): string | null {
  let pipefail = false;
  for (const [index, command] of commands.entries()) {
    const { name, args } = invocation(command);
    if (name === "set" && args.includes("pipefail")) pipefail = !args.some((arg) => arg.startsWith("+"));
    if (!isGate(command)) continue;
    let last = index;
    while (commands[last].next === "|" && last + 1 < commands.length) last++;
    const keepsStatus = pipefail || commands[last + 1]?.words.some((word) => word.includes("PIPESTATUS"));
    if (last > index && !keepsStatus) return MASKED;
    if (commands[last].next === "||" && ["true", ":"].includes(commands[last + 1]?.words[0])) return MASKED;
  }
  return null;
}

/** Refuses shell file reads whose output reaches the context; filters on a pipe, captured output, and logs stay free. */
function checkWorkerCommand(command: Command): string | null {
  const { name, args, wrappers } = invocation(command);
  if (/^python3?$/.test(name)) {
    const inline = args.includes("-c") ? args.join(" ") : command.input;
    return /(?:open\(|write_text|read_text|Path\()/.test(inline)
      ? "Blocked: use native Read, Edit or Write instead of inline python3 file scripts."
      : null;
  }
  if (name === "git") {
    let at = 0;
    while (args[at]?.startsWith("-")) at += args[at] === "-C" || args[at] === "-c" ? 2 : 1;
    return args[at] === "grep" ? "Blocked: use native Grep instead of git grep." : null;
  }
  if (!FILE_READERS.has(name) || command.depth > 0) return null;
  if (name === "sed" && args.some((arg) => /^(?:-[a-zA-Z]*i|--in-place)/.test(arg))) {
    return "Blocked: use native Edit instead of sed -i.";
  }
  if (command.stage > 0 && !wrappers.includes("xargs")) return null;
  if (LOG_READERS.has(name) && args.some((arg) => /(?:\.log\b|\/tmp\/|\/evidence\/)/.test(arg))) return null;
  return "Blocked: use native Read (with line ranges), Grep, or Glob instead of shell cat/sed/head/tail/nl/awk/less/grep/rg/find.";
}

export function checkCommand(cmd: string, mode: "conductor" | "worker"): string | null {
  const commands = parseShell(cmd);
  const reason = checkPolling(commands) ?? checkMaskedExit(commands);
  if (reason || mode !== "worker") return reason;
  for (const command of commands) {
    const refusal = checkWorkerCommand(command);
    if (refusal) return refusal;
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
  } catch (error) {
    console.error(`Blocked: bash-guard.ts could not read the hook input: ${error}`);
    process.exit(2);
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

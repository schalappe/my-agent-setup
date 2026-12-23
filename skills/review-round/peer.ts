#!/usr/bin/env bun
// Runs one headless peer agent through the native Codex or Claude Code CLI, using its own login.
// The roles are fixed: Claude Opus 5.6 writes all code and fixes, verifies, and judges same-defect pairs;
// GPT-6.2 Sol reviews code, plans and tickets. Claude roles run at low; no peer runs above medium: the Effort type is the cap.
//
//   bun peer.ts --check [--model MODEL]
//       runs the peer once on a one-line prompt; prints `<engine> <model>` and exits 0, or says what failed and exits 1.
//   bun peer.ts --access read|full --trace FILE [--model MODEL] [--effort LEVEL] [--max-turns N] [--schema FILE] [--add-dir DIR]... [--env NAME]... < prompt > answer.json
//       one run from the current directory (defaults: gpt-6.2-sol; effort low for Claude, medium for Codex; `claude-*` runs through `claude -p`,
//       all other models through `codex exec`). FILE receives the raw JSONL trace (the evidence trace.ts and the review
//       gate read). The peer sees only the variables peerEnv allows, plus each --env NAME. Stdout gets {engine, model, is_error, result, structured_output, opened, tool_calls}.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Engine, readTrace, type Trace } from "./trace";

export type Access = "read" | "full";
export type Effort = "low" | "medium";
export type PeerOptions = { model?: string; effort?: Effort; maxTurns?: number };

export const EFFORTS: readonly Effort[] = ["low", "medium"];
export const REVIEW_PEER = { model: "gpt-6.2-sol", effort: "medium" as Effort };
export const SAME_DEFECT_PEER = { model: "claude-opus-5-6", effort: "low" as Effort };

const CLAUDE_TOOL_HYGIENE_PROMPT =
  "Use native Read (with offset/limit <= 300 on large files), Grep (never git grep), Glob, Edit, and Write for all file inspection, search, and editing; use Bash only for builds, tests, git, and CLIs—never cat/sed/head/nl/rg/git grep/python3 file loops. You are already running inside the target worktree; omit redundant `cd` prefixes. Redirect Gradle/test output to a log file and inspect only failures (`grep -n -C 5 'FAILURE\\|AssertionError' <log> | head -n 80` or `tail -n 60 <log>`); never Read a whole build log, tool-results file, large fixture, or PDF into context. Never disable the Gradle daemon (`-Dorg.gradle.daemon=false`).";

const DEFAULT_MAX_TURNS: Record<Access, number> = { read: 30, full: 75 };

// A peer reads issue, PR, and comment text that anyone may have written, so it gets no inherited secret: only what a
// shell, git, the build tools, and its own CLI login need. Anything else is an explicit --env NAME at the call.
const PEER_ENV = new Set([
  "HOME", "USER", "LOGNAME", "SHELL", "PATH", "PWD", "TERM", "LANG", "TZ", "TMPDIR",
  "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
  "SSH_AUTH_SOCK", "DBUS_SESSION_BUS_ADDRESS", // git push and gh logins
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS",
  "JAVA_HOME", "GRADLE_USER_HOME", "ANDROID_HOME", "DOCKER_HOST", "BUN_INSTALL", "CARGO_HOME", "RUSTUP_HOME",
]);
const PEER_ENV_PREFIXES = ["LC_", "GATE_", "KARI_"];
const ENGINE_ENV: Record<Engine, readonly string[]> = {
  claude: ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
  codex: ["CODEX_HOME", "CODEX_API_KEY", "OPENAI_API_KEY"],
};

export function peerEnv(engine: Engine, source: Record<string, string | undefined>, extra: readonly string[] = []): Record<string, string> {
  const missing = extra.filter((name) => source[name] === undefined);
  if (missing.length > 0) throw new Error(`--env ${missing.join(", ")}: not set`);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const allowed = PEER_ENV.has(name) || PEER_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
    if (allowed || ENGINE_ENV[engine].includes(name) || extra.includes(name)) env[name] = value;
  }
  return { ...env, PEER_BASH_GUARD_MODE: "worker", ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
}

export function engineForModel(model: string): Engine {
  return /^(claude-|opus$|sonnet$|haiku$)/.test(model) ? "claude" : "codex";
}

export function defaultEffort(model: string): Effort {
  return engineForModel(model) === "claude" ? "low" : REVIEW_PEER.effort;
}

type Options = { check: boolean; access?: Access; trace?: string; model: string; effort?: Effort; maxTurns?: number; schema?: string; addDirs: string[]; env: string[] };

function parseArgs(argv: string[]): Options {
  const options: Options = { check: false, model: REVIEW_PEER.model, addDirs: [], env: [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      return next;
    };
    if (flag === "--check") options.check = true;
    else if (flag === "--access") options.access = value() as Access;
    else if (flag === "--trace") options.trace = value();
    else if (flag === "--model") options.model = value();
    else if (flag === "--effort") options.effort = value() as Effort;
    else if (flag === "--max-turns") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new Error("--max-turns must be a positive integer");
      options.maxTurns = n;
    }
    else if (flag === "--schema") options.schema = value();
    else if (flag === "--add-dir") options.addDirs.push(value());
    else if (flag === "--env") options.env.push(value());
    else throw new Error(`unknown argument ${flag}`);
  }
  if (options.effort !== undefined && !EFFORTS.includes(options.effort)) throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
  if (!options.check) {
    if (!["read", "full"].includes(options.access ?? "")) throw new Error("--access must be read or full");
    if (!options.trace) throw new Error("--trace FILE is required");
  }
  return options;
}

async function command(access: Access, model: string, effort: Effort, schemaPath?: string, addDirs: string[] = [], maxTurns?: number): Promise<string[]> {
  if (engineForModel(model) === "claude") {
    const schema = schemaPath ? await readFile(schemaPath, "utf8") : undefined;
    const turnCap = maxTurns ?? DEFAULT_MAX_TURNS[access];
    return [
      "claude", "-p", "--model", model, "--effort", effort,
      "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands",
      "--max-turns", String(turnCap),
      ...(access === "read"
        ? ["--permission-mode", "plan", "--tools", "Read,Grep,Glob"]
        : ["--dangerously-skip-permissions", "--tools", "Read,Grep,Glob,Edit,Write,Bash", "--append-system-prompt", CLAUDE_TOOL_HYGIENE_PROMPT]),
      ...addDirs.flatMap((dir) => ["--add-dir", dir]),
      ...(schema ? ["--json-schema", schema] : []),
    ];
  }
  return [
    "codex", "exec", "-m", model, "-c", `model_reasoning_effort="${effort}"`,
    "--json", "--ephemeral", "--skip-git-repo-check",
    ...(access === "read" ? ["-s", "read-only"] : ["--dangerously-bypass-approvals-and-sandbox"]),
    ...addDirs.flatMap((dir) => ["--add-dir", dir]),
    ...(schemaPath ? ["--output-schema", schemaPath] : []),
    "-",
  ];
}

// One run from cwd (default: the current directory); the raw trace goes to traceFile.
export async function runPeer(
  access: Access,
  prompt: string,
  traceFile: string,
  schemaPath?: string,
  cwd?: string,
  peer: PeerOptions = {},
  addDirs: string[] = [],
  extraEnv: string[] = [],
): Promise<{ exit: number; trace: Trace }> {
  const model = peer.model ?? REVIEW_PEER.model;
  const effort = peer.effort ?? defaultEffort(model);
  // A Bun.file stdout writes from the start without truncating, so a rerun would leave the tail of the previous
  // run's trace behind, and its reads and answer would count as this run's.
  await rm(traceFile, { force: true });
  const child = Bun.spawn(await command(access, model, effort, schemaPath, addDirs, peer.maxTurns), {
    cwd,
    env: peerEnv(engineForModel(model), process.env, extraEnv),
    stdin: new Blob([prompt]),
    stdout: Bun.file(traceFile),
    stderr: "inherit",
  });
  const exit = await child.exited;
  return { exit, trace: readTrace(await Bun.file(traceFile).text()) };
}

// A real one-line run through the same launch path as a review: a CLI's status command can report a login whose token
// no longer refreshes, and a sandboxed Codex thread blocks the peer's network only when it runs.
async function check(model: string): Promise<void> {
  const engine = engineForModel(model);
  const dir = await mkdtemp(join(tmpdir(), "peer-check-"));
  try {
    const { exit, trace } = await runPeer("read", "Reply with the word ok.", join(dir, "trace.jsonl"), undefined, undefined, { model, effort: "low" });
    if (exit !== 0 || trace.isError) {
      const sandbox = engine === "codex" && process.env.CODEX_SANDBOX ? "; this Codex thread runs in a sandbox: run it in full access" : "";
      throw new Error(`${engine} ${model} failed its check run (exit ${exit}): ${trace.text || "no answer"}${sandbox}`);
    }
    console.log(`${engine} ${model}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.check) await check(options.model);
    else {
      const prompt = await Bun.stdin.text();
      const { exit, trace } = await runPeer(options.access!, prompt, options.trace!, options.schema, undefined, {
        model: options.model,
        effort: options.effort,
        maxTurns: options.maxTurns,
      }, options.addDirs, options.env);
      console.log(
        JSON.stringify({
          engine: engineForModel(options.model),
          model: options.model,
          is_error: trace.isError || exit !== 0,
          result: trace.text,
          structured_output: options.schema ? trace.output : undefined,
          opened: trace.opened,
          tool_calls: trace.toolCalls,
        }),
      );
      if (exit !== 0) process.exit(exit);
    }
  } catch (error) {
    console.error(`peer: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

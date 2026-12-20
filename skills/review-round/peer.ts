#!/usr/bin/env bun
// Runs one headless peer agent through the native Codex or Claude Code CLI, using its own login.
// The roles are fixed: Claude Opus 5.5 writes all code and fixes; GPT-6.2 Sol reviews code,
// plans and tickets, verifies, and judges same-defect pairs. No peer runs above
// medium: the Effort type is the cap.
//
//   bun peer.ts --check [--model MODEL]
//       runs the peer once on a one-line prompt; prints `<engine> <model>` and exits 0, or says what failed and exits 1.
//   bun peer.ts --access read|shell|full --trace FILE [--model MODEL] [--effort LEVEL] [--max-turns N] [--schema FILE] [--add-dir DIR]... < prompt > answer.json
//       one run from the current directory (defaults: gpt-6.2-sol, effort medium; `claude-*` runs through `claude -p`,
//       all other models through `codex exec`). FILE receives the raw JSONL trace (the evidence trace.ts and the review
//       gate read). Stdout gets {engine, model, is_error, result, structured_output, opened, tool_calls}.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Engine, readTrace, type Trace } from "./trace";

export type Access = "read" | "shell" | "full";
export type Effort = "low" | "medium";
export type PeerOptions = { model?: string; effort?: Effort; maxTurns?: number };

export const EFFORTS: readonly Effort[] = ["low", "medium"];
export const REVIEW_PEER = { model: "gpt-6.2-sol", effort: "medium" as Effort };
export const SAME_DEFECT_PEER = { model: "gpt-6.2-sol", effort: "medium" as Effort };

const CLAUDE_TOOL_HYGIENE_PROMPT =
  "Use native Read (with line ranges), Grep, Glob, Edit, and Write for all file inspection, search, and editing; use Bash only for builds, tests, git, and CLIs—never cat/sed/head/nl/rg/python3 file loops. You are already running inside the target worktree; omit redundant `cd` prefixes. Redirect Gradle/test output to a log file and inspect only failures (`grep -n -C 5 'FAILURE\\|AssertionError' <log> | head -n 80` or `tail -n 60 <log>`); never Read a whole build log, large fixture, or PDF into context. Never disable the Gradle daemon (`-Dorg.gradle.daemon=false`).";

const BASH_GUARD_SETTINGS = JSON.stringify({
  hooks: {
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [{ type: "command", command: `PEER_BASH_GUARD_MODE=worker bun ${join(import.meta.dir, "bash-guard.ts")}` }],
      },
    ],
  },
});

export function engineForModel(model: string): Engine {
  return /^(claude-|opus$|sonnet$|haiku$)/.test(model) ? "claude" : "codex";
}

type Options = { check: boolean; access?: Access; trace?: string; model: string; effort: Effort; maxTurns?: number; schema?: string; addDirs: string[] };

function parseArgs(argv: string[]): Options {
  const options: Options = { check: false, model: REVIEW_PEER.model, effort: REVIEW_PEER.effort, addDirs: [] };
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
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!EFFORTS.includes(options.effort)) throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
  if (!options.check) {
    if (!["read", "shell", "full"].includes(options.access ?? "")) throw new Error("--access must be read, shell, or full");
    if (!options.trace) throw new Error("--trace FILE is required");
  }
  return options;
}

async function command(access: Access, model: string, effort: Effort, schemaPath?: string, addDirs: string[] = [], maxTurns?: number): Promise<string[]> {
  if (engineForModel(model) === "claude") {
    const schema = schemaPath ? await readFile(schemaPath, "utf8") : undefined;
    return [
      "claude", "-p", "--model", model, "--effort", effort,
      "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      ...(maxTurns ? ["--max-turns", String(maxTurns)] : []),
      ...(access === "read"
        ? ["--permission-mode", "plan", "--tools", "Read,Grep,Glob"]
        : access === "shell"
          ? ["--dangerously-skip-permissions", "--tools", "Read,Grep,Glob,Bash", "--append-system-prompt", CLAUDE_TOOL_HYGIENE_PROMPT, "--settings", BASH_GUARD_SETTINGS]
          : ["--dangerously-skip-permissions", "--append-system-prompt", CLAUDE_TOOL_HYGIENE_PROMPT, "--settings", BASH_GUARD_SETTINGS]),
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
): Promise<{ exit: number; trace: Trace }> {
  const model = peer.model ?? REVIEW_PEER.model;
  const effort = peer.effort ?? REVIEW_PEER.effort;
  // A Bun.file stdout writes from the start without truncating, so a rerun would leave the tail of the previous
  // run's trace behind, and its reads and answer would count as this run's.
  await rm(traceFile, { force: true });
  const child = Bun.spawn(await command(access, model, effort, schemaPath, addDirs, peer.maxTurns), {
    cwd,
    env: {
      ...process.env,
      PEER_BASH_GUARD_MODE: "worker",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? "35",
    },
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
      }, options.addDirs);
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

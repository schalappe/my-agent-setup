import { expect, test } from "bun:test";
import { openedFile, patchHeader, printedText, readTrace } from "./trace";

// A headless `codex exec --json` run: each command is an `item.completed` command_execution, then `agent_message` and
// `turn.completed`.
type CodexCmd = { command: string; output: string; exitCode?: number };
const codexRun = (commands: CodexCmd[], answer = '{"findings": []}', { completed = true, failed = false, error = "" } = {}) =>
  [
    JSON.stringify({ type: "thread.started", thread_id: "t1" }),
    ...commands.map((cmd, index) =>
      JSON.stringify({
        type: "item.completed",
        item: { id: `c${index}`, type: "command_execution", command: cmd.command, aggregated_output: cmd.output, exit_code: cmd.exitCode ?? 0 },
      }),
    ),
    ...(answer ? [JSON.stringify({ type: "item.completed", item: { id: "a1", type: "agent_message", text: answer } })] : []),
    ...(failed ? [JSON.stringify({ type: "turn.failed", error: { message: error || "failed" } })] : []),
    ...(completed ? [JSON.stringify({ type: "turn.completed" })] : []),
  ].join("\n");

// A headless `claude -p --output-format stream-json --verbose` run.
type ClaudeCall = { name: string; input: Record<string, unknown>; output: string; isError?: boolean };
const claudeRun = (
  calls: ClaudeCall[],
  answer = '{"findings": []}',
  { isError = false, subtype = "success", structuredOutput = undefined as unknown, hasResult = true } = {},
) =>
  [
    ...calls.flatMap((call, index) => [
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `u${index}`, name: call.name, input: call.input }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `u${index}`, is_error: call.isError ?? false, content: call.output }] } }),
    ]),
    ...(hasResult
      ? [JSON.stringify({ type: "result", subtype, is_error: isError, result: answer, ...(structuredOutput === undefined ? {} : { structured_output: structuredOutput }) })]
      : []),
  ].join("\n");

const patch = "diff --git a/a.py b/a.py\n+x = 1\n";
const bundle = "/r/round-1/slice-A.patch";
const bundleText = `${patchHeader("a.py")}\n${patch}\n${patchHeader("b.py")}\ndiff --git a/b.py b/b.py\n+y = 1\n`;

test("a headless Codex run reads its answer, tool calls, and what commands returned", () => {
  const trace = readTrace(codexRun([{ command: `cat ${bundle}`, output: bundleText }]));
  expect(trace.isError).toBe(false);
  expect(trace.output).toEqual({ findings: [] });
  expect(trace.toolCalls).toBe(1);
  expect(printedText(trace.printed, patch)).toBe(true);
});

test("a Codex patch counts only when its whole text came back from a zero-exit command", () => {
  const printed = (cmd: CodexCmd) => printedText(readTrace(codexRun([cmd])).printed, patch);
  expect(printed({ command: 'for f in p/*.patch; do cat "$f"; done', output: `x\n${patch}y` })).toBe(true);
  expect(printed({ command: `head -n 1 ${bundle}`, output: patchHeader("a.py") })).toBe(false);
  expect(printed({ command: `true || cat ${bundle}`, output: "" })).toBe(false);
  expect(printed({ command: `cat ${bundle} > /dev/null`, output: "" })).toBe(false);
  expect(printed({ command: `cat ${bundle}`, output: bundleText, exitCode: 1 })).toBe(false);
  expect(printedText([], "")).toBe(false);
});

test("a Codex run that never completes or fails is an error, and keeps the error message", () => {
  expect(readTrace(codexRun([], '{"findings": []}', { completed: false })).isError).toBe(true);
  const failed = readTrace(codexRun([], "", { completed: false, failed: true, error: "401 unauthorized" }));
  expect(failed.isError).toBe(true);
  expect(failed.text).toBe("401 unauthorized");
});

test("a headless Claude run reads whole Read calls, Bash outputs, and structured_output", () => {
  const trace = readTrace(
    claudeRun(
      [
        { name: "Read", input: { file_path: "/wt/src/a.ts" }, output: "const a = 1;\n" },
        { name: "Bash", input: { command: `cat ${bundle}` }, output: bundleText },
      ],
      "",
      { structuredOutput: { findings: [] } },
    ),
  );
  expect(trace.isError).toBe(false);
  expect(trace.output).toEqual({ findings: [] });
  expect(trace.toolCalls).toBe(2);
  expect(openedFile(trace.opened, "src/a.ts")).toBe(true);
  expect(printedText(trace.printed, "const a = 1;")).toBe(true);
  expect(printedText(trace.printed, patch)).toBe(true);
});

test("a partial, truncated, or errored Claude Read proves nothing, and failed runs are errors", () => {
  const trace = readTrace(
    claudeRun([
      { name: "Read", input: { file_path: "/wt/a.ts", offset: 5 }, output: "x" },
      { name: "Read", input: { file_path: "/wt/b.ts", limit: 10 }, output: "x" },
      { name: "Read", input: { file_path: "/wt/c.ts" }, output: "x", isError: true },
    ]),
  );
  expect(trace.opened).toEqual([]);
  expect(trace.printed).toEqual([]);
  expect(trace.toolCalls).toBe(3);
  expect(readTrace(claudeRun([], "err", { isError: true })).isError).toBe(true);
  expect(readTrace(claudeRun([], "", { hasResult: false })).isError).toBe(true);
});

const t3Command = (position: number, command: string, output = "", status = "completed") => ({
  position,
  type: "command_execution",
  status,
  text: `$ ${command}${output ? `\n${output}` : ""}`,
});
const t3Answer = (position: number, text = '{"findings": []}') => ({ position, type: "assistant_message", status: "completed", text });
const t3Page = (items: unknown[], status = "completed", providerInstanceId = "codex") => ({ thread: { providerInstanceId, status }, items });
const t3Read = (position: number, input: Record<string, unknown>, output: string, status = "completed", isError?: boolean) => ({
  position,
  type: "dynamic_tool",
  title: "Read",
  status,
  text: JSON.stringify({ toolName: "Read", input, output, ...(isError === undefined ? {} : { isError }) }),
});

test("a single pretty-printed T3 Codex activity dump reads its command output and answer", () => {
  const trace = readTrace(JSON.stringify(t3Page([t3Command(1, `cat ${bundle}`, bundleText), t3Answer(2)]), null, 2));
  expect(printedText(trace.printed, patch)).toBe(true);
  expect(trace.output).toEqual({ findings: [] });
  expect(trace.toolCalls).toBe(1);
  expect(trace.isError).toBe(false);
});

test("a multi-page T3 dump merges items in order, deduplicating repeated positions", () => {
  const jsonl = [
    JSON.stringify(t3Page([t3Command(1, "cat a.ts", "A"), t3Command(2, "cat b.ts", "B")], "running")),
    JSON.stringify(t3Page([t3Command(2, "cat b.ts", "B"), t3Answer(3, "first"), t3Answer(4)])),
  ].join("\n");
  const trace = readTrace(jsonl);
  expect(trace.printed).toEqual(["A", "B"]);
  expect(trace.toolCalls).toBe(2);
  expect(trace.output).toEqual({ findings: [] });
  expect(trace.isError).toBe(false);
});

test("a failed T3 command prints nothing, and its command line never counts as output", () => {
  const trace = readTrace(
    JSON.stringify(t3Page([t3Command(1, `cat ${bundle}`, bundleText, "failed"), t3Command(2, `echo '${patch.trim()}' >/dev/null`), t3Answer(3)])),
  );
  expect(printedText(trace.printed, patch)).toBe(false);
  expect(trace.toolCalls).toBe(2);
});

test("a T3 thread whose last page is not completed, or that ran on Pi/unknown provider, is an error", () => {
  expect(readTrace([JSON.stringify(t3Page([t3Answer(1)])), JSON.stringify(t3Page([], "failed"))].join("\n")).isError).toBe(true);
  expect(readTrace(JSON.stringify(t3Page([t3Answer(1)], "completed", "pi"))).isError).toBe(true);
  expect(readTrace(JSON.stringify(t3Page([t3Answer(1)], "completed", "claudeAgent"))).isError).toBe(false);
});

test("a T3 Claude Read tool's whole-file read opens the file and prints its text", () => {
  const trace = readTrace(
    JSON.stringify(
      t3Page([t3Read(1, { file_path: bundle, offset: 1, limit: null }, bundleText), t3Read(2, { file_path: "/w/c.ts" }, "c\n"), t3Answer(3)], "completed", "claudeAgent"),
    ),
  );
  expect(trace.opened).toEqual([bundle, "/w/c.ts"]);
  expect(printedText(trace.printed, patch)).toBe(true);
  expect(trace.toolCalls).toBe(2);
  expect(trace.isError).toBe(false);
});

test("a partial, truncated, failed, or errored T3 Read proves nothing", () => {
  const items = [
    t3Read(1, { file_path: "/w/a.ts", offset: 40 }, "x\n"),
    t3Read(2, { file_path: "/w/b.ts", limit: 10 }, "x\n"),
    t3Read(3, { file_path: "/w/c.ts" }, "x\n\n[120 more lines in file. Use offset=11 to continue.]"),
    t3Read(4, { file_path: "/w/d.ts" }, "x\n", "failed"),
    t3Read(5, { file_path: "/w/e.ts" }, "ENOENT", "completed", true),
    { position: 6, type: "dynamic_tool", title: "Read", status: "completed", text: '{"toolName":"Read","input":{"pa' },
    t3Answer(7),
  ];
  const trace = readTrace(JSON.stringify(t3Page(items, "completed", "claudeAgent")));
  expect(trace.opened).toEqual([]);
  expect(trace.printed).toEqual([]);
  expect(trace.toolCalls).toBe(6);
});

test("openedFile matches an absolute path or a repo-relative one read from the worktree", () => {
  expect(openedFile(["/wt/src/a.ts"], "src/a.ts")).toBe(true);
  expect(openedFile(["/wt/src/a.ts"], "/wt/src/a.ts")).toBe(true);
  expect(openedFile(["/wt/src/a.ts"], "a.tsx")).toBe(false);
  expect(openedFile(["/wt/xsrc/a.ts"], "src/a.ts")).toBe(false);
});

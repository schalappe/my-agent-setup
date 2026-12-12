import { expect, test } from "bun:test";
import { openedFile, patchHeader, printedText, readTrace } from "./trace";

// A headless `pi -p --mode json` run: each tool call is a start event with its args and an end event with its result,
// then the final assistant message and `agent_settled`. `output` is what the model saw (result.content); `structured`
// stands for bash's structuredContent.output, which can hold more.
type PiCall = { tool: string; args: Record<string, unknown>; output: string; isError?: boolean; exitCode?: number; structured?: string };
const piRun = (calls: PiCall[], answer = '{"findings": []}', { stopReason = "stop", aborted = false, settled = true } = {}) =>
  [
    JSON.stringify({ type: "session", version: 3, id: "s", cwd: "/wt" }),
    ...calls.flatMap((call, index) => [
      JSON.stringify({ type: "tool_execution_start", toolCallId: `c${index}`, toolName: call.tool, args: call.args }),
      JSON.stringify({
        type: "tool_execution_end",
        toolCallId: `c${index}`,
        toolName: call.tool,
        isError: call.isError ?? false,
        result: {
          content: [{ type: "text", text: call.output }],
          structuredContent: call.tool === "bash" ? { output: call.structured ?? call.output, exit_code: call.exitCode ?? 0 } : call.output,
        },
      }),
    ]),
    JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: answer }], stopReason } }),
    ...(settled ? [JSON.stringify({ type: "agent_settled", aborted })] : []),
  ].join("\n");

const bash = (command: string, output: string, extra: Partial<PiCall> = {}): PiCall => ({ tool: "bash", args: { command }, output, ...extra });
const read = (args: Record<string, unknown>, output: string, extra: Partial<PiCall> = {}): PiCall => ({ tool: "read", args, output, ...extra });

const patch = "diff --git a/a.py b/a.py\n+x = 1\n";
const bundle = "/r/round-1/slice-A.patch";
const bundleText = `${patchHeader("a.py")}\n${patch}\n${patchHeader("b.py")}\ndiff --git a/b.py b/b.py\n+y = 1\n`;

test("a headless Pi run reads its answer, tool calls, whole reads, and what bash returned", () => {
  const trace = readTrace(piRun([read({ path: "src/a.ts", offset: null, limit: null }, "const a = 1;\n"), bash(`cat ${bundle}`, bundleText)]));
  expect(trace.isError).toBe(false);
  expect(trace.output).toEqual({ findings: [] });
  expect(trace.toolCalls).toBe(2);
  expect(openedFile(trace.opened, "src/a.ts")).toBe(true);
  expect(printedText(trace.printed, "const a = 1;")).toBe(true);
  expect(printedText(trace.printed, patch)).toBe(true);
});

test("a patch counts only when its whole text came back, however the command named it", () => {
  const printed = (call: PiCall) => printedText(readTrace(piRun([call])).printed, patch);
  expect(printed(bash('for f in p/*.patch; do cat "$f"; done', `x\n${patch}y`))).toBe(true);
  expect(printed(bash(`head -n 1 ${bundle}`, patchHeader("a.py")))).toBe(false);
  expect(printed(bash(`true || cat ${bundle}`, ""))).toBe(false);
  expect(printed(bash(`cat ${bundle} > /dev/null`, ""))).toBe(false);
  expect(printed(bash(`cat ${bundle}`, bundleText, { exitCode: 1 }))).toBe(false);
  expect(printed(bash(`cat ${bundle}`, bundleText.slice(0, 30), { structured: bundleText }))).toBe(false);
  expect(printedText([], "")).toBe(false);
});

test("a partial, truncated, oversized-line, or errored Pi read proves nothing", () => {
  const trace = readTrace(
    piRun([
      read({ path: "a.ts", offset: 5 }, "x"),
      read({ path: "b.ts", limit: 10 }, "x"),
      read({ path: "c.ts" }, "x\n\n[9 more lines in file. Use offset=3 to continue.]"),
      read({ path: "d.ts" }, "[Line 1 is 80KB, exceeds 50KB limit. Use bash: sed -n '1p' d.ts | head -c 51200]"),
      read({ path: "e.ts" }, "x", { isError: true }),
    ]),
  );
  expect(trace.opened).toEqual([]);
  expect(trace.printed).toEqual([]);
  expect(trace.toolCalls).toBe(5);
});

test("a Pi run that never settles, aborts, or ends on an error is an error, and keeps the error message", () => {
  expect(readTrace(piRun([], "{}", { settled: false })).isError).toBe(true);
  expect(readTrace(piRun([], "{}", { aborted: true })).isError).toBe(true);
  const failed = readTrace(
    [
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 unauthorized" } }),
      JSON.stringify({ type: "agent_settled", aborted: false }),
    ].join("\n"),
  );
  expect(failed.isError).toBe(true);
  expect(failed.text).toBe("401 unauthorized");
});

const t3Command = (position: number, command: string, output = "", status = "completed") => ({
  position,
  type: "command_execution",
  status,
  text: `$ ${command}${output ? `\n${output}` : ""}`,
});
const t3Answer = (position: number, text = '{"findings": []}') => ({ position, type: "assistant_message", status: "completed", text });
const t3Page = (items: unknown[], status = "completed", providerInstanceId = "pi") => ({ thread: { providerInstanceId, status }, items });
const t3Read = (position: number, input: Record<string, unknown>, output: string, status = "completed", isError?: boolean) => ({
  position,
  type: "dynamic_tool",
  title: "read",
  status,
  text: JSON.stringify({ toolName: "read", input, output, ...(isError === undefined ? {} : { isError }) }),
});

test("a single pretty-printed T3 activity dump reads its command output and answer", () => {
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

test("a T3 thread whose last page is not completed, or that ran on another provider, is an error", () => {
  expect(readTrace([JSON.stringify(t3Page([t3Answer(1)])), JSON.stringify(t3Page([], "failed"))].join("\n")).isError).toBe(true);
  expect(readTrace(JSON.stringify(t3Page([t3Answer(1)], "completed", "codex"))).isError).toBe(true);
});

test("a T3 Pi read tool's whole-file read opens the file and prints its text", () => {
  const trace = readTrace(
    JSON.stringify(t3Page([t3Read(1, { path: bundle, offset: 1, limit: null }, bundleText), t3Read(2, { path: "/w/c.ts" }, "c\n"), t3Answer(3)])),
  );
  expect(trace.opened).toEqual([bundle, "/w/c.ts"]);
  expect(printedText(trace.printed, patch)).toBe(true);
  expect(trace.toolCalls).toBe(2);
});

test("a partial, truncated, failed, or errored T3 Pi read proves nothing, nor does codemode", () => {
  const items = [
    t3Read(1, { path: "/w/a.ts", offset: 40 }, "x\n"),
    t3Read(2, { path: "/w/b.ts", limit: 10 }, "x\n"),
    t3Read(3, { path: "/w/c.ts" }, "x\n\n[120 more lines in file. Use offset=11 to continue.]"),
    t3Read(4, { path: "/w/d.ts" }, "x\n", "failed"),
    t3Read(5, { path: "/w/e.ts" }, "ENOENT", "completed", true),
    {
      position: 6,
      type: "dynamic_tool",
      title: "codemode",
      status: "completed",
      text: JSON.stringify({ toolName: "codemode", input: { code: "tools.read({path:'/w/f.ts'})" }, output: "f\n" }),
    },
    { position: 7, type: "dynamic_tool", title: "read", status: "completed", text: '{"toolName":"read","input":{"pa' },
    t3Answer(8),
  ];
  const trace = readTrace(JSON.stringify(t3Page(items)));
  expect(trace.opened).toEqual([]);
  expect(trace.printed).toEqual([]);
  expect(trace.toolCalls).toBe(7);
});

test("openedFile matches an absolute path or a repo-relative one read from the worktree", () => {
  expect(openedFile(["/wt/src/a.ts"], "src/a.ts")).toBe(true);
  expect(openedFile(["/wt/src/a.ts"], "/wt/src/a.ts")).toBe(true);
  expect(openedFile(["/wt/src/a.ts"], "a.tsx")).toBe(false);
  expect(openedFile(["/wt/xsrc/a.ts"], "src/a.ts")).toBe(false);
});

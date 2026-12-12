// Reads the trace of one peer run into the facts the skills act on: the files the agent opened, its final answer, how
// many tool calls it made, and whether it failed. Every peer runs through Pi, so there are two formats:
//   headless  `pi -p --mode json` (peer.ts): `tool_execution_start|end` events, `message_end` messages, a final
//             `agent_settled`.
//   t3        `t3_thread_read(view: "activity")` of a Pi child run via delegate_task: one JSON object, or JSONL with one
//             page per line, each `{ thread, items }`. A shell command is a `command_execution` item whose first text
//             line is the command and the rest its output; a `read` call is a `dynamic_tool` item whose text is JSON
//             `{ toolName, input, output }` (readPiTool).
// The gate counts a file as read only on proof that the model saw it whole: a whole-file read by Pi's `read` tool
// (`opened`), or the file's whole text in what a tool call returned to the model (`printed`). The words of a shell
// command prove nothing, since `head -1 x`, `true || cat x`, and `cat x > /dev/null` name a file without showing it.
// Truncated output proves nothing either: it lacks the text the gate looks for, and a truncated read is not whole.

// One whole-file read: the path as written and what the read returned.
type WholeRead = { path: string; output: string };

export type Trace = {
  // The paths read whole by the `read` tool, as written.
  opened: string[];
  // What each successful bash command and each whole read returned to the model: a file whose whole text appears in
  // one was printed, however the command named it (a glob, a loop, a pipe).
  printed: string[];
  text: string;
  output: unknown;
  toolCalls: number;
  isError: boolean;
};

type Event = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isString = (value: unknown): value is string => typeof value === "string";

export function parseEvents(jsonl: string): Event[] {
  return jsonl
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return []; // a line cut by a crash or a stray log line; the missing final event reports the failure
      }
    })
    .filter(isObject);
}

// A final answer given as JSON, possibly inside a code fence. undefined when it is not JSON.
export function parseJsonAnswer(text: string): unknown {
  const fenced = text.trim().match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
  try {
    return JSON.parse(fenced ? fenced[1] : text);
  } catch {
    return undefined;
  }
}

export function readTrace(text: string): Trace {
  const pages = t3Pages(text);
  return pages ? readT3(pages) : readHeadless(parseEvents(text));
}

type T3Page = { thread: Record<string, unknown>; items: unknown[] };

const isT3Page = (value: unknown): value is T3Page =>
  isObject(value) && isObject(value.thread) && Array.isArray(value.items);

// The pages of a T3 activity dump, or undefined when the text is not one. A single object may be pretty-printed, so the
// whole text is tried before its lines.
function t3Pages(text: string): T3Page[] | undefined {
  try {
    const whole = JSON.parse(text) as unknown;
    return isT3Page(whole) ? [whole] : undefined;
  } catch {
    // not one JSON value: JSONL, read line by line below
  }
  const events = parseEvents(text);
  return events.length > 0 && events.every(isT3Page) ? events : undefined;
}

// What the gate collects from each successful tool call, in call order.
class Evidence {
  opened: string[] = [];
  printed: string[] = [];

  read(read: WholeRead | undefined): void {
    if (!read) return;
    this.opened.push(read.path);
    this.printed.push(read.output);
  }

  command(output: string): void {
    if (output) this.printed.push(output);
  }
}

function readT3(pages: T3Page[]): Trace {
  // Pages may overlap; a repeated position keeps its latest copy, in the place it first appeared.
  const byPosition = new Map<unknown, Record<string, unknown>>();
  const unpositioned: Record<string, unknown>[] = [];
  for (const item of pages.flatMap((page) => page.items).filter(isObject)) {
    if (typeof item.position === "number") byPosition.set(item.position, item);
    else unpositioned.push(item);
  }
  const items = [...byPosition.values(), ...unpositioned];
  const commands = items.filter((item) => item.type === "command_execution" && isString(item.text));
  const tools = items.filter((item) => item.type === "dynamic_tool" && isString(item.text));
  const evidence = new Evidence();
  for (const item of commands.filter((command) => command.status === "completed")) {
    const text = item.text as string;
    const newline = text.indexOf("\n");
    evidence.command(newline === -1 ? "" : text.slice(newline + 1));
  }
  for (const item of tools.filter((tool) => tool.status === "completed")) evidence.read(readPiTool(item.text as string));
  const answer = items.findLast(
    (item) => item.type === "assistant_message" && item.status === "completed" && isString(item.text),
  );
  const text = isString(answer?.text) ? answer.text : "";
  return {
    ...evidence,
    text,
    output: parseJsonAnswer(text),
    toolCalls: commands.length + tools.length,
    // A dump from another provider is no Pi run: its evidence is not checked, so it never passes.
    isError: pages[pages.length - 1].thread.status !== "completed" || pages.some((page) => page.thread.providerInstanceId !== "pi"),
  };
}

// A whole-file read by Pi's `read` tool from a T3 item text, or undefined. Any other tool (codemode, which may read
// through tools.read) proves nothing.
export function readPiTool(text: string): WholeRead | undefined {
  let call: unknown;
  try {
    call = JSON.parse(text);
  } catch {
    return undefined; // a cut item text: no proof
  }
  if (!isObject(call) || call.toolName !== "read" || call.isError === true) return undefined;
  return piFullRead(call.input, call.output);
}

// The whole-file read behind a `read` call's input and output, or undefined. Whole means from the first line (offset
// absent or 1) with no limit and no truncation notice: the tool cuts a long file with `Use offset=N to continue`, and
// answers a first line over its byte limit with `[Line 1 is …, exceeds … limit. Use bash: …]` and no file text.
function piFullRead(input: unknown, output: unknown): WholeRead | undefined {
  if (!isObject(input) || !isString(input.path) || !isString(output)) return undefined;
  if ((input.offset != null && input.offset !== 1) || input.limit != null) return undefined;
  if (/Use offset=\d+ to continue/.test(output) || /^\[Line \d+ is .*exceeds .* limit\. Use bash:/.test(output)) return undefined;
  return { path: input.path, output };
}

// The text blocks of a message or tool result, joined.
const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part) => (isObject(part) && part.type === "text" && isString(part.text) ? part.text : "")).join("")
    : isString(content)
      ? content
      : "";

// A `pi -p --mode json` run. A tool's arguments come with its start event and its result with its end event, matched
// by toolCallId. A bash command counts when it exited 0. Its evidence is the text returned to the model
// (result.content), never structuredContent.output, which can hold far more than the model saw. The run failed unless Pi settled without an abort and its last assistant message stopped normally.
function readHeadless(events: Event[]): Trace {
  const args = new Map<unknown, unknown>();
  for (const event of events) if (event.type === "tool_execution_start") args.set(event.toolCallId, event.args);
  const evidence = new Evidence();
  for (const event of events) {
    if (event.type !== "tool_execution_end" || event.isError === true || !isObject(event.result)) continue;
    const input = args.get(event.toolCallId);
    const structured = event.result.structuredContent;
    const output = textOf(event.result.content);
    if (event.toolName === "read") evidence.read(piFullRead(input, output));
    else if (event.toolName === "bash") {
      if (isObject(structured) && structured.exit_code !== undefined && structured.exit_code !== 0) continue;
      evidence.command(output);
    }
  }
  const answer = events.findLast(
    (event) => event.type === "message_end" && isObject(event.message) && event.message.role === "assistant",
  )?.message as Record<string, unknown> | undefined;
  const settled = events.findLast((event) => event.type === "agent_settled");
  const failed = !settled || settled.aborted === true || answer?.stopReason !== "stop";
  const text = textOf(answer?.content) || (failed && isString(answer?.errorMessage) ? answer.errorMessage : "");
  return { ...evidence, text, output: parseJsonAnswer(text), toolCalls: args.size, isError: failed };
}

// Whether a command printed `text` whole. An empty text proves nothing, since every output holds it.
export const printedText = (printed: string[], text: string): boolean =>
  text !== "" && printed.some((output) => output.includes(text));

// Whether the trace read `path` whole: an absolute path read as is, or a repo-relative one read from the worktree.
export const openedFile = (opened: string[], path: string): boolean =>
  opened.some((file) => file === path || file.endsWith(`/${path}`));

// The line that opens each patch in a slice bundle, so the reader can tell the patches apart.
export const patchHeader = (path: string): string => `=== PATCH: ${path} ===`;

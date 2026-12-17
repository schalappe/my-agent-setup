// Reads the trace of one peer run into the facts the skills act on: the files the agent opened, its final answer, how
// many tool calls it made, and whether it failed. Supports native Codex and Claude Code traces, both headless and
// through T3 Code:
//   codex     `codex exec --json` (peer.ts): `item.completed` (`command_execution`, `agent_message`), `turn.completed|failed`.
//   claude    `claude -p --output-format stream-json --verbose` (peer.ts): `assistant` (`tool_use`), `user` (`tool_result`),
//             final `result`.
//   t3        `t3_thread_read(view: "activity")` of a Codex or Claude child run via delegate_task: one JSON object, or
//             JSONL with one page per line, each `{ thread, items }`. A shell command is a `command_execution` item whose
//             first text line is the command and the rest its output.
// The gate counts a file as read only on proof that the model saw it whole: a whole-file read by Claude's `Read` tool
// (`opened`), or the file's whole text in what a tool call returned to the model (`printed`). The words of a shell
// command prove nothing, since `head -1 x`, `true || cat x`, and `cat x > /dev/null` name a file without showing it.
// Truncated output proves nothing either: it lacks the text the gate looks for, and a truncated read is not whole.

export type Engine = "codex" | "claude";

// One whole-file read: the path as written and what the read returned.
type WholeRead = { path: string; output: string };

export type Trace = {
  // The paths read whole by a file-read tool, as written.
  opened: string[];
  // What each successful shell command and each whole read returned to the model: a file whose whole text appears in
  // one was printed, however the command named it (a glob, a loop, a pipe).
  printed: string[];
  text: string;
  output: unknown;
  toolCalls: number;
  isError: boolean;
};

type Event = Record<string, unknown>;

const T3_PROVIDERS = new Set(["codex", "claudeAgent"]);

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
  if (pages) return readT3(pages);
  const events = parseEvents(text);
  return isCodexTrace(events) ? readCodex(events) : readClaude(events);
}

function isCodexTrace(events: Event[]): boolean {
  return events.some((event) =>
    event.type === "thread.started" ||
    event.type === "item.completed" ||
    event.type === "turn.completed" ||
    event.type === "turn.failed" ||
    event.type === "error",
  );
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
  for (const item of tools.filter((tool) => tool.status === "completed")) evidence.read(readT3Tool(item.text as string));
  const answer = items.findLast(
    (item) => item.type === "assistant_message" && item.status === "completed" && isString(item.text),
  );
  const text = isString(answer?.text) ? answer.text : "";
  return {
    ...evidence,
    text,
    output: parseJsonAnswer(text),
    toolCalls: commands.length + tools.length,
    // A dump from another provider (or an unfinished thread) never passes.
    isError:
      pages[pages.length - 1].thread.status !== "completed" ||
      pages.some((page) => !isString(page.thread.providerInstanceId) || !T3_PROVIDERS.has(page.thread.providerInstanceId)),
  };
}

// A whole-file read by a T3 dynamic_tool (`Read` or `read`) item text, or undefined.
function readT3Tool(text: string): WholeRead | undefined {
  let call: unknown;
  try {
    call = JSON.parse(text);
  } catch {
    return undefined; // a cut item text: no proof
  }
  if (!isObject(call) || (call.toolName !== "Read" && call.toolName !== "read") || call.isError === true) return undefined;
  return fullFileRead(call.input, call.output);
}

// The whole-file read behind a `Read` call's input and output, or undefined. Whole means from the first line (offset
// absent or 1) with no limit and no truncation notice.
function fullFileRead(input: unknown, output: unknown): WholeRead | undefined {
  if (!isObject(input) || !isString(output)) return undefined;
  const path = isString(input.file_path) ? input.file_path : isString(input.path) ? input.path : undefined;
  if (!path) return undefined;
  if ((input.offset != null && input.offset !== 1) || input.limit != null) return undefined;
  if (/Use offset=\d+ to continue/.test(output) || /^\[Line \d+ is .*exceeds .* limit\. Use bash:/.test(output)) return undefined;
  return { path, output };
}

// The text blocks of a message or tool result, joined.
const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part) => (isObject(part) && part.type === "text" && isString(part.text) ? part.text : "")).join("")
    : isString(content)
      ? content
      : "";

// A `codex exec --json` run. A command counts when it exited 0; its evidence is `aggregated_output`.
// The run failed if `turn.failed` or `error` occurred, or if `turn.completed` never arrived.
function readCodex(events: Event[]): Trace {
  const items = events.flatMap((event) => (event.type === "item.completed" && isObject(event.item) ? [event.item] : []));
  const commands = items.filter((item) => item.type === "command_execution");
  const evidence = new Evidence();
  for (const item of commands) {
    if (item.exit_code === 0 && isString(item.aggregated_output)) evidence.command(item.aggregated_output);
  }
  const answer = items.findLast((item) => item.type === "agent_message");
  const failed = events.some((event) => event.type === "turn.failed" || event.type === "error") || !events.some((event) => event.type === "turn.completed");
  const errorEvent = events.findLast((event) => event.type === "turn.failed" || event.type === "error");
  const errorMessage =
    isObject(errorEvent?.error) && isString(errorEvent.error.message)
      ? errorEvent.error.message
      : isString(errorEvent?.message)
        ? errorEvent.message
        : "";
  const text = (isString(answer?.text) ? answer.text : "") || (failed ? errorMessage : "");
  return { ...evidence, text, output: parseJsonAnswer(text), toolCalls: commands.length, isError: failed };
}

// A `claude -p --output-format stream-json --verbose` run. Tool calls arrive as `tool_use` blocks in `assistant`
// events and their outputs as `tool_result` blocks in `user` events, matched by id.
function readClaude(events: Event[]): Trace {
  const calls = new Map<string, { name: string; input: unknown }>();
  for (const event of events) {
    if (event.type !== "assistant" || !isObject(event.message) || !Array.isArray(event.message.content)) continue;
    for (const block of event.message.content) {
      if (isObject(block) && block.type === "tool_use" && isString(block.id) && isString(block.name)) {
        calls.set(block.id, { name: block.name, input: block.input });
      }
    }
  }
  const evidence = new Evidence();
  for (const event of events) {
    if (event.type !== "user" || !isObject(event.message) || !Array.isArray(event.message.content)) continue;
    for (const block of event.message.content) {
      if (!isObject(block) || block.type !== "tool_result" || block.is_error === true || !isString(block.tool_use_id)) continue;
      const call = calls.get(block.tool_use_id);
      if (!call) continue;
      const output = textOf(block.content);
      if (call.name === "Read") evidence.read(fullFileRead(call.input, output));
      else if (call.name === "Bash") evidence.command(output);
    }
  }
  const result = events.findLast((event) => event.type === "result");
  const failed = !result || result.is_error === true || (isString(result.subtype) && result.subtype !== "success");
  const text = isString(result?.result) ? result.result : "";
  const output = result?.structured_output !== undefined ? result.structured_output : parseJsonAnswer(text);
  return { ...evidence, text, output, toolCalls: calls.size, isError: failed };
}

// Whether a command printed `text` whole. An empty text proves nothing, since every output holds it.
export const printedText = (printed: string[], text: string): boolean =>
  text !== "" && printed.some((output) => output.includes(text));

// Whether the trace read `path` whole: an absolute path read as is, or a repo-relative one read from the worktree.
export const openedFile = (opened: string[], path: string): boolean =>
  opened.some((file) => file === path || file.endsWith(`/${path}`));

// The line that opens each patch in a slice bundle, so the reader can tell the patches apart.
export const patchHeader = (path: string): string => `=== PATCH: ${path} ===`;

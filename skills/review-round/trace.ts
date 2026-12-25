// Reads the trace of one peer run into the facts the skills act on: the files the agent opened, its final answer, how
// many tool calls it made, and whether it failed. Supports the headless traces of Codex and
// Claude Code:
//   codex     `codex exec --json` (peer.ts): `item.completed` (`command_execution`, `agent_message`), `turn.completed|failed`.
//   claude    `claude -p --output-format stream-json --verbose` (peer.ts): `assistant` (`tool_use`), `user` (`tool_result`),
//             final `result`.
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

// The whole-file read behind a `Read` call's input and output, or undefined. Whole means from the first line (offset
// absent or 1) with no limit and no truncation notice.
function fullFileRead(input: unknown, output: unknown): WholeRead | undefined {
  if (!isObject(input) || !isString(input.file_path) || !input.file_path || !isString(output)) return undefined;
  if ((input.offset != null && input.offset !== 1) || input.limit != null) return undefined;
  if (/Use offset=\d+ to continue/.test(output) || /^\[Line \d+ is .*exceeds .* limit\. Use bash:/.test(output)) return undefined;
  return { path: input.file_path, output };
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

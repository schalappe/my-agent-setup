/** One simple command of a shell line, with quotes resolved and substitutions emitted as commands of their own. */
export type Command = {
  /** Words after quote removal; a substitution leaves "$()" in place of its text. Redirections are left out. */
  words: string[];
  /** Position in its pipeline, 0 for the first command. */
  stage: number;
  /** Operator that follows: "|", "||", "&&", "&", ";", or "" at the end. */
  next: string;
  /** Number of command substitutions around it: above 0, its output is captured rather than shown. */
  depth: number;
  /** Body of its here-document or here-string. */
  input: string;
};

export type Invocation = { name: string; args: string[]; wrappers: string[] };

const RESERVED = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "time"]);

/** Commands that run another command, with their options that take a separate value. */
const WRAPPERS: Record<string, string[]> = {
  sudo: ["-u", "-g"],
  env: ["-u", "-C"],
  nohup: [],
  setsid: [],
  exec: ["-a"],
  command: [],
  nice: ["-n"],
  stdbuf: ["-i", "-o", "-e"],
  timeout: ["-s", "-k"],
  xargs: ["-n", "-I", "-P", "-L", "-d", "-a", "-s"],
};

const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

/** Finds the program a command really runs, behind reserved words, assignments, and wrappers such as timeout. */
export function invocation(command: Command): Invocation {
  const words = [...command.words];
  const wrappers: string[] = [];
  while (words.length > 0) {
    const name = words[0].split("/").pop() ?? "";
    if (RESERVED.has(words[0]) || /^[A-Za-z_]\w*\+?=/.test(words[0])) {
      words.shift();
    } else if (Object.hasOwn(WRAPPERS, name)) {
      wrappers.push(name);
      words.shift();
      while (words[0]?.startsWith("-")) {
        const option = words.shift() as string;
        if (WRAPPERS[name].includes(option)) words.shift();
      }
      if (name === "timeout") words.shift();
    } else {
      break;
    }
  }
  const [program = "", ...args] = words;
  return { name: program.split("/").pop() ?? "", args, wrappers };
}

/**
 * Splits a shell line into the commands it runs, in execution order: a substitution comes before the command using it.
 * Text that is only quoted, commented, or sent as data is never a command, except the scripts given to a shell or eval.
 */
export function parseShell(source: string): Command[] {
  const commands: Command[] = [];
  const heredocs: { command: Command; delimiter: string; stripTabs: boolean }[] = [];
  let i = 0;

  function readHeredocs(): void {
    for (const { command, delimiter, stripTabs } of heredocs.splice(0)) {
      const body: string[] = [];
      while (i < source.length) {
        const end = source.indexOf("\n", i);
        const line = source.slice(i, end < 0 ? source.length : end);
        i = end < 0 ? source.length : end + 1;
        if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
        body.push(line);
      }
      command.input = body.join("\n");
    }
  }

  /** Reads an expansion starting at "$" or a backtick and returns the text it leaves in the word. */
  function readExpansion(depth: number): string {
    if (source[i] === "`") {
      i++;
      readList("`", depth + 1);
      return "$()";
    }
    if (source.startsWith("$((", i)) {
      const end = source.indexOf("))", i);
      i = end < 0 ? source.length : end + 2;
      return "$(())";
    }
    if (source.startsWith("$(", i)) {
      i += 2;
      readList(")", depth + 1);
      return "$()";
    }
    if (source.startsWith("${", i)) {
      const end = source.indexOf("}", i);
      const start = i;
      i = end < 0 ? source.length : end + 1;
      return source.slice(start, i);
    }
    i++;
    return "$";
  }

  function readDoubleQuoted(depth: number): string {
    let text = "";
    i++;
    while (i < source.length && source[i] !== '"') {
      if (source[i] === "\\") {
        text += source[i + 1] ?? "";
        i += 2;
      } else if (source[i] === "$" || source[i] === "`") {
        text += readExpansion(depth);
      } else {
        text += source[i++];
      }
    }
    i++;
    return text;
  }

  function readList(close: string, depth: number): void {
    let stage = 0;
    let word: string | null = null;
    let redirect = "";
    const blank = (): Command => ({ words: [], stage, next: "", depth, input: "" });
    let current = blank();

    const endWord = (): void => {
      if (word === null) return;
      if (redirect === "") current.words.push(word);
      else if (redirect === "<<<") current.input = word;
      else if (redirect.startsWith("<<")) {
        heredocs.push({ command: current, delimiter: word, stripTabs: redirect === "<<-" });
      }
      word = null;
      redirect = "";
    };
    const endCommand = (operator: string): void => {
      endWord();
      const last = commands.at(-1);
      if (current.words.length > 0) commands.push({ ...current, next: operator });
      else if (last && last.next === "" && last.depth === depth) last.next = operator;
      for (const heredoc of heredocs) if (heredoc.command === current) heredoc.command = commands.at(-1) ?? current;
      stage = operator === "|" ? stage + 1 : 0;
      current = blank();
    };

    while (i < source.length) {
      const c = source[i];
      if (c === close) {
        i++;
        endCommand("");
        return;
      }
      if (c === "\\") {
        if (source[i + 1] !== "\n") word = (word ?? "") + (source[i + 1] ?? "");
        i += 2;
      } else if (c === "'") {
        const end = source.indexOf("'", i + 1);
        const stop = end < 0 ? source.length : end;
        word = (word ?? "") + source.slice(i + 1, stop);
        i = stop + 1;
      } else if (c === '"') {
        word = (word ?? "") + readDoubleQuoted(depth);
      } else if (c === "$" || c === "`") {
        word = (word ?? "") + readExpansion(depth);
      } else if ((c === "<" || c === ">") && source[i + 1] === "(") {
        i += 2;
        readList(")", depth + 1);
        word = (word ?? "") + "$()";
      } else if (c === "#" && word === null) {
        const end = source.indexOf("\n", i);
        i = end < 0 ? source.length : end;
      } else if (c === "\n") {
        i++;
        endCommand(";");
        readHeredocs();
      } else if (c === " " || c === "\t" || c === "\r") {
        i++;
        endWord();
      } else if (c === "(") {
        i++;
        endCommand("");
        readList(")", depth);
      } else if (c === ")") {
        i++;
        endCommand(";");
      } else if (c === "<" || c === ">" || source.startsWith("&>", i)) {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        const operator = /^(?:<<<|<<-|<<|<&|<>|<|&>>|&>|>>|>&|>\||>)/.exec(source.slice(i, i + 3))?.[0] ?? c;
        i += operator.length;
        redirect = operator.replace(/^&/, "");
      } else if (c === "|" || c === "&" || c === ";") {
        const operator = /^(?:\|\||\|&|&&|;+|\||&)/.exec(source.slice(i, i + 3))?.[0] ?? c;
        i += operator.length;
        endCommand(operator === "|&" ? "|" : operator.startsWith(";") ? ";" : operator);
      } else {
        word = (word ?? "") + c;
        i++;
      }
    }
    endCommand("");
    readHeredocs();
  }

  readList("", 0);
  return commands.flatMap((command) => {
    const { name, args } = invocation(command);
    let script = "";
    if (name === "eval") script = args.join(" ");
    else if (SHELLS.has(name)) {
      const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
      script = flag >= 0 ? (args[flag + 1] ?? "") : command.input;
    }
    if (script === "") return [command];
    const inner = parseShell(script).map((nested) => ({ ...nested, depth: nested.depth + command.depth }));
    const last = inner.at(-1);
    if (last) last.next = command.next;
    return [...inner, command];
  });
}

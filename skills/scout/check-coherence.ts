#!/usr/bin/env bun
// Mechanical coherence check and batch GitHub I/O for the `scout` skill (`/scout`):
// `bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... [options]`
//
// Options:
//   --fetch <dir>             Step 1 batch fetch: writes `snapshot.json`, `summary.json`, `open-prs.json`,
//                             and `issue-<n>.md` (body + comments + edges) for every visited issue.
//   --record <file>           Save each visited issue's `updatedAt` (step 1 baseline; implied by `--fetch`).
//   --check-snapshot <file>   Fail if any issue's live `updatedAt` moved since `--record` / `--fetch` (step 6 guard).
//   --draft <num>:<path>      Evaluate a local draft markdown file in place of `#<num>`'s live body (step 4).
//                             Defaults to `--all-ready` so cross-session shared surfaces are checked automatically.
//   --write-prompts <dir>     Write `$d/cold-read-<n>.prompt` for every `--draft` entry (step 4).
//   --base <commit>           Base commit SHA embedded in generated cold-read prompts.
//   --all-ready               Compare shared surfaces against every open `ready-for-agent` ticket.
//   --batch-only              Disable the automatic `--all-ready` scan when `--draft` is passed.
//   --apply <plan.json>       Step 6 crash-safe batch apply (requires `--check-snapshot`).
//   --dry-run                 Print `--apply` actions without mutating GitHub.
//
// Hard errors (exit 1):
//   - CONCURRENT_EDIT: live `updatedAt` moved since `--record` / `--fetch`.
//   - UNWIRED_BLOCKER: `blocked by #N` / `bloqué par #N` in prose missing from native `blocked_by`.
//   - BACK_REFERENCE: `same as #N` / `as in #N` / `comme #N` delegating rules to another ticket.
//
// Advisory (printed for step 2 / step 4 review, does not fail the exit code):
//   - SHARED_SURFACE: tickets referencing the same source/test/migration file in their Scout map
//     with no native `blocked_by` ordering between them.
import { $ } from "bun";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Issue = {
  id: number;
  number: number;
  title: string;
  state: string;
  body: string | null;
  updated_at: string;
  labels: { name: string }[];
  pull_request?: unknown;
};

export type IssueComment = {
  id: number;
  user?: { login?: string } | null;
  created_at: string;
  body: string;
};

export type PullSummary = {
  number: number;
  title: string;
  draft: boolean;
  head: { ref: string };
  base: { ref: string };
  updated_at: string;
};

export type ApplyAction = {
  number: number;
  outcome?: "ready" | "split" | "blocked" | "needs-info" | "fixed" | "duplicate" | "wontfix";
  title?: string;
  bodyFile?: string;
  addLabels?: string[];
  removeLabels?: string[];
  blockedBy?: number[];
  close?: boolean;
  closeReason?: "completed" | "not_planned";
  comment?: string;
};

export type CreateChildAction = {
  parent: number;
  title: string;
  bodyFile: string;
  labels?: string[];
  blockedBy?: number[];
};

export type ApplyPlan = {
  createChildren?: CreateChildAction[];
  actions: ApplyAction[];
};

export type ParsedArgs = {
  repo: string;
  roots: number[];
  fetchDir: string | null;
  recordPath: string | null;
  snapshotPath: string | null;
  writePromptsDir: string | null;
  baseCommit: string | null;
  applyPath: string | null;
  dryRun: boolean;
  scanAllReady: boolean;
  drafts: Map<number, string>;
};

const READY_LABEL = "ready-for-agent";
const MAX_HUB_TICKETS = 8; // Files mentioned in >8 ready-for-agent issues are shared hubs, not pair conflicts.
const RECENT_EDIT_MS = 30 * 60 * 1000;

export const IGNORED_BASENAMES = new Set([
  "openapi.json",
  "generated.ts",
  "gates.sh",
  "check_docs_links.py",
  "package.json",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "index.ts",
  "index.tsx",
  "types.ts",
  "utils.ts",
  "constants.ts",
  "0001_initial_schema.xml",
]);

export function parseArgs(argv: string[], readDraftFile: (p: string) => string = (p) => readFileSync(p, "utf8")): ParsedArgs {
  let repo = "";
  const roots: number[] = [];
  let fetchDir: string | null = null;
  let recordPath: string | null = null;
  let snapshotPath: string | null = null;
  let writePromptsDir: string | null = null;
  let baseCommit: string | null = null;
  let applyPath: string | null = null;
  let dryRun = false;
  let explicitAllReady = false;
  let batchOnly = false;
  const drafts = new Map<number, string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--fetch") {
      fetchDir = argv[++i] ?? null;
    } else if (arg === "--record") {
      recordPath = argv[++i] ?? null;
    } else if (arg === "--check-snapshot") {
      snapshotPath = argv[++i] ?? null;
    } else if (arg === "--write-prompts") {
      writePromptsDir = argv[++i] ?? null;
    } else if (arg === "--base") {
      baseCommit = argv[++i] ?? null;
    } else if (arg === "--apply") {
      applyPath = argv[++i] ?? null;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--all-ready") {
      explicitAllReady = true;
    } else if (arg === "--batch-only") {
      batchOnly = true;
    } else if (arg === "--draft") {
      const spec = argv[++i] ?? "";
      const sep = spec.indexOf(":");
      if (sep <= 0) {
        throw new Error(`invalid --draft value (expected <num>:<path>): ${spec}`);
      }
      const num = Number(spec.slice(0, sep).replace(/^#/, ""));
      const filePath = spec.slice(sep + 1);
      drafts.set(num, readDraftFile(filePath));
    } else if (!repo && arg.includes("/")) {
      repo = arg;
    } else if (/^#?\d+$/.test(arg)) {
      roots.push(Number(arg.replace(/^#/, "")));
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  // Default `--all-ready` on whenever `--draft` is passed so cross-session shared surfaces are checked automatically.
  const scanAllReady = explicitAllReady || (drafts.size > 0 && !batchOnly);

  return {
    repo,
    roots,
    fetchDir,
    recordPath,
    snapshotPath,
    writePromptsDir,
    baseCommit,
    applyPath,
    dryRun,
    scanAllReady,
    drafts,
  };
}

export function scoutMapSection(body: string): string {
  const parts = body.split(/^##\s+Scout map\b[^\n]*\n/m);
  if (parts.length < 2) return body;
  return parts[1]!.split(/^##\s+/m)[0] ?? "";
}

export function extractCodeFiles(body: string): Set<string> {
  // Extract source/test/migration filenames from Scout map (normalized to basename so abbreviated paths match).
  const scope = scoutMapSection(body);
  const regex = /\b[A-Za-z0-9_.-]+\.(?:java|kt|ts|tsx|js|jsx|sql|xml|properties|py|rs|go|rb)\b/g;
  const found = new Set<string>();
  for (const m of scope.matchAll(regex)) {
    const name = m[0];
    if (IGNORED_BASENAMES.has(name)) continue;
    if (/^\d/.test(name) && !name.includes("_")) continue;
    found.add(name);
  }
  return found;
}

export function extractProseBlockers(body: string): Set<number> {
  const found = new Set<number>();
  const regex = /\b(?:blocked\s+by|bloqu[eé]e?\s+par)\b[:\s]*((?:#\d+(?:\s*(?:,|and|et)\s*)?)+)/gi;
  for (const m of body.matchAll(regex)) {
    for (const numMatch of m[1]!.matchAll(/#(\d+)/g)) {
      found.add(Number(numMatch[1]));
    }
  }
  return found;
}

export function extractBackRefs(body: string): string[] {
  const regex =
    /\b(?:same\s+(?:rule\s+|behavior\s+)?as|as\s+(?:defined\s+|specified\s+)?in|comme(?:\s+dans)?)\s+#\d+\b/gi;
  return [...body.matchAll(regex)].map((m) => m[0]);
}

export function findConcurrentEdits(
  prev: Record<string, string>,
  liveByNum: Map<number, { updated_at: string }>,
): string[] {
  const errors: string[] = [];
  for (const [numStr, recordedAt] of Object.entries(prev)) {
    const num = Number(numStr);
    const live = liveByNum.get(num);
    if (live && live.updated_at !== recordedAt) {
      errors.push(
        `[CONCURRENT_EDIT] #${num} changed since snapshot (${recordedAt} -> ${live.updated_at}): re-read before writing`,
      );
    }
  }
  return errors;
}

export function buildColdReadPrompt(issueNum: number, draftMarkdown: string, baseCommit?: string | null): string {
  const baseLine = baseCommit ? `Base commit: \`${baseCommit}\`\n\n` : "";
  return [
    `# Cold Read — Issue #${issueNum}`,
    "",
    `${baseLine}Work READ-ONLY in this repository. Do not edit any files or run tracker mutations.`,
    "",
    "## Brief",
    "Play the implementer and list **only real blockers** in the draft below:",
    "- False assumptions about the current code (wrong paths, missed callers/bypasses, wrong execution/transaction/lock order).",
    "- Contradicting contracts (conflicting HTTP codes, error `parameterName`, JSON null serialization, or criteria contradicting each other).",
    "- Untestable or false-pass acceptance criteria (tests/fixtures that would pass before the fix, unreachable states, unsupported harness payloads).",
    "- Missing permissions, authorizations, or hostile-state rules that would force the implementer to stop and ask.",
    "- Misfit with the system: the rule is kept true by refusing or guarding a list of commands, or records once a fact the system recomputes (replay, recalculation, batch), instead of one invariant from the governing text enforced where every path passes. Name the invariant and the seam it needs.",
    "",
    "Skip edge-case wishlists, adjacent cleanups, and repo-wide refactors.",
    "Cite `path:line` for every blocker. If there are no real blockers, reply `CLEAN: 0 blockers`.",
    "",
    "## Draft",
    "",
    draftMarkdown.trimEnd(),
    "",
  ].join("\n");
}

export function formatIssueMarkdown(
  issue: Issue,
  comments: IssueComment[],
  blockedBy: number[],
  blocking: number[],
  subIssues: number[],
): string {
  const labels = issue.labels.map((l) => l.name).join(", ") || "none";
  const lines = [
    `# #${issue.number}: ${issue.title}`,
    "",
    `- **State**: ${issue.state}`,
    `- **Updated**: ${issue.updated_at}`,
    `- **Labels**: ${labels}`,
    `- **Blocked by (open)**: ${blockedBy.length ? blockedBy.map((n) => `#${n}`).join(", ") : "none"}`,
    `- **Blocking (open)**: ${blocking.length ? blocking.map((n) => `#${n}`).join(", ") : "none"}`,
    `- **Sub-issues (open)**: ${subIssues.length ? subIssues.map((n) => `#${n}`).join(", ") : "none"}`,
    "",
    "## Body",
    "",
    (issue.body ?? "").trim() || "_(empty)_",
  ];
  if (comments.length > 0) {
    lines.push("", "## Comments");
    for (const c of comments) {
      const author = c.user?.login ?? "unknown";
      lines.push("", `### ${author} (${c.created_at})`, "", (c.body ?? "").trim());
    }
  }
  return lines.join("\n") + "\n";
}

export function validateApplyPlan(plan: ApplyPlan, fileExists: (p: string) => boolean = existsSync): string[] {
  const errs: string[] = [];
  if (!Array.isArray(plan.actions)) {
    errs.push("plan.actions must be an array");
    return errs;
  }
  if (plan.actions.length === 0 && (!plan.createChildren || plan.createChildren.length === 0)) {
    errs.push("plan has no actions or createChildren");
  }
  for (const act of plan.actions) {
    if (!Number.isInteger(act.number) || act.number <= 0) {
      errs.push(`invalid action.number: ${String(act.number)}`);
    }
    if (act.bodyFile && !fileExists(act.bodyFile)) {
      errs.push(`missing bodyFile for #${act.number}: ${act.bodyFile}`);
    }
  }
  for (const child of plan.createChildren ?? []) {
    if (!Number.isInteger(child.parent) || child.parent <= 0) {
      errs.push(`invalid createChildren.parent: ${String(child.parent)}`);
    }
    if (!child.title?.trim()) {
      errs.push(`missing title for child of #${child.parent}`);
    }
    if (!child.bodyFile || !fileExists(child.bodyFile)) {
      errs.push(`missing bodyFile for child "${child.title}": ${child.bodyFile}`);
    }
  }
  return errs;
}

async function runCli(): Promise<void> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }

  const {
    repo,
    roots,
    fetchDir,
    recordPath,
    snapshotPath,
    writePromptsDir,
    baseCommit,
    applyPath,
    dryRun,
    scanAllReady,
    drafts,
  } = parsed;

  if (!repo || (roots.length === 0 && !applyPath)) {
    console.error(
      "usage: check-coherence.ts <owner/repo> <issue>... [--fetch <dir>] [--record <file>] [--check-snapshot <file>] [--draft <num>:<path>] [--write-prompts <dir>] [--base <commit>] [--all-ready | --batch-only] [--apply <plan.json> [--dry-run]]",
    );
    process.exit(2);
  }

  if (applyPath && !snapshotPath) {
    console.error("--apply requires --check-snapshot <file> to guard against concurrent edits");
    process.exit(2);
  }

  async function apiGetList<T>(path: string): Promise<T[]> {
    const pages: T[][] = JSON.parse(await $`gh api --paginate --slurp repos/${repo}/${path}`.text());
    return pages.flat();
  }

  async function apiGetOne<T>(path: string): Promise<T> {
    return JSON.parse(await $`gh api repos/${repo}/${path}`.text()) as T;
  }

  async function apiMutate<T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T | null> {
    if (body === undefined) {
      const out = await $`gh api --method ${method} repos/${repo}/${path}`.text();
      return out.trim() ? (JSON.parse(out) as T) : null;
    }
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const out = await $`gh api --method ${method} repos/${repo}/${path} --input - < ${payload}`.text();
    return out.trim() ? (JSON.parse(out) as T) : null;
  }

  const visited = new Map<
    number,
    { issue: Issue; blockedBy: Set<number>; blocking: Set<number>; subIssues: number[]; isLeaf: boolean }
  >();

  async function visit(num: number): Promise<void> {
    if (visited.has(num)) return;
    const [issue, subIssues, blockedBy, blocking] = await Promise.all([
      apiGetOne<Issue>(`issues/${num}`),
      apiGetList<Issue>(`issues/${num}/sub_issues`),
      apiGetList<Issue>(`issues/${num}/dependencies/blocked_by`),
      apiGetList<Issue>(`issues/${num}/dependencies/blocking`),
    ]);
    const openSubNums = subIssues.filter((s) => s.state === "open").map((s) => s.number);
    visited.set(num, {
      issue,
      blockedBy: new Set(blockedBy.filter((b) => b.state === "open").map((b) => b.number)),
      blocking: new Set(blocking.filter((b) => b.state === "open").map((b) => b.number)),
      subIssues: openSubNums,
      isLeaf: subIssues.length === 0,
    });
    await Promise.all(openSubNums.map((s) => visit(s)));
  }

  // Collect issue numbers from --apply plan too so snapshot check has them
  let applyPlan: ApplyPlan | null = null;
  if (applyPath) {
    if (!existsSync(applyPath)) {
      console.error(`apply plan not found: ${applyPath}`);
      process.exit(2);
    }
    applyPlan = JSON.parse(readFileSync(applyPath, "utf8")) as ApplyPlan;
    const planErrs = validateApplyPlan(applyPlan);
    if (planErrs.length > 0) {
      console.error(`invalid apply plan:\n- ${planErrs.join("\n- ")}`);
      process.exit(2);
    }
    for (const act of applyPlan.actions) {
      if (!roots.includes(act.number)) roots.push(act.number);
    }
  }

  const [readyIssues, openPrs] = await Promise.all([
    scanAllReady
      ? apiGetList<Issue>(`issues?state=open&labels=${encodeURIComponent(READY_LABEL)}&per_page=100`)
      : Promise.resolve([] as Issue[]),
    fetchDir
      ? apiGetList<PullSummary>(`pulls?state=open&per_page=100`)
      : Promise.resolve([] as PullSummary[]),
    Promise.all(roots.map((r) => visit(r))),
  ]);

  // --fetch mode: dump comments, issue markdowns, open PRs, summary, and snapshot.json
  if (fetchDir) {
    mkdirSync(fetchDir, { recursive: true });
    const snapshot: Record<string, string> = {};
    const nowMs = Date.now();
    const summaryRows: unknown[] = [];

    await Promise.all(
      [...visited.entries()].map(async ([num, entry]) => {
        snapshot[String(num)] = entry.issue.updated_at;
        const comments = await apiGetList<IssueComment>(`issues/${num}/comments`);
        const md = formatIssueMarkdown(
          entry.issue,
          comments,
          [...entry.blockedBy].sort((a, b) => a - b),
          [...entry.blocking].sort((a, b) => a - b),
          entry.subIssues,
        );
        writeFileSync(join(fetchDir, `issue-${num}.md`), md, "utf8");
        const ageMs = nowMs - Date.parse(entry.issue.updated_at);
        const recentlyEdited = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < RECENT_EDIT_MS;
        summaryRows.push({
          number: num,
          title: entry.issue.title,
          state: entry.issue.state,
          labels: entry.issue.labels.map((l) => l.name),
          updated_at: entry.issue.updated_at,
          recentlyEdited,
          isLeaf: entry.isLeaf,
          subIssues: entry.subIssues,
          blockedBy: [...entry.blockedBy].sort((a, b) => a - b),
          blocking: [...entry.blocking].sort((a, b) => a - b),
        });
      }),
    );

    const snapFile = recordPath ?? join(fetchDir, "snapshot.json");
    writeFileSync(snapFile, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
    const compactPrs = openPrs.map((p) => ({
      number: p.number,
      title: p.title,
      draft: p.draft,
      head: p.head.ref,
      base: p.base.ref,
      updated_at: p.updated_at,
    }));
    writeFileSync(join(fetchDir, "open-prs.json"), JSON.stringify(compactPrs, null, 2) + "\n", "utf8");
    writeFileSync(join(fetchDir, "summary.json"), JSON.stringify(summaryRows, null, 2) + "\n", "utf8");

    console.log(`fetched ${visited.size} issue(s) and ${compactPrs.length} open PR(s) -> ${fetchDir}`);
    console.log(`recorded snapshot -> ${snapFile}`);
    for (const entry of [...visited.values()].sort((a, b) => a.issue.number - b.issue.number)) {
      const labels = entry.issue.labels.map((l) => l.name);
      const flags: string[] = [];
      if (labels.includes(READY_LABEL)) flags.push("HAS_READY_LABEL");
      const ageMs = nowMs - Date.parse(entry.issue.updated_at);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < RECENT_EDIT_MS) {
        flags.push(`EDITED_${Math.round(ageMs / 60000)}m_AGO`);
      }
      if (!entry.isLeaf) flags.push(`PARENT(${entry.subIssues.length}_open)`);
      const flagStr = flags.length ? ` [${flags.join(", ")}]` : "";
      console.log(`- #${entry.issue.number}${flagStr} ${entry.issue.title} (${labels.join(", ") || "no labels"})`);
    }
  } else if (recordPath) {
    const snapshot: Record<string, string> = {};
    for (const [num, entry] of visited) {
      snapshot[String(num)] = entry.issue.updated_at;
    }
    writeFileSync(recordPath, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
    console.log(`recorded snapshot for ${visited.size} issue(s) -> ${recordPath}`);
  }

  // --write-prompts mode: generate cold-read prompt files for every --draft entry
  if (writePromptsDir && drafts.size > 0) {
    mkdirSync(writePromptsDir, { recursive: true });
    for (const [num, content] of drafts) {
      const promptPath = join(writePromptsDir, `cold-read-${num}.prompt`);
      writeFileSync(promptPath, buildColdReadPrompt(num, content, baseCommit), "utf8");
    }
    console.log(`wrote ${drafts.size} cold-read prompt(s) -> ${writePromptsDir}`);
  }

  const openReady = readyIssues.filter((i) => !i.pull_request);
  const openReadyByNum = new Map<number, Issue>(openReady.map((i) => [i.number, i]));
  const openReadyFiles = new Map<number, Set<string>>();
  const fileFreq = new Map<string, number>();

  for (const i of openReady) {
    const files = extractCodeFiles(drafts.get(i.number) ?? i.body ?? "");
    openReadyFiles.set(i.number, files);
    for (const f of files) fileFreq.set(f, (fileFreq.get(f) ?? 0) + 1);
  }

  const hubFiles = new Set([...fileFreq.entries()].filter(([, c]) => c > MAX_HUB_TICKETS).map(([f]) => f));

  async function isIssueOpen(num: number): Promise<boolean> {
    if (openReadyByNum.has(num)) return true;
    const v = visited.get(num);
    if (v) return v.issue.state === "open";
    try {
      const issue = await apiGetOne<Issue>(`issues/${num}`);
      return issue?.state === "open";
    } catch {
      return false;
    }
  }

  const errors: string[] = [];
  const overlaps: { count: number; line: string }[] = [];

  // 1. Concurrent edit guard
  if (snapshotPath) {
    if (!existsSync(snapshotPath)) {
      console.error(`snapshot file not found: ${snapshotPath}`);
      process.exit(2);
    }
    const prev = JSON.parse(readFileSync(snapshotPath, "utf8")) as Record<string, string>;
    const liveByNum = new Map<number, { updated_at: string }>();
    await Promise.all(
      Object.keys(prev).map(async (numStr) => {
        const num = Number(numStr);
        const live = visited.get(num)?.issue ?? (await apiGetOne<Issue>(`issues/${num}`));
        if (live) liveByNum.set(num, live);
      }),
    );
    errors.push(...findConcurrentEdits(prev, liveByNum));
  }

  // If --apply was requested, abort immediately on snapshot error before mutating anything
  if (applyPlan) {
    if (errors.length > 0) {
      console.log(`\n${errors.length} hard error(s) — aborting --apply with 0 writes:`);
      for (const e of errors) console.log(`- ${e}`);
      process.exit(1);
    }

    const dbIdCache = new Map<number, number>();
    for (const [num, entry] of visited) dbIdCache.set(num, entry.issue.id);

    async function getIssueDbId(num: number): Promise<number> {
      const cached = dbIdCache.get(num);
      if (cached !== undefined) return cached;
      const issue = await apiGetOne<Issue>(`issues/${num}`);
      dbIdCache.set(num, issue.id);
      return issue.id;
    }

    async function wireBlockedBy(childNum: number, blockerNum: number): Promise<void> {
      const blockerDbId = await getIssueDbId(blockerNum);
      if (dryRun) {
        console.log(`[dry-run] wire blocked_by: #${childNum} blocked by #${blockerNum} (id=${blockerDbId})`);
        return;
      }
      try {
        await apiMutate("POST", `issues/${childNum}/dependencies/blocked_by`, { issue_id: blockerDbId });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/already|duplicate|422/i.test(msg)) throw err;
      }
    }

    // Stage 1: Rewrite bodies & titles first (crash-safe: body is updated before labels)
    await Promise.all(
      applyPlan.actions.map(async (act) => {
        const patch: Record<string, unknown> = {};
        if (act.title !== undefined) patch.title = act.title;
        if (act.bodyFile !== undefined) patch.body = readFileSync(act.bodyFile, "utf8");
        if (Object.keys(patch).length === 0) return;
        if (dryRun) {
          console.log(`[dry-run] PATCH #${act.number}: keys=${Object.keys(patch).join(",")}`);
          return;
        }
        await apiMutate("PATCH", `issues/${act.number}`, patch);
      }),
    );

    // Stage 2: Create XL split child issues & attach to parent
    const createdChildren: { number: number; blockedBy: number[] }[] = [];
    for (const child of applyPlan.createChildren ?? []) {
      const body = readFileSync(child.bodyFile, "utf8");
      if (dryRun) {
        console.log(`[dry-run] CREATE child under #${child.parent}: "${child.title}"`);
        continue;
      }
      const created = await apiMutate<Issue>("POST", "issues", {
        title: child.title,
        body,
        labels: child.labels ?? [],
      });
      if (created) {
        dbIdCache.set(created.number, created.id);
        await apiMutate("POST", `issues/${child.parent}/sub_issues`, { sub_issue_id: created.id });
        createdChildren.push({ number: created.number, blockedBy: child.blockedBy ?? [] });
        console.log(`created child #${created.number} under #${child.parent}: ${child.title}`);
      }
    }

    // Stage 3: Wire native blocked_by edges
    await Promise.all([
      ...applyPlan.actions.flatMap((act) => (act.blockedBy ?? []).map((b) => wireBlockedBy(act.number, b))),
      ...createdChildren.flatMap((c) => c.blockedBy.map((b) => wireBlockedBy(c.number, b))),
    ]);

    // Stage 4: Labels & closures last
    await Promise.all(
      applyPlan.actions.map(async (act) => {
        if (act.removeLabels?.length) {
          for (const lbl of act.removeLabels) {
            if (dryRun) {
              console.log(`[dry-run] REMOVE label "${lbl}" from #${act.number}`);
              continue;
            }
            try {
              await apiMutate("DELETE", `issues/${act.number}/labels/${encodeURIComponent(lbl)}`);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!/404|not found/i.test(msg)) throw err;
            }
          }
        }
        if (act.addLabels?.length) {
          if (dryRun) {
            console.log(`[dry-run] ADD labels [${act.addLabels.join(", ")}] to #${act.number}`);
          } else {
            await apiMutate("POST", `issues/${act.number}/labels`, { labels: act.addLabels });
          }
        }
        if (act.close) {
          const patch: Record<string, unknown> = { state: "closed" };
          if (act.closeReason) patch.state_reason = act.closeReason;
          if (dryRun) {
            console.log(`[dry-run] CLOSE #${act.number} (${act.closeReason ?? "completed"})`);
          } else {
            await apiMutate("PATCH", `issues/${act.number}`, patch);
          }
        }
      }),
    );

    // Stage 5: Comments
    await Promise.all(
      applyPlan.actions.map(async (act) => {
        if (!act.comment?.trim()) return;
        if (dryRun) {
          console.log(`[dry-run] COMMENT on #${act.number} (${act.comment.length} chars)`);
          return;
        }
        await apiMutate("POST", `issues/${act.number}/comments`, { body: act.comment });
      }),
    );

    console.log(
      `${dryRun ? "[dry-run] " : ""}applied ${applyPlan.actions.length} action(s) and ${(applyPlan.createChildren ?? []).length} child issue(s) cleanly.`,
    );
    process.exit(0);
  }

  // Transitive reachability across visited nodes so A <- B <- C doesn't flag A <-> C.
  function isOrdered(a: number, b: number): boolean {
    const walk = (start: number, target: number, dir: "blockedBy" | "blocking"): boolean => {
      const seen = new Set<number>();
      const stack = [start];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        const next = visited.get(cur)?.[dir];
        if (!next) continue;
        if (next.has(target)) return true;
        for (const n of next) stack.push(n);
      }
      return false;
    };
    return walk(a, b, "blockedBy") || walk(a, b, "blocking") || walk(b, a, "blockedBy") || walk(b, a, "blocking");
  }

  // 2–4. Per-target leaf checks
  const targets = [...visited.values()].filter((v) => v.isLeaf && v.issue.state === "open");
  const reportedPairs = new Set<string>();

  for (const entry of targets) {
    const num = entry.issue.number;
    const body = drafts.get(num) ?? entry.issue.body ?? "";
    const files = extractCodeFiles(body);

    // 2. Shared surface against all open ready-for-agent tickets (and other targets)
    const peers = new Map<number, Set<string>>();
    for (const [otherNum, otherFiles] of openReadyFiles) {
      if (otherNum !== num) peers.set(otherNum, otherFiles);
    }
    for (const other of targets) {
      const otherNum = other.issue.number;
      if (otherNum !== num && !peers.has(otherNum)) {
        peers.set(otherNum, extractCodeFiles(drafts.get(otherNum) ?? other.issue.body ?? ""));
      }
    }

    for (const [otherNum, peerFiles] of peers) {
      if (isOrdered(num, otherNum)) continue;
      const shared = [...files].filter((f) => peerFiles.has(f) && !hubFiles.has(f)).sort();
      if (shared.length === 0) continue;
      const pairKey = num < otherNum ? `${num}:${otherNum}` : `${otherNum}:${num}`;
      if (reportedPairs.has(pairKey)) continue;
      reportedPairs.add(pairKey);
      const preview =
        shared.length <= 3 ? shared.join(", ") : `${shared.slice(0, 3).join(", ")} (+${shared.length - 3} more)`;
      overlaps.push({
        count: shared.length,
        line: `- [SHARED_SURFACE] #${num} <-> #${otherNum} (${shared.length}): ${preview}`,
      });
    }

    // 3. Unwired prose blockers
    for (const blockerNum of extractProseBlockers(body)) {
      if (blockerNum === num) continue;
      if (entry.blockedBy.has(blockerNum)) continue;
      if (await isIssueOpen(blockerNum)) {
        errors.push(
          `[UNWIRED_BLOCKER] #${num} mentions "blocked by #${blockerNum}" in prose, but native blocked_by edge is missing`,
        );
      }
    }

    // 4. Non-self-contained back-references
    const backRefs = extractBackRefs(body);
    if (backRefs.length > 0) {
      errors.push(
        `[BACK_REFERENCE] #${num} delegates rules via "${backRefs.join('", "')}" — copy the rule into this body`,
      );
    }
  }

  overlaps.sort((a, b) => b.count - a.count || a.line.localeCompare(b.line));
  if (overlaps.length > 0) {
    const scopeLabel = scanAllReady ? `batch + open ${READY_LABEL} tickets` : "scouted batch";
    console.log(`Shared surfaces within ${scopeLabel} (no blocked_by edge, ${overlaps.length} pair(s)):`);
    for (const o of overlaps) console.log(o.line);
  }

  if (errors.length === 0) {
    const scannedNote = scanAllReady ? ` (${openReady.length} open ${READY_LABEL} scanned)` : " (batch scope)";
    console.log(`clean: 0 hard errors across ${targets.length} target(s)${scannedNote}`);
    process.exit(0);
  }

  console.log(`\n${errors.length} hard error(s):`);
  for (const e of errors) console.log(`- ${e}`);
  process.exit(1);
}

if (import.meta.main) {
  await runCli();
}

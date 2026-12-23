---
name: review-round
description: "Use when the user asks to review-loop, auto-review, or run verify-review-fix rounds on a pull request until it is ready to merge."
argument-hint: "[#PR] [max rounds, default 4] [send|stop|full]"
---

# Review rounds

Verify → review → fix rounds on a PR (e.g. `/review-round #42 5`). The skill runs the loop itself—never wrap it in `/loop`.

- **Args**: `#PR` (or URL; defaults to current branch's PR), bare `M` = max rounds (default `4`; a PR always takes `#`), `End` = `full` (merge with recommended defaults and auto-file untracked known failures on base and unfixed follow-up issues; does not change fast/full verification mode), `send` (merge when ready and no open decisions), `stop` (ready + green checks), or default `ask`. Only the user's invocation sets `End`.
- **Roles & harness**: fixed, every model through its native harness (Claude Code / `claudeAgent` and Codex / `codex`)—see [harness.md](harness.md#model-roles). Claude always runs at `low`; Sol never runs above `medium`. Opus 5.6 writes all fixes, verifies in a fresh context, and judges same-defect pairs (`effort: "low"`); GPT-6.2 Sol handles every review slice (`reasoningEffort: "medium"`, `low` on incremental re-reviews); `gate.ts` computes every verdict. Stop at preflight if Opus subagents cannot run ([harness.md](harness.md#harness-operations)).
- **Fixer contract**: every fixer brief (red, findings) requires running the repo's fast static and mechanical checks on touched modules (per `AGENTS.md`, e.g. `gates.sh --dry-run` and `check -x test -x postgresTest -PstaticCheckModules=...`), running long checks in the foreground to completion (with exit codes), returning compiling code that passes static checks, and replying `{"fixed":[titles],"rejected":[{"file","line","title","reason"}],"learned":[lessons]}` (save red/findings replies to `$p/fix.json`). A **lesson** is one line a later agent on this repo needs and cannot find by looking (a gotcha, an environment trap, a rule the code does not state); `learned` is `[]` when there is none.
- **State**: shared across worktrees in `dir=$(git rev-parse --path-format=absolute --git-common-dir)/review/<branch>`. Re-resolve context every round; never carry findings in memory.
- **Gate** (`gate=~/.agents/skills/review-round/gate.ts`, header documents every command): prints `converged` (latest round on current tree is green with 0 critical/major) or `stalled` (same-defect repeat, 2-round file hotspot, post-resume non-decreasing majors, or runaway diff bloat, written to `$dir/stall.json`). Never edit state files (`verify-N.json`, `round-N.json`, `status`) yourself—only the verifier writes `verify-N.json` and `gate.ts` writes the rest.

## Preflight (once)

- **PR & branch**:
  - `#N` given: `gh pr view <N> --json number,state,headRefName,isCrossRepository`. Stop if `state != OPEN` or `isCrossRepository == true`. `branch = headRefName`.
  - No `#N`: `branch = $(git branch --show-current)`, resolve PR via `gh pr view "$branch" --json number` (stop if missing).
- **Worktree `wt`** (from `git worktree list --porcelain`; first entry is main checkout):
  - Reuse existing worktree for `branch` if checked out.
  - Otherwise create `wt` at the repo `AGENTS.md` worktree path (else `<main-checkout>.worktrees/<branch>`): `git fetch origin "$branch"`, then `git worktree add "$wt" "$branch" && git -C "$wt" merge --ff-only origin/"$branch"` (or `--track -b "$branch" origin/"$branch"` if no local branch). Stop if fast-forward fails.
  - Record origin: `mkdir -p "$dir"`, write `created` to `$dir/worktree-created` if created here, else `[ -f "$dir/worktree-created" ] || echo existing > "$dir/worktree-created"`.
  - Run the repo's frozen install (for git hooks) and fresh-checkout bootstrap (codegen, local env files per `AGENTS.md`) in `wt`.
- **End & tools**: `echo <ask|stop|send|full> > "$dir/end"`. Check `command -v bun`, `bun ~/.agents/skills/review-round/peer.ts --check` (Sol reviewer through `codex exec`), `bun ~/.agents/skills/review-round/peer.ts --check --model claude-opus-5-6` (Opus fixer, verifier, and same-defect judge through `claude -p`), `orchestrator_capabilities` under T3 (`claudeAgent` offers Opus; `codex` offers Sol). Under T3 Code, call `link_pull_request`.

From here on, start every shell call with `cd "$wt" &&` and set `peer`, `gate`, `dir`, `N`, `p`. Pass absolute paths under `wt` to all file tools and subagents.

## Loop

Repeat up to `M` times: run steps 1–4 below, then `cd "$wt" && bun $gate`:

- **Exit 0**: print the gate's verdict line and any `repeat:` / `hotspot:` lines.
  - `converged` → [hand over](handover.md).
  - `stalled` on `hotspot:` with no `$dir/stalls/` yet and rounds left in `M` → run [class fix](stopped.md#class-fix) without asking.
  - `stalled` on `hotspot:` after a class fix on this PR (any file) → run [reframe](stopped.md#reframe).
  - `stalled` otherwise → run [stopped loop](stopped.md#stopped-loop).
- **Exit 1**: run next round. When `gate` prints `review loop: reviews clean; run full verification next`, reviews have converged on the current tree—run the next round in **full** verification mode (heavy gates, integration/E2E suites, and live scenarios); since the tree did not change, `slice` will be empty and a green full verification converges immediately.
- **Exit 2**: broken gate—print stderr and stop.

The final full-verification round after `reviews clean` does not count toward `M`. Reaching `M` prints `review loop: capped after M rounds` and runs [stopped loop](stopped.md#stopped-loop). Any stop without hand-over runs [Release the stack](#release-the-stack) and [Decisions](#decisions).

## Resolve context (every round)

```bash
cd "$wt"
dir=$(git rev-parse --path-format=absolute --git-common-dir)/review/$(git branch --show-current)
N=$(bun $gate round); p="$dir/round-$N"
tree=$(bun $gate tree)
```

- Fetch `gh pr view --json number,baseRefName,body`.
- If `$dir/status` matches `<status> <tree>` for the current `tree`, take that branch of [Loop](#loop) immediately; ignore stale status for another tree.
- Run `bun $gate prepare $N --base <baseRefName>` (writes `$p/files.txt`, per-file patches, and `$p/base`).

## 1. Verify

Two modes keep review iterations fast while requiring full proof before convergence:

- **Fast mode (default during review/fix rounds, until `gate` prints `review loop: reviews clean; run full verification next`)**: run fast checks deterministically in the conductor shell with `bun $gate verify-fast $N -- '<cmd1>' ['<cmd2>' ...]` (no verifier dispatch, 0 LLM calls). `verify-fast` enforces fast-only commands (rejects `gates.sh`, `postgresTest`, `cucumber`/E2E, `:integration-tests:test`, and `:check` without `-x test`): select only compile, static checks/linters/formatters on touched modules, focused unit tests, and frontend `typecheck`/`lint`/`bun test` (< ~45s)—combine Gradle tasks where possible instead of booting multiple JVMs. `verify-fast` records `exec/*.json`, writes `verify-$N.json` with `"mode": "fast"`, and prints `green` or `red`. `gate.ts` never converges on a `fast` verification.
- **Full mode (once reviews are clean, or when reusing a full `verify-0.json` on an unchanged tree)**: merge base once first if any touched file moved on base, then run heavy checks (`gates.sh` **once**, `postgresTest`, domain Cucumber) from the conductor shell via detached `bun $gate exec $N -- '<cmd>'` + one blocking wait (`0` LLM polling turns inside Codex; `gate.ts` caps concurrent heavy Gradle/Cargo jobs across worktrees). Then dispatch the Opus 5.6 verifier (`effort: "low"`) with `bun $gate brief $N > "$p/verify.brief"` strictly for the 2–5 live scenarios and writing `verify-$N.json` (copying the conductor's finished `exec/*.json` records unchanged). On a multi-ticket stack merged top-down, enforce `fast` mode on lower layers and run `full` verification once on the assembled top layer.

1. **Checks**: find check commands from nearest `AGENTS.md`, package scripts, `Makefile`, `justfile`, or CI config (if none, live exercise alone decides). In fast mode, select only the fast static/unit subset; in full mode, select every required gate.
2. **Live exercise** *(full mode only)*: write **2–5 concrete scenarios (hard cap: 5)** with expected observable outcomes, focused strictly on real end-to-end wiring (DB/HTTP/UI); never duplicate acceptance matrices already covered by committed IT/PostgreSQL tests (`gate.ts verify` warns above 5):
   - **API/backend**: real service + real dev DB, real requests, assert responses and DB state.
   - **UI**: real browser via Playwright ([verifier.md](verifier.md)). Any hand-written UI file change requires ≥ 1 passing `surface: "browser"` scenario (`gate.ts brief` prints this requirement).
   - **CLI/library**: real command or throwaway script on the changed path.
   - Use the repo's `verify-<app>` skill recipes when present and name its path in the brief.
   - Keep adversarial/abuse probes (DoS/oversized/bypass scripts) and malformed-shape fuzzing payloads (`{}`, `[]` already covered by committed unit/PostgreSQL tests) in committed automated tests (`gate.ts exec`), never in live-exercise scripts ([safety refusal](harness.md#verifier-safety-refusal)).
   - Skip the exercise only for non-executable diffs (docs, comments, tests only) and state why.
3. **Isolation**: use the parallel-session ports/DB/containers documented in `AGENTS.md` (or default ports if none; port in use → `blocked: port <port> in use`, never touch another session's server).
4. **Stack** (repos with `verify-<app>` Doctor/Launch/Cleanup): run Doctor from `wt` before dispatching:
   - free → acquire slot, build if needed, Launch, record in `$dir/stack`;
   - ready & launched by this loop → keep if current, else Cleanup → rebuild → Launch;
   - busy (another session) → launch nothing; verifier reports `blocked`.
   Add `the loop launched the stack; do not launch or clean it up` to the brief.

**Reuse first**: look for an earlier `verify-K.json` matching `$tree`:
`K=$(rg -l -F "$tree" --max-depth 1 -g 'verify-*.json' "$dir" | sed -E 's/.*verify-([0-9]+)\.json$/\1/' | sort -n | tail -1)`.
If `K < N`, run `bun $gate reuse $K $N` then `bun $gate verify $N`; if `K == N` (from a closing verification), run `bun $gate verify $N`. If green, skip dispatch; if red/blocked, run `bun $gate attempt $N` and dispatch.

**Brief & carry**: run `bun $gate brief $N > "$p/verify.brief"`. Stderr prints the latest green round `K`, files changed since its tree, and carry candidates:
- Rerun path-scoped checks (with `--since <head of verify-K>`), any check/scenario that failed/blocked after `K`, and any slow suite or scenario reached by changed files (build/dep/config changes reach everything; migrations reach affected tables/seeds or everything for core tables; rerun when unsure). Rerun a failed slow suite filtered to its failed classes/tags unless changes hit the whole suite.
- Carry every other candidate by appending stderr's `Carried entries:` header and those JSON lines unchanged; print carried entries alongside changed files.
- Append exact check commands (paths relative to `wt`), scenarios, isolation rule, stack line, and a compact ≤ 10-line runtime snippet (active slot, ports, base URL, auth credentials/command, and exact `verify-<app>` recipe heading) so the verifier never dumps `verify-<app>/SKILL.md`, `verifier-notes.md`, or `backend/README.md` into context.
- Before dispatching the **first `full` verification** (never after a green `full` verification unless a touched file moved on base or GitHub reports `CONFLICTING`), run [Land](handover.md#land) step 1's base listing; if any touched file moved on base, merge base once first, then re-run `prepare` and `brief`. Skip base merges when base moved only in unrelated files. Dispatch the [Verifier](#verifier).

**Act on `bun $gate verify $N`** (never the agent's summary):
- `green` → continue.
- `green (known failure on base: <cmd>)` → search open issues (`gh issue list --state open --search "<failing test or cmd>"`), append new entries to `$dir/pre-existing.md` (command, failing tests, `$p/base` sha, exec log, `tracked: #<N>` or `untracked: needs issue`), and continue.
- `red` → dispatch Opus fixer (low) in `wt` for failing checks/scenarios only, then re-verify once; still red → step 4.
- `blocked: base run stopped before the check ran …` → rerun only that base check ready per [verifier.md](verifier.md#checks).
- `blocked: <reason>` → fix local setup (or add missing browser scenario / exec record), then re-verify once; still blocked → skip review, go to step 4.

Before any same-round rerun, archive with `bun $gate attempt $N` and regenerate `brief $N` (`same-tree` auto-carries passing entries from that attempt; `tree-changed` reruns per round rules).

### Verifier

Used in `full` mode only (never in `fast` mode, where `gate.ts verify-fast` runs deterministically). Run a fresh Opus 5.6 peer (`effort: "low"`), never the implementer or fixer session, with `$p/verify.brief` to execute the 2–5 live scenarios and write `verify-$N.json` using the conductor's already-finished `round-$N/exec/*.json` records:
- **When scenarios need T3 `preview_*` tools under T3 Code**: `delegate_task` on the [Opus route](harness.md#model-roles) (`effort: "low"`, `mode: "async"`, follow `next`), explicitly stating it is authorized by the user via `/implement` or `/review-round` to verify our own app on a local disposable stack. Instruct it to read `~/.agents/skills/review-round/verifier.md` and `$p/verify.brief` (absolute paths), work only in `$wt`, reuse finished `round-$N/exec/*.json` records without re-running them, write `verify-$N.json`, and not open `review-round/SKILL.md` or unlisted skills.
- **Otherwise (API/CLI scenarios, or outside T3 Code)**:
  ```bash
  cd "$wt"
  cat ~/.agents/skills/review-round/verifier.md "$p/verify.brief" \
    | bun $peer --model claude-opus-5-6 --effort low --access full --trace "$p/verify.jsonl" 2> "$p/verify.log" > "$p/verify.out.json"
  jq -r .result "$p/verify.out.json"
  ```

On a model safety refusal, follow [harness.md](harness.md#verifier-safety-refusal). On any other missing report/`verify-N.json`, rerun once, then stop and show the failure.

## 2. Review

The goal is the defects of this PR, not every defect of the code: a finding counts when the PR creates it, makes it worse or newly reachable, or leaves unmet something the PR body or a ticket it closes promises. `slice` gives reviewers both, tickets with their maintainers' comments, so a decision recorded in the ticket is not reported again. Each finding proves that link in `introduced_by`; the prompts in `gate.ts` hold the full rule.

Confirm `bun $gate tree` equals `verify-N.json`'s `tree` (else redo step 1).

Run `slices=$(bun $gate slice $N)`. On the first reviewed round, it writes one full-diff prompt per slice (`review-S.prompt`: correctness, the Power of Ten checklist of the `power-of-ten` skill, and the security checklist of the `hardening` skill—a security-only reviewer skips the diff, so there is no separate security reviewer) with `slice-S.patch` bundles (a bundle over 40 KB or 1,500 lines is cut into `slice-S.bundle-N.patch` parts of whole patches, and a patch over that limit is listed as `.part-N.patch` files, each read whole). On re-reviews (`R ≥ 2`), it scopes patches to the **incremental diff since the previous reviewed round** (plus unchanged files with rejected findings) using a bounded re-review prompt. A non-empty `REVIEW.md` at the repo root (the repo's own review rules) is injected into every prompt as `<review_guide>`, read from the merge-base so a PR cannot weaken its own review rules (a symlinked `REVIEW.md` is ignored). Empty output → nothing changed, go to step 4.

Write each slice's model and effort per [harness.md](harness.md#model-roles) to `$p/route`, one `<slice> gpt-6.2-sol <effort>` line per name in `$slices`: `medium` on the first reviewed round (`R == 1`), `low` on incremental re-reviews (`R ≥ 2`).

Run up to 8 reviewer peers in parallel (fresh context, read-only), then `bun $gate reviewed $N`. Always run headless `peer.ts` (including under T3 Code—never `delegate_task` unless `peer.ts` cannot run): it writes traces directly to disk with zero tokens in conductor context and zero MCP cold-start overhead:
```bash
cd "$wt"
i=0
while read -r S model effort; do
  bun $peer --model "$model" --effort "$effort" --access read --schema ~/.agents/skills/review-round/reviewer-schema.json --add-dir "$p" \
    --trace "$p/review-$S.jsonl" < "$p/review-$S.prompt" 2> "$p/review-$S.log" > /dev/null &
  i=$((i + 1)); [ $((i % 8)) -eq 0 ] && wait
done < "$p/route"
wait
bun $gate reviewed $N
```
Fallback under T3 Code (only when `peer.ts` cannot run): `delegate_task` per slice `S` (Sol route, `reasoningEffort: "medium"`, `mode: "async"`), paginate `t3_thread_read(threadId, view: "activity", afterPosition: -1, limit: 100, maxCharsPerItem: 20000)` to `$p/review-$S.jsonl`, then run `bun $gate reviewed $N`; never read T3's internal SQLite database.

`reviewed` writes `review-S.json` only from proven traces (schema valid + every slice file opened). Exit 1 → rerun the slices listed on `rerun:` once; still exit 1 → stop and show details. Print the per-reviewer summary lines after the round line. Never self-review, never hand-write `review-S.json`, and never edit generated prompts (change `gate.ts` instead).

## 3. Fix

Fix `critical` and `major` findings; the fixer may also fold in cheap, local `minor` findings in files it already edits (remaining `minor` and `nit` findings go to the human summary in [hand over](handover.md), with no extra round).

Run one fixer via headless `peer.ts` (never `delegate_task`) with `$wt`, the PR body, merged critical/major findings, and their patch paths:
- **Small fixes** (≤ 2 files, < 50 changed lines: tests, docs, UI polish, lint/format, snapshots): **Opus 5.6** (`low`, `--max-turns 25`): `cd "$wt" && bun $peer --model claude-opus-5-6 --effort low --max-turns 25 --access full --trace "$p/fix.jsonl" < "$p/fix.prompt" 2> "$p/fix.log" > "$p/fix.out.json"`.
- **Non-trivial fixes** (domain, engine, security, or > 2 files): **Opus 5.6** (`low`, `--max-turns 45`): `cd "$wt" && bun $peer --model claude-opus-5-6 --effort low --max-turns 45 --access full --trace "$p/fix.jsonl" < "$p/fix.prompt" 2> "$p/fix.log" > "$p/fix.out.json"`.
- Pattern findings: grep and fix every instance this PR adds or changes.
- Defects in unasked-for robustness (locks, retries, caches): prefer deleting that code over hardening it.
- Reject a finding only with a one-sentence reason (wrong, not introduced by the PR, contradicts intent, unreachable/hypothetical, preference). For an unsettled product/business rule or a finding contradicting an explicit ticket rule, settle it on the **first** round it appears: either reject with `decision:` (question, recommendation, evidence) so later reviewers see it in `<recorded_decisions>` instead of repeating it, or, when the ticket rule itself is insecure, replace the rule once and record that deviation in `$dir/decisions.md` rather than patching around it across rounds. Do not commit.

Append every `decision:` rejection to `$dir/decisions.md` (delivered once at the end, never mid-run).

## 4. Record

1. If working tree changed: `git add -A && git commit -m "chore(review): round N" && git push`.
2. Run `bun $gate record $N --fix "$p/fix.json"` (omit `--fix` if no fixer ran). Copy its `Round N: …` line verbatim into your reply.
3. **Journal**: append the fixer's `learned` lines and any lesson you learned this round (a setup fix, a verifier block) to `$dir/lessons.md`. Then post the round comment on the PR, unless `gh pr view <number> --json comments --jq '.comments[].body' | rg -qF '<!-- review-round N -->'` finds it already posted:
   ```markdown
   <!-- review-round N -->
   **Review round N**: `<Round N: … line>`
   Reviewers: <slice model effort, one per slice, or none>
   Fixed: <finding or failing check → commit short sha, one per line, or none>
   Rejected: <finding: reason, one per line, or none>
   Learned: <lessons, or none>
   ```
   Summarize and link commits or files; never paste secrets, personal data, payloads, or raw logs (the repo's journal rules in `AGENTS.md` win when present).
4. Run `bun $gate`.

## Hand over

After `converged`, follow [handover.md](handover.md).

## Release the stack

On any stop (converged, stalled, capped, broken), before [Decisions](#decisions): if `$dir/stack` exists, run `verify-<app>` Cleanup from `wt`, release any slot per `AGENTS.md`, and remove `$dir/stack`. Never clean up a stack another session launched.

## Decisions

On any stop, print `$dir/decisions.md` (if present) as closed questions with options, recommendation, built-in default, and evidence.

Then print `$dir/pre-existing.md` (if present): keep `tracked: #<N>` links as-is, and draft one issue per untracked known failure on base with `agent-ready-issue`. At [hand over](handover.md) (or stop in `full` mode): `full` files every untracked known failure on base and every unfixed new/follow-up defect (redesign/contract-change defects or `Known limits` open majors, deduped against open issues); `send` files only the untracked known failures on base; `ask` and `stop` file only if the user chooses so.

## Measure noise

`bun ~/.agents/skills/review-round/noise.ts <repo>...` reports per-loop rounds, majors, rejection rates/reasons, and verify minutes. High rejection share → tune `reviewTask()` in `gate.ts`. Repeated rejection reasons or an overgrown `REVIEW.md` feed `/retro`, which updates and prunes `REVIEW.md` and `AGENTS.md`.

Before and after a prompt change, `bun ~/.agents/skills/review-round/eval.ts [case-id...]` runs the real reviewer prompts live (GPT-6.2 Sol `medium` by default; `--model`/`--effort` to compare another model) against the known-answer cases in `evals/` (defects that must be caught, clean diffs that must stay clean) and prints `must_catch` recall and `must_stay_clean` clean rate. Exit 1 = a regression. `eval.ts --dry-run` only validates the cases and builds their prompts; it calls no model and measures nothing.

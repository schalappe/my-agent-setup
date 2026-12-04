---
name: review-round
description: "Use when the user asks to review-loop, auto-review, or run verify-review-fix rounds on a pull request until it is ready to merge."
argument-hint: "[#PR] [max rounds, default 5] [send|stop|full]"
---

# Review rounds

Verify → review → fix rounds on a PR (e.g. `/review-round #42 5`). The skill runs the loop itself—never wrap it in `/loop`.

- **Args**: `#PR` (or URL; defaults to current branch's PR), bare `M` = max rounds (default `5`; a PR always takes `#`), `End` = `full` (merge with recommended defaults and auto-file untracked pre-existing and unfixed follow-up issues; does not change fast/full verification mode), `send` (merge when ready and no open decisions), `stop` (ready + green checks), or default `ask`. Only the user's invocation sets `End`.
- **Roles & harness**: fixed across Claude Code, Codex, and T3 Code—see [harness.md](harness.md#model-roles). Opus 5.5 writes all fixes (medium for red/minor/CI/merge, high for findings); Gemini 4 Neon (`high`) reviews R1 slices touching a sensitive surface and re-checks fixes of `critical` findings it raised; GPT-6.2 Sol handles R1 correctness of other source slices and `sec-*` slices on API/untrusted input or dependencies (`high`), verification, test/doc-only slices, other security slices and every other R2+ re-review (`medium`), and same-defect judgments (`low`); `gate.ts` computes every verdict. Stop at preflight if Opus subagents cannot run ([harness.md](harness.md#harness-operations)).
- **Fixer contract**: every fixer brief (red, findings, minor pass) requires running the repo's fast static and mechanical checks on touched modules (per `AGENTS.md`, e.g. `gates.sh --dry-run` and `check -x test -x postgresTest -PstaticCheckModules=...`), running long checks in the foreground to completion (with exit codes), returning compiling code that passes static checks, and replying `{"fixed":[titles],"rejected":[{"file","line","title","reason"}],"learned":[lessons]}` (save red/findings replies to `$p/fix.json`). A **lesson** is one line a later agent on this repo needs and cannot find by looking (a gotcha, an environment trap, a rule the code does not state); `learned` is `[]` when there is none.
- **State**: shared across worktrees in `dir=$(git rev-parse --path-format=absolute --git-common-dir)/review/<branch>`. Re-resolve context every round; never carry findings in memory.
- **Gate** (`gate=~/.agents/skills/review-round/gate.ts`, header documents every command): prints `converged` (latest round on current tree is green with 0 critical/major) or `stalled` (same-defect repeat, 3-round file hotspot, post-resume non-decreasing majors, or runaway diff bloat, written to `$dir/stall.json`). Never edit state files (`verify-N.json`, `round-N.json`, `status`) yourself—only the verifier writes `verify-N.json` and `gate.ts` writes the rest.

## Preflight (once)

- **PR & branch**:
  - `#N` given: `gh pr view <N> --json number,state,headRefName,isCrossRepository`. Stop if `state != OPEN` or `isCrossRepository == true`. `branch = headRefName`.
  - No `#N`: `branch = $(git branch --show-current)`, resolve PR via `gh pr view "$branch" --json number` (stop if missing).
- **Worktree `wt`** (from `git worktree list --porcelain`; first entry is main checkout):
  - Reuse existing worktree for `branch` if checked out.
  - Otherwise create `wt` at the repo `AGENTS.md` worktree path (else `<main-checkout>.worktrees/<branch>`): `git fetch origin "$branch"`, then `git worktree add "$wt" "$branch" && git -C "$wt" merge --ff-only origin/"$branch"` (or `--track -b "$branch" origin/"$branch"` if no local branch). Stop if fast-forward fails.
  - Record origin: `mkdir -p "$dir"`, write `created` to `$dir/worktree-created` if created here, else `[ -f "$dir/worktree-created" ] || echo existing > "$dir/worktree-created"`.
  - Run the repo's frozen install (for git hooks) and fresh-checkout bootstrap (codegen, local env files per `AGENTS.md`) in `wt`.
- **End & tools**: `echo <ask|stop|send|full> > "$dir/end"`. Check `command -v bun`, `bun ~/.agents/skills/review-round/peer.ts --check`, `orchestrator_capabilities` under T3 (Sol route, Opus route, and `antigravity` / `gemini-4-neon`; a missing Neon route triggers the [Neon fallback](harness.md#gemini-4-neon-fallback), not a stop). Under T3 Code, call `link_pull_request`.

From here on, start every shell call with `cd "$wt" &&` and set `peer`, `gate`, `dir`, `N`, `p`. Pass absolute paths under `wt` to all file tools and subagents.

## Loop

Repeat up to `M` times: run steps 1–4 below, then `cd "$wt" && bun $gate`:

- **Exit 0**: print the gate's verdict line and any `repeat:` / `hotspot:` lines.
  - `converged` → if `$dir/minor-pass` is missing, run [minor-pass.md](minor-pass.md); else [hand over](handover.md).
  - `stalled` on `hotspot:` with no `$dir/stalls/` yet and rounds left in `M` → run [class fix](stopped.md#class-fix) without asking.
  - `stalled` otherwise → run [stopped loop](stopped.md#stopped-loop).
- **Exit 1**: run next round. When `gate` prints `review loop: reviews clean; run full verification next`, reviews have converged on the current tree—run the next round in **full** verification mode (heavy gates, integration/E2E suites, and live scenarios); since the tree did not change, `slice` will be empty and a green full verification converges immediately.
- **Exit 2**: broken gate—print stderr and stop.

The final full-verification round after `reviews clean` and the minor pass's follow-up round do not count toward `M`. Reaching `M` prints `review loop: capped after M rounds` and runs [stopped loop](stopped.md#stopped-loop). Any stop without hand-over runs [Release the stack](#release-the-stack) and [Decisions](#decisions).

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

- **Fast mode (default during review/fix rounds, until `gate` prints `review loop: reviews clean; run full verification next`)**: run `bun $gate brief $N --fast > "$p/verify.brief"`. Assign only fast checks (compile, static checks/linters/formatters on touched modules, focused unit tests, frontend `typecheck`/`lint`/`bun test`)—no heavy integration/Cargo/Cucumber suites and no live stack launch. The verifier writes `"mode": "fast"` in `verify-$N.json`. `gate.ts` never converges on a `fast` verification.
- **Full mode (once reviews are clean, or when reusing a full `verify-0.json` on an unchanged tree)**: run `bun $gate brief $N > "$p/verify.brief"`. Green requires both full repo checks (`gates.sh`, `postgresTest`, domain Cucumber, etc.) and a live exercise (tests alone are not proof).

1. **Checks**: find check commands from nearest `AGENTS.md`, package scripts, `Makefile`, `justfile`, or CI config (if none, live exercise alone decides). In fast mode, select only the fast static/unit subset; in full mode, select every required gate.
2. **Live exercise** *(full mode only)*: write 2–5 concrete scenarios with expected observable outcomes:
   - **API/backend**: real service + real dev DB, real requests, assert responses and DB state.
   - **UI**: real browser via Playwright ([verifier.md](verifier.md)). Any hand-written UI file change requires ≥ 1 passing `surface: "browser"` scenario (`gate.ts brief` prints this requirement).
   - **CLI/library**: real command or throwaway script on the changed path.
   - Use the repo's `verify-<app>` skill recipes when present and name its path in the brief.
   - Keep adversarial/abuse probes (DoS/oversized/bypass scripts) and malformed-shape fuzzing payloads (`{}`, `[]` already covered by committed unit/PostgreSQL tests) in committed automated tests (`gate.ts exec`), never in live-exercise scripts ([cyber_policy](harness.md#codex-cyber_policy-refusal)).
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
- Append exact check commands (paths relative to `wt`), scenarios, isolation rule, stack line, and `verify-<app>` path (never restate paths or contract already in `brief`/`verifier.md`).
- Before dispatching, run [Land](handover.md#land) step 1's base listing; if any file moved on base, merge base first, then re-run `prepare` and `brief`. Dispatch the [Verifier](#verifier).

**Act on `bun $gate verify $N`** (never the agent's summary):
- `green` → continue.
- `green (known failure on base: <cmd>)` → search open issues (`gh issue list --state open --search "<failing test or cmd>"`), append new entries to `$dir/pre-existing.md` (command, failing tests, `$p/base` sha, exec log, `tracked: #<N>` or `untracked: needs issue`), and continue.
- `red` → dispatch Opus fixer (medium) in `wt` for failing checks/scenarios only, then re-verify once; still red → step 4.
- `blocked: base run stopped before the check ran …` → rerun only that base check ready per [verifier.md](verifier.md#checks).
- `blocked: <reason>` → fix local setup (or add missing browser scenario / exec record), then re-verify once; still blocked → skip review, go to step 4.

Before any same-round rerun, archive with `bun $gate attempt $N` and regenerate `brief $N` (`same-tree` auto-carries passing entries from that attempt; `tree-changed` reruns per round rules).

### Verifier

Run the GPT-6.2 Sol peer ([harness.md](harness.md#model-roles)) with `$p/verify.brief`:
- **Under T3 Code**: `delegate_task` (`codex`, `gpt-6.2-sol`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`), explicitly stating it is authorized by the user via `/implement` or `/review-round` to verify our own app on a local disposable stack. Instruct it to read `~/.agents/skills/review-round/verifier.md` and `$p/verify.brief` (absolute paths), work only in `$wt`, run checks via `bun $gate exec $N -- '<command>'`, write `verify-$N.json`, and not open `review-round/SKILL.md` or unlisted skills.
- **Outside T3 Code**:
  ```bash
  cd "$wt"
  cat ~/.agents/skills/review-round/verifier.md "$p/verify.brief" \
    | bun $peer --model gpt-6.2-sol --effort medium --access full --trace "$p/verify.jsonl" 2> "$p/verify.log" > "$p/verify.out.json"
  jq -r .result "$p/verify.out.json"
  ```

On OpenAI `cyber_policy` abort, follow [harness.md](harness.md#codex-cyber_policy-refusal). On any other missing report/`verify-N.json`, rerun once, then stop and show the failure.

## 2. Review

Confirm `bun $gate tree` equals `verify-N.json`'s `tree` (else redo step 1).

Run `slices=$(bun $gate slice $N)`. It writes correctness (`review-S.prompt`) and, for non-test/non-doc slices, security (`review-sec-S.prompt`) prompts and `slice-S.patch` bundles—full diff on the first reviewed round, only files changed since the previous reviewed round (plus rejected-finding files) on re-reviews. A non-empty `REVIEW.md` at the repo root (the repo's own review rules) is injected into every prompt as `<review_guide>`, read from the merge-base so a PR cannot weaken its own review rules (a symlinked `REVIEW.md` is ignored). Empty output → nothing changed, go to step 4.

Pick each slice's model and effort per [harness.md](harness.md#model-roles) and write them to `$p/route`, one `<slice> <model> <effort>` line per name in `$slices` (e.g. `A gpt-6.2-sol high`):
- `gemini-4-neon` (`high`): round 1 correctness and `sec-*` slices touching a [sensitive surface](harness.md#sensitive-surface), and round 2+ slices re-checking the fix of a `critical` finding that a Neon reviewer raised (per the earlier round's `route`). Without a Neon route, write `gpt-6.2-sol high` instead ([Neon fallback](harness.md#gemini-4-neon-fallback)).
- `gpt-6.2-sol` (`high`): other round 1 correctness slices that have a `sec-*` twin (the gate writes one only for slices with source files), and round 1 `sec-*` slices on API/untrusted-input handling or dependency changes.
- `gpt-6.2-sol` (`medium`): round 1 correctness slices without a `sec-*` twin (test/doc-only), other `sec-*` slices, and every other round 2+ slice, including re-checks of a `critical` finding a Sol reviewer raised.

Run up to 8 reviewer peers in parallel (fresh context, read-only), then `bun $gate reviewed $N`:
- **Under T3 Code**: `delegate_task` per slice `S` (`antigravity` / `gemini-4-neon` with `options: { thought_level: "<slice-effort>" }`, or the Sol route from `orchestrator_capabilities` with `reasoningEffort: "<slice-effort>"`, `mode: "async"`), instructing it to read `$p/review-$S.prompt` in `$wt` (read-only), print `$p/slice-<letter>.patch` with one `cat`, reply ONLY with JSON matching `~/.agents/skills/review-round/reviewer-schema.json`, and open no other skills. When done, paginate `t3_thread_read(threadId, view: "activity", afterPosition: -1, limit: 100, maxCharsPerItem: 20000)` to `$p/review-$S.jsonl` (one page per line), then run `bun $gate reviewed $N`. If Sol activity pages are too large or truncated, run Sol slices with `peer.ts --model gpt-6.2-sol --effort <slice-effort> --trace "$p/review-$S.jsonl"` below instead (writes directly to disk with zero tokens in conductor context); never read T3's internal SQLite database.
- **Outside T3 Code**:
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

`reviewed` writes `review-S.json` only from proven traces (schema valid + every slice file opened). Exit 1 → rerun the slices listed on `rerun:` once; still exit 1 → stop and show details. Print the per-reviewer summary lines after the round line. Never self-review, never hand-write `review-S.json`, and never edit generated prompts (change `gate.ts` instead).

## 3. Fix

Fix `critical` and `major` findings where `pre_existing` is false; the fixer may also fold in cheap, local `minor` findings in files it already edits (remaining `minor` goes to [minor-pass.md](minor-pass.md) after convergence; `nit` goes to the human). Append `pre_existing: true` findings to `$dir/pre-existing.md` (deduped by file + title).

Dispatch one Opus subagent (high) with `$wt`, the PR body, merged critical/major findings, and their patch paths:
- Pattern findings: grep and fix every instance in the repo.
- Defects in unasked-for robustness (locks, retries, caches): prefer deleting that code over hardening it.
- Reject a finding only with a one-sentence reason (wrong, outside diff, contradicts intent, unreachable/hypothetical, preference). For an unsettled product/business rule or a finding contradicting an explicit ticket rule, settle it on the **first** round it appears: either reject with `decision:` (question, recommendation, evidence) so later reviewers see it in `<recorded_decisions>` instead of repeating it, or, when the ticket rule itself is insecure, replace the rule once and record that deviation in `$dir/decisions.md` rather than patching around it across rounds. Do not commit.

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

After `converged` (and the minor pass), follow [handover.md](handover.md).

## Release the stack

On any stop (converged, stalled, capped, broken), before [Decisions](#decisions): if `$dir/stack` exists, run `verify-<app>` Cleanup from `wt`, release any slot per `AGENTS.md`, and remove `$dir/stack`. Never clean up a stack another session launched.

## Decisions

On any stop, print `$dir/decisions.md` (if present) as closed questions with options, recommendation, built-in default, and evidence.

Then print `$dir/pre-existing.md` (if present): keep `tracked: #<N>` links as-is, and draft one issue per untracked bug with `agent-ready-issue`. At [hand over](handover.md) (or stop in `full` mode): `full` files every untracked pre-existing bug and every unfixed new/follow-up defect (redesign/contract-change defects, `Known limits` open majors, or critical/major findings from a reverted minor pass, deduped against open issues); `send` files only untracked `known failure on base` checks and leaves other pre-existing findings drafted; `ask` and `stop` file only if the user chooses so.

## Measure noise

`bun ~/.agents/skills/review-round/noise.ts <repo>...` reports per-loop rounds, majors, rejection rates/reasons, pre-existing counts, and verify minutes. High rejection share → tune `REVIEW_TASK` in `gate.ts`. Repeated rejection reasons or an overgrown `REVIEW.md` feed `/retro`, which updates and prunes `REVIEW.md` and `AGENTS.md`.

Before and after a prompt change, `bun ~/.agents/skills/review-round/eval.ts [case-id...]` runs the real reviewer prompts live (GPT-6.2 Sol `high` by default; `--model`/`--effort` to compare another Codex reviewer) against the known-answer cases in `evals/` (defects that must be caught, clean diffs that must stay clean) and prints `must_catch` recall and `must_stay_clean` clean rate. Exit 1 = a regression. `eval.ts --dry-run` only validates the cases and builds their prompts; it calls no model and measures nothing.

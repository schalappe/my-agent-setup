---
name: implement
description: "Use when the user wants one ticket, or a spec and its tickets, implemented end to end through subagents."
disable-model-invocation: true
argument-hint: "<issue>... [max rounds, default 4] [send|stop|full]"
---

Implement the named issue(s): one ticket, or a spec forming a **task graph** (blocking edges give a ready **frontier**). Each parent stands for all its open sub-issues at every depth; closed issues count as done; two or more open tickets use the **spec shape**.

A trailing `[M] send|stop|full` sets `review-round`'s optional max rounds (bare integer `M`, default `4`; issues take `#` or a URL) and `End`: continue past the draft PR through the review loop until ready to merge (`stop`), merged when no open decisions remain (`send`), or merged with recommended defaults and auto-filed issues (`full`), opening the draft PR at step 4 regardless of tracker. Only the user's invocation sets `End`. Fetch each reference and state its title before starting; ask if ambiguous. If no issue tracker is configured, tell the user to run `/setup-repo`.

## Main is the conductor

Main owns scope, decisions, and acceptance: read the tickets, spec, touched projects' `AGENTS.md`, and returned diffs. Delegate exploration and code to subagents and communicate via **context pointers** (specs, tickets, notes files, commits), never restated prose.

Subagents report open product/business questions instead of guessing. Main answers from tickets, docs, or conversation, asks the user when it is their call (with an `End`, see [Decisions with an End](#decisions-with-an-end)), and resumes the subagent with the answer. At the end, Main **harmonises** what was built against what was asked and decided, closing every gap until they match.

Model roles and harness mapping are fixed: see [harness.md](../review-round/harness.md#model-roles) (Opus 5.6 `low` or Sol `low` runs the conductor; Opus 5.6 writes all code and fixes and handles read-only exploration, mechanical tasks, and live verification scenarios; GPT-6.2 Sol runs reviews and plan critiques). **Run every worker (explorer, critique, implementer, simplify) via headless `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts` in the shell, so workers boot with 0 MCP tools and 0 conductor token bloat.** Keep each conductor thread to **1–2 tickets** (or stop and ask for `/compact` / a fresh thread before starting ticket 3) so conductor context stays bounded.

### Decisions with an End

With `send`/`stop`/`full`, the user is away: build on your recommended default and append the question, options, recommendation, default, and evidence to `$dir/decisions.md` (`dir=$(git rev-parse --path-format=absolute --git-common-dir)/review/<branch>`). `review-round` prints it at the end; `send` asks before merging while it exists, while `full` merges with those recorded defaults. Ask immediately only when a default is unsafe (spends money, changes security or public interface, deletes data, irreversible migration, or ambiguous goal).

### Journal

On GitHub, a ticket's parent issue is the journal sessions share across machines; the repo's journal rules in `AGENTS.md` set the comment format and the shared resources to claim.

- **Read** (step 1): each ticket's parent thread (`gh issue view <parent> --comments`) for claims, blockers, and lessons that change the plan.
- **Start** (step 4, once the branch exists): comment on the parent: ticket, branch, `hostname`, shared resources taken.
- **Blocked**: when a ticket blocks, comment on its parent: what blocks, what was tried, what unblocks it.
- **Lessons**: append implementers' `learned` lines to `$dir/lessons.md` of the ticket's branch, where `review-round` promotes the durable ones into the docs before merge.
- **Finish** (step 10): comment on the parent: PR opened, lessons so far. `review-round`'s hand-over posts the merged comment.

## Steps

1. Read the tickets/spec and their parent threads ([Journal](#journal)), and build the task graph (on GitHub: `bun ~/.agents/skills/implement/plan-graph.ts <owner/repo> <issue>...`). Record `git -C <main-checkout> status --porcelain` as baseline.
2. **Exploration context pack (optional)**: skip it when the ticket already names where to work (its **Size and pointers** section, or clear files or seams), because the implementer can read those itself. When the targets are unknown, or several tickets share unfamiliar code, run a bounded read-only **Opus 5.6** (`low`, `--max-turns 25`) worker via headless `peer.ts` (`bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort low --max-turns 25 --access read --trace "$dir/explore.jsonl" < "$dir/explore.prompt" > "$dir/explore.out.json"`, then save `jq -r .result "$dir/explore.out.json"` to `$dir/explore.md`) listing the exact `file:line` targets, surrounding patterns, and test fixtures for each ticket, so implementers start editing immediately without burning turns on codebase searches.
3. *(Only for `L` tickets or multi-ticket specs; skip for single `XS`/`S`/`M` tickets—`review-round` covers them on the diff)* Run the [plan critique](../review-round/harness.md#model-roles) on GPT-6.2 Sol (`low`) over the tickets, spec, and task graph unless a peer already reviewed this version. Resolve each objection before implementing; an objection resolved by adding a guard, refusal, or exclusion to a list sends the ticket to [reframe](../review-round/stopped.md#reframe), not to a plan addendum.
4. Create the worktree and branch, then post the [Journal](#journal) start comment:
   - **One ticket**: a feature branch; the implementer works on it directly.
   - **Spec shape**:
     - **Stacked PRs** (for multi-ticket specs—one branch and draft PR per ticket—or a backend/frontend split only when a single full-stack ticket's hand-written production code far exceeds the repo's PR size limit, e.g. ~3,000 lines; tests, fixtures, and generated files do not count toward that limit, and **never** split a ticket's own tests or fixtures into a separate stacked PR): each PR targets the previous branch and lands with merge commits, never squash (squashing a stack drops the upper PRs' changelog entries or replays lower PRs' changes in the next diff), following the repo's stack doc (e.g. `docs/agents/pr-stacks.md`) for merge order when present, otherwise top down. Pipeline **implementation** of ticket N+1 in parallel while PR N runs `review-round`; wait until PR N stabilizes shared contracts/schema before starting `review-round` on PR N+1, and check base drift before launching any container or stack build. When landing a stack top-down, **strictly enforce deterministic `fast` verification on every lower layer** and run `full` verification + Cucumber once on the assembled top layer instead of paying a separate full verification per layer.
     - **Integration branch** (small multi-ticket specs fitting one PR): each implementer uses its own branch/worktree; a merger subagent merges finished tickets into the integration branch. Open a draft PR after the first merge when the tracker uses PRs or `End` is set, referencing every closed issue.
5. Run one **implementer** per frontier ticket on Opus 5.6 (`low`, `--max-turns 75`) via headless `peer.ts` (it runs with 0 MCP tools, `--disable-slash-commands`, and `--tools Read,Grep,Glob,Edit,Write,Bash`; run with `Bash(run_in_background: true)` and end turn until it completes—never `nohup … &` + `sleep` loops). If an implementer hits the 75-turn cap unfinished, commit its WIP checkpoint and launch a fresh `peer.ts` continuation from the diff rather than letting one run loop indefinitely:
   ```bash
   cd "$wt" && bun ~/.agents/skills/review-round/peer.ts \
     --model claude-opus-5-6 --effort low --max-turns 75 --access full \
     --trace "$dir/implement.jsonl" < "$dir/implement.prompt" 2> "$dir/implement.log" > "$dir/implement.out.json"
   ```
   Each implementer:
   - verifies its worktree base and resets onto it if wrong;
   - starts from the step 2 exploration pack, or from the ticket's pointers when step 2 was skipped, inside `$wt` (using native `Read`, `Grep`, `Glob`, `Edit`, `Write`; `peer.ts` enforces this via `--append-system-prompt`), and runs the repo's frozen install before its first commit so hooks work;
   - builds via `tdd`, iterating on fast unit/PostgreSQL tests and static checks on every changed module (redirecting Gradle output to a log file and inspecting only failures; one Gradle command at a time, since builds of one worktree wait on each other), runs at most **one** targeted integration-test pass before committing, then runs the whole unit suite and static checks of every changed module once, in a single Gradle command, on the final code (a changed default or shared setting breaks tests far from the diff; leave the repo's completion gate to `review-round`'s `full` verification), checks the repo's high-defect invariants before finishing (office-scope/permissions, single enforcement seam instead of refusal lists, Jackson request fields, lock/pool release, positional refusal error args), and folds a quick self-simplification pass into its final slice before reporting done;
   - with an `End`, runs its last static checks and focused unit tests on the final code through `cd "$wt" && bun ~/.agents/skills/review-round/gate.ts exec 1 -- '<command>'`, and reports the exact command strings, so round 1's `verify-fast` reuses each pass while the tree is unchanged;
   - fixes defects on touched paths and small local adjacent ones, reporting anything needing a product decision; stays strictly on the ticket's scope and files a side ticket only for a confirmed data-loss, financial-corruption, or security defect (skip speculative edge cases);
   - on the spec shape, merges the integration branch tip into its branch before reporting done;
   - reports `learned` lessons with its result (as in `review-round`'s fixer contract).

   After each wave, re-check `git -C <main-checkout> status --porcelain`; move any stray edit not in baseline into its owning worktree and restore the main checkout.
6. *(Spec shape)* Merge each finished ticket with a merger subagent, then dispatch newly unblocked frontier tickets.
7. *(Only without an `End`)* Run `branch-review` on the branch. Ask the user on doubtful/partial/product findings; fix the rest in one implementer subagent, then re-run `branch-review` once on the fix commits alone and fix what it finds. With an `End`, skip this step (`review-round` round 1 is the first review).
8. **Harmonise & simplify** against tickets, spec, decisions, and (if step 7 ran) review findings. Fix small adjacent findings subagents only reported. When hand-written diff is under 500 lines, rely on the implementer's final self-simplification pass (skip a separate `simplify` worker); for larger diffs, run the `simplify` skill once on the branch diff via headless `peer.ts` on **Opus 5.6** (`low`, `--access full`) before `verify-0`.
9. **Final verification (`round 0`)** *(skip when `End` is set—`review-round` converges reviews on fast checks first, then runs one full verification on the converged tree)* on the settled tree (including doc/skill edits), using `gate=~/.agents/skills/review-round/gate.ts` from the branch worktree:
   - Check [Land](../review-round/handover.md#land) step 1's base listing and merge the base first if any touched file moved on base.
   - Run `bun $gate prepare 0 --base <base>` and `bun $gate brief 0`, then build the brief and launch/clean up any `verify-<app>` stack per `review-round`'s [Verify](../review-round/SKILL.md#1-verify) and [Verifier](../review-round/SKILL.md#verifier) rules (include a progress file for multi-minute runs; keep unreachable states out of `verify-0.json` and list them as `not verified` in the hand-off table so `review-round` can reuse `verify-0.json`).
   - Loop until `bun $gate verify 0` prints `green` (or `green (known failure on base: …)`) and `verify-0.json`'s `tree` equals `bun $gate tree`. Before any rerun, archive with `bun $gate attempt 0`, re-run `prepare 0` (if code changed) and `brief 0`.
10. Commit to the branch. Rewrite any draft PR body with the `pr` skill, copying the ticket's acceptance criteria, expected values, hostile states, scope/non-goals, and `Closes #…` lines verbatim (never summarize them away), because `review-round` hands the PR body to reviewers as `<intent>`. Keep the PR in draft—only `review-round` marks it ready. Post the [Journal](#journal) finish comment. Without a PR, resolve tickets per the tracker and report the branch.
11. Remove per-ticket subagent worktrees; keep the feature/integration worktree for `review-round`.
12. With an `End`, run `review-round` with `#<PR> [M] <End>` (forwarding `M` when given) in this turn once step 10 is committed and pushed (with fast static checks and focused tests passing from steps 5/8). Its reviewers see `decisions.md` as recorded open decisions. Place the acceptance table below in the final loop message, reading each row's revision/status from the `verify-N.json` matching the delivered `tree`.

## Hand-off acceptance table

End with a markdown table—one row per acceptance criterion: `criterion | revision | command | result counts | status` (verbatim verifier status: `pass`, `blocked`, `bypassed prerequisite`, or `not verified`).

- Report synthetic interactions as synthetic, never physical.
- Mark baseline attribution `unproven` until reproduced on the base revision.
- A required full run needs one passing full invocation, not pieced-together partial runs.
- Unfixed defects state why (redesign, product decision, contract change) and link a drafted issue.
- List unresolved assumptions (or `none` if all are asked or in `decisions.md`).

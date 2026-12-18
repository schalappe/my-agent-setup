# Hand over

Final phase of [review-round](SKILL.md) (`wt`, `dir`, `gate`, `End` as set there). Runs after `converged`, or at step 3 with step 5 answered when the user chose "merge with known limits" ([stopped loop](stopped.md#stopped-loop)).

1. `bun $gate ready`:
   - Exit 0 → if `gh pr view --json isDraft --jq .isDraft` is `true`, run `gh pr ready <number>` and print `PR #<number> marked ready`. Print all `minor left:` lines.
   - Exit 1 → print the gate's line, print `wt`, [release the stack](SKILL.md#release-the-stack), print [decisions](SKILL.md#decisions), and stop.
   - Exit 2 → print stderr, release the stack, print decisions, and stop.
2. **Promote durable lessons** *(if `$dir/lessons.md` is non-empty)*: keep only lessons that are true beyond this ticket, verified rather than guessed, and not already in the repo's docs. Write the kept ones with their target docs to `$dir/promoted.md` (using the repo's journal rules in `AGENTS.md`, else the nearest `AGENTS.md` or owning doc). If any survive, run Sonnet 5.5 (`medium`) via headless `peer.ts --model claude-sonnet-5-5 --effort medium --access full` in `wt` to merge them into those Markdown docs only, then commit `docs: record review lessons` and push—do not run another verify or review round for docs-only edits.
3. **PR description**: if any `round-*.json` has a non-null `commit`, run the `pr` skill on the current body to fix stale claims, apply with `gh pr edit <number> --body-file`, and report what changed.
4. [Release the stack](SKILL.md#release-the-stack), print [decisions](SKILL.md#decisions), and repeat the last `Round N:` line verbatim in a code span.
5. **Act on `$dir/end`**:
   - `ask` → one grouped multiple-choice question (only applicable options): Merge (on green CI, delete branch, fast-forward main checkout; recommended if no open decision); File drafted pre-existing issues (repo category label + `needs-triage`); Remove worktree `<wt>` (only if `$dir/worktree-created` is `existing`); None.
   - `stop` → [Land](#land) up to merge; keep the worktree.
   - `send` → if `$dir/decisions.md` exists, ask as for `ask`; otherwise choose Merge automatically, filing any untracked `known failure on base` in `$dir/pre-existing.md` (repo category label + `needs-triage`) while leaving other pre-existing findings drafted.
   - `full` → choose Merge automatically even when `$dir/decisions.md` exists (accepting the recorded recommended defaults), and file every untracked entry in `$dir/pre-existing.md` plus every unfixed new/follow-up defect (redesign/contract-change defects or `Known limits` open majors; leave remaining minors and `nit`s in the summary) with `agent-ready-issue`, repo category label + `needs-triage`, deduped against open issues.
6. If Merge chosen → [Land](#land).
7. If filing chosen → `gh issue create --assignee @me`.
8. Run [Worktree](#worktree) if Merge didn't already and `End != stop`.

## Land

Runs for Merge and for `stop` (which exits at step 4).

1. **Base check**: in `wt`, `git fetch origin <base>` and list overlapping changed files:
   ```bash
   mb=$(git merge-base HEAD origin/<base>)
   comm -12 <(git diff --name-only "$mb" origin/<base> | sort) <(git diff --name-only "$mb" HEAD | sort)
   ```
   If any file is listed or `gh pr view <number> --json mergeable` is `CONFLICTING`: run Sonnet 5.5 (`medium`) via headless `peer.ts --model claude-sonnet-5-5 --effort medium --access full` in `wt` to `git merge origin/<base>` (regenerating generated files instead of hand-merging; escalate to Opus `peer.ts` only on non-trivial semantic conflicts), commit, push, then run a scoped `fast` verification (`gate.ts verify-fast`) limited to affected files; `bun $gate verify` must print green, else stop and report. If base moved only in unrelated files with no conflict, skip re-verification and proceed.
2. **Checks**: wait for PR checks ([harness.md](harness.md#harness-operations)); on failure → [CI red](#ci-red).
3. **Base re-check**: repeat step 1's listing (base may have moved during CI); if any file overlaps, loop back to step 1.
4. If `stop` → print `PR #<number> ready to merge: checks green on <head>` and stop.
5. **Merge**: set `method=squash` for a standalone PR, `method=merge` (merge commit) for any PR in a stack (base is another PR's branch, or another PR targets this branch); a repo stack doc (e.g. `docs/agents/pr-stacks.md`) overrides both, and never rebase-merge. Capture `head=$(git -C "$wt" rev-parse HEAD)`, run [Worktree](#worktree), then merge from main checkout with `$method` per [harness.md](harness.md#harness-operations). Fast-forward main checkout (`git pull --ff-only`) if it is on the base branch.
6. Comment what changed and how it was verified (last verify line, checks, scenarios) on each closed issue (`gh pr view <number> --json closingIssuesReferences`). On each closed issue's parent (`gh issue view <n> --json parent`), post the finished comment: PR merged, resources released, lessons learned, and the docs in `$dir/promoted.md` (the repo's journal format in `AGENTS.md` wins when present).

## CI red

Read failing check logs (`gh pr checks <number>`, `gh run view <run-id> --log-failed`):
- **Infrastructure** (runner/network/registry/unrelated timeout) → `gh run rerun <run-id> --failed` once and wait again.
- **Repository** → dispatch Opus (medium) in `wt` with the failing log to fix only that failure, commit `fix(ci): <check>`, push, and run [Loop](SKILL.md#loop) for up to 2 rounds (adding the failed check locally if possible). `converged` → resume [Land](#land) step 1 without a second hand-over; anything else → stop and report (no class fix, no stopped-loop question).

If the rerun or fix fails again, or the fixer changes nothing, stop and report with the log.

## Worktree

1. Never remove the main checkout.
2. If `git -C "$wt" status --porcelain` is non-empty or `git -C "$wt" rev-list @{u}..HEAD` has commits/fails, keep it and print `Worktree <wt> kept: uncommitted or unpushed changes.`
3. If `$dir/worktree-created` is `created` or the user chose removal, run `git worktree remove "$wt"` from main checkout and print `Worktree <wt> removed`; else print `Worktree <wt> kept.` Keep the branch and `$dir` (`noise.ts` reads `$dir`).

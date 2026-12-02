# Minor and lesson pass

Runs once per loop when `gate.ts` first prints `converged` and `$dir/minor-pass` does not exist (if it exists, go to [hand over](handover.md)). `gate`, `dir`, `wt`, `N`, `p` are set per [SKILL.md](SKILL.md#resolve-context-every-round).

1. Run `bun $gate ready`. Exit 0 → no minors owed. Exit 1 naming `round-K.json` → read its `minor` list. No minors owed and `$dir/lessons.md` missing or empty → [hand over](handover.md). Check [Land](handover.md#land) step 1's base listing: if any file overlaps, merge base, push, and return to [Loop](SKILL.md#loop).
2. `touch "$dir/minor-pass"`. Read `$dir/lessons.md` and keep the **durable** lessons: true beyond this ticket, verified rather than guessed, and not already in the repo's docs. Write the kept ones, each with its target doc, to `$dir/promoted.md` (the repo's journal rules in `AGENTS.md` name the target per topic; otherwise the nearest `AGENTS.md` or doc owning the topic).
3. Dispatch Opus (medium) in `wt` with the PR body, the minor findings with their patch paths, and `$dir/promoted.md`:
   - **Minors**: fix each local, low-risk minor or reject per [Fix](SKILL.md#3-fix) (no commit). Skip (reject for the human) any minor touching build, dependency, migration, or cross-module shared files, or adding non-trivial logic (regexes, retries). On a PR whose verification runs a heavy backend suite (`gates.sh`, Cargo/integration tests, Cucumber) or rebuilds a container image or full stack, leave every minor to the human (absorb cheap minors during regular fix rounds instead).
   - **Lessons**: write each kept lesson into its target doc in the doc's own style, merging with what is there rather than appending duplicates. A docs-only change carries every check, so the follow-up round stays cheap even on heavy PRs.
4. Nothing changed → report rejections and [hand over](handover.md). Otherwise `git add -A && git commit -m "chore(review): minor fixes and lessons" && git push`, then run one follow-up round skipping base-listing and fixers (even on red/blocked) and stopping after `bun $gate reviewed $N`.
5. Green with 0 critical/major → record it, `bun $gate` prints `converged`: [hand over](handover.md) (new minors go to the human).
6. Otherwise revert all-or-nothing (in order):
   1. Append each critical/major finding to `$dir/decisions.md` as `decision:` (fix in follow-up or accept).
   2. `git revert --no-edit <minor-fixes-commit> && git push`, and empty `$dir/promoted.md` (the lessons stay in the PR comments).
   3. Record the round with those findings in `$p/fix.json` under `rejected` (`reason: "decision: minor pass reverted"`).
   4. `bun $gate` prints `converged` (tree restored) → [hand over](handover.md); else print `git status --porcelain` and take [stopped loop](stopped.md#stopped-loop).

Report each minor's outcome (fixed, rejected + reason, or reopened after revert) and each promoted lesson with its doc.

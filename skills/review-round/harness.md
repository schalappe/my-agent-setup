# Model roles and harness operations

Shared routing for `review-round`, `branch-review`, `implement`, and `scout` across Claude Code, Codex, and T3 Code (Claude, Codex).

## Model roles

Roles are fixed regardless of harness or who wrote the code (human included). Set every non-orchestrator model explicitly at the call—never rely on the session default or skill frontmatter (frontmatter `model`/`effort` applies only in Claude Code).

**Effort cap: `medium`.** No model runs above `medium` (Opus `effort`, Astra `reasoningEffort`), whatever the task. `peer.ts` rejects anything higher.

| Role | Model | Route |
|---|---|---|
| Implementers, fixers, mergers | Claude Opus 5.5 (`effort: "medium"`) | Opus subagent (table below); orchestration never edits code directly |
| Read-only research / exploration | Claude Sonnet 5.5 (or GPT-6.3 Astra) | Cheaper read-only subagent; never Opus |
| Reviews, critiques, cold reads & verification (`branch-review` all axes, every `review-round` slice in every round, `eval.ts` runs, plan critiques, every `scout` cold read and cross-ticket pass, live verification) | GPT-6.3 Astra (`reasoningEffort: "medium"`) | Under T3 Code: `delegate_task` (GPT-6.3 Astra route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`). Outside T3: `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.3-astra --effort medium` |
| Same-defect judgment | GPT-6.3 Astra (`reasoningEffort: "low"`) | Headless `peer.ts` invoked by `gate.ts` (`SAME_DEFECT_PEER`, cached in `same-defect.json`) |
| Verdicts (`green`, `converged`, `stalled`, `ready`) | Deterministic | `gate.ts` over recorded files |

- Call `orchestrator_capabilities` once per T3 thread before the first `delegate_task`. `trace.ts` parses both `t3_thread_read(view: "activity")` dumps and `peer.ts` JSONL traces.
- **Plan critique**: write the plan/spec/tickets to a file and dispatch a read-only GPT-6.3 Astra (`reasoningEffort: "medium"`) peer asking for gaps, risks, and wrong assumptions, judged against the repo's `REVIEW.md` "What failure looks like" when present. List the design's load-bearing claims as numbered statements and have the peer confirm or refute each against code on the current base, with file:line citations. Ask also for **fit**: name every rule the design keeps true through an enumerated list (guards, refused commands, exclusions, per-path hooks) and say whether one invariant enforced at one seam replaces it. Resolve every objection before implementing; an objection whose resolution adds a case to such a list is a misfit, so [reframe](stopped.md#reframe) instead of amending the plan.
- **Why the split**: two distinct model families remove shared blind spots—Opus writes, while Astra critiques plans, cold-reads tickets, reviews every diff, verifies live, and runs headless `peer.ts` checks. Before moving a Codex review between effort levels, compare both on `eval.ts --model <model> --effort <level>`; the current cases are single-file defects, so add harder cases when a miss shows up in real use.

## Codex sandbox

A Codex thread running these skills needs full access: workspace sandboxes ("auto", "auto-accept-edits") cut network and block nested sandboxes, stopping `codex exec`. `peer.ts --check` catches this at preflight.

## Codex `cyber_policy` refusal

Long `gpt-6.3-astra` runs can terminate mid-turn with `codex_error_info: "cyber_policy"`, leaving `verify-N.json` unwritten. The classifier scores accumulated context, typically after offensive-looking probes (oversized/DoS payloads, anonymous floods, auth/CORS/upload bypass scripts).

1. **Inspect first**: check `$p/exec/*.json` and `ps`. Detached `gate.ts exec` processes survive the abort—wait for them instead of killing or duplicating them.
2. **Slim the retry**: move abuse/exploit probes into committed tests run through `gate.ts exec`, and list already-passing `$p/exec/*.json` records in the retry brief.
3. **Frame the prompt**: dispatch a fresh `gpt-6.3-astra` verifier framed as authorized verification of our own app on a local disposable test stack. If it hits `cyber_policy` again (or a Codex usage/quota limit), stop and report to the user (roles stay fixed to Opus and Astra).

## Harness operations

| Operation | Claude Code | Codex under T3 Code | Codex outside T3 Code |
|---|---|---|---|
| Opus subagent (`medium`) | `Agent` tool (`model: "opus"`, `effort: "medium"`) | `delegate_task` (`claude`, `claude-opus-5-5`, `effort: "medium"` in `target.options`); follow `next` | Unsupported: stop at preflight |
| Astra peer (GPT-6.3 Astra: review, critique, cold read, verifier) | Under T3: `delegate_task` (GPT-6.3 Astra route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`). Outside T3: `peer.ts --model gpt-6.3-astra --effort medium` | `delegate_task` (GPT-6.3 Astra route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`); follow `next` | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.3-astra --effort medium` |
| Resume a subagent | `SendMessage` | Follow delegate's `next` | — |
| Run another skill | `Skill` tool | Read that skill's `SKILL.md` and follow it | Same |
| Ask the user | `AskUserQuestion` | Ask in reply and end turn | Same |
| Long shell wait | `run_in_background`, end turn (under T3, follow with `t3_background_wait` once task id returns, then end turn) | `exec_command`, then `write_stdin` (empty, ≤ 5 min polls) until exit | Same |
| Wait for PR checks | `gh pr checks <N> --watch` (under T3: use next column) | `link_pull_request`, `watch_pull_request`, end turn; on wake check `gh pr checks <N>`, end turn while running, `unwatch_pull_request` when done (deferred T3 tools: invoke via `tool_search` + `tool_call` when not declared directly) | `gh pr checks <N> --watch` |
| Merge PR (`$method` from [Land](handover.md#land)) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) (under T3: use next column) | `pull_request_merge` with `method: "$method"` and `expectedHeadSha: "$head"` (delete remote branch if still present) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) |

Use one background wait and its own completion signal—never a `sleep`/`until` polling loop or a second watcher task.

# Model roles and harness operations

Shared routing for `review-round`, `branch-review`, `implement`, and `scout`. The conductor is Pi, under T3 Code or on its own, and every model runs through Pi's API providers.

## Model roles

Roles are fixed regardless of harness or who wrote the code (human included). Set every non-orchestrator model explicitly at the call—never rely on the session default.

**Effort cap: `medium`.** No model runs above `medium` (Pi `thinking`), whatever the task. Each role keeps the default effort listed below; `peer.ts` rejects anything above `medium`.

**Routes** (T3 `delegate_task` `target`, or `peer.ts --model` outside T3):

- **Opus route**: `providerInstanceId: "pi"`, `model: "anthropic/claude-opus-5-5"`, `options: { thinking: "medium" }`. Headless: `peer.ts --model anthropic/claude-opus-5-5 --effort medium --access full`.
- **Sonnet route**: `providerInstanceId: "pi"`, `model: "anthropic/claude-sonnet-5-5"`, `options: { thinking: "<effort>" }`.
- **Astra route**: `providerInstanceId: "pi"`, `model: "openai-codex/gpt-6.3-astra"`, `options: { thinking: "<effort>" }`. Headless: `peer.ts --model openai-codex/gpt-6.3-astra --effort <effort>`.
- **Sol route**: `providerInstanceId: "pi"`, `model: "openai-codex/gpt-6.2-sol"`, `options: { thinking: "<effort>" }`. Headless: `peer.ts --model openai-codex/gpt-6.2-sol --effort <effort>`.

| Role | Model | Route |
|---|---|---|
| Implementers, fixers, mergers | Claude Opus 5.5 (`medium`) | Opus subagent (table below); orchestration never edits code directly |
| Read-only research / exploration | Claude Sonnet 5.5 (or GPT-6.2 Sol) | Cheaper read-only subagent on the Sonnet or Sol route; never Opus |
| Reviews, critiques & cold reads (`branch-review` all axes, every `review-round` slice in every round, `eval.ts` runs, plan critiques, every `scout` cold read and cross-ticket pass) | GPT-6.3 Astra (`medium`) | Under T3 Code: `delegate_task` on the Astra route (`thinking: "medium"`, `mode: "async"`, follow `next`). Outside T3: `bun ~/.agents/skills/review-round/peer.ts --model openai-codex/gpt-6.3-astra --effort medium` |
| GPT orchestration | GPT-6.2 Sol (`medium`) | Select Sol when starting a GPT conductor session. |
| Verification | GPT-6.2 Sol | `low` for command-only checks; `medium` for functional, browser, API or mixed scenarios. See [Verifier](SKILL.md#verifier). |
| Same-defect judgment | GPT-6.2 Sol (`medium`) | Headless `peer.ts` invoked by `gate.ts` (`SAME_DEFECT_PEER`, cached in `same-defect.json`) |
| Verdicts (`green`, `converged`, `stalled`, `ready`) | Deterministic | `gate.ts` over recorded files |

- Call `orchestrator_capabilities` once per T3 thread before the first `delegate_task`, and stop if the `pi` provider lacks the route's model. `trace.ts` parses both `t3_thread_read(view: "activity")` dumps and `peer.ts` JSONL traces.
- **Plan critique**: write the plan/spec/tickets to a file and dispatch a read-only GPT-6.3 Astra (`medium`) peer asking for gaps, risks, and wrong assumptions, judged against the repo's `REVIEW.md` "What failure looks like" when present. List the design's load-bearing claims as numbered statements and have the peer confirm or refute each against code on the current base, with file:line citations. Ask also for **fit**: name every rule the design keeps true through an enumerated list (guards, refused commands, exclusions, per-path hooks) and say whether one invariant enforced at one seam replaces it. Resolve every objection before implementing; an objection whose resolution adds a case to such a list is a misfit, so [reframe](stopped.md#reframe) instead of amending the plan.
- **Why the split**: two distinct model families remove shared blind spots—Opus writes, while Astra critiques plans, cold-reads tickets, and reviews every diff. Sol executes verification and compares findings across rounds. Before moving a review between effort levels, compare both on `eval.ts --model <model> --effort <level>`; the current cases are single-file defects, so add harder cases when a miss shows up in real use.

## Pi access

Pi has no sandbox. `peer.ts --access` only picks the tools Pi declares (`read`: no shell; `shell`: adds bash; `full`: adds edit and write), so a bash command still reaches whatever the user account can. `peer.ts --check` runs a real one-line call to the selected model (default Astra) at preflight and fails on a lost login or a missing model.

## OpenAI `cyber_policy` refusal

Long verification runs can terminate mid-turn with an OpenAI `cyber_policy` error, leaving `verify-N.json` unwritten. The classifier scores accumulated context, typically after offensive-looking probes (oversized/DoS payloads, anonymous floods, auth/CORS/upload bypass scripts).

1. **Inspect first**: check `$p/exec/*.json` and `ps`. Detached `gate.ts exec` processes survive the abort—wait for them instead of killing or duplicating them.
2. **Slim the retry**: move abuse/exploit probes into committed tests run through `gate.ts exec`, and list already-passing `$p/exec/*.json` records in the retry brief.
3. **Frame the prompt**: dispatch a fresh GPT-6.2 Sol verifier framed as authorized verification of our own app on a local disposable test stack. If it hits `cyber_policy` again (or an OpenAI usage/quota limit), stop and report to the user (roles stay fixed to Opus, Astra and Sol).

## Harness operations

| Operation | Under T3 Code | Outside T3 Code |
|---|---|---|
| Opus subagent (`medium`) | `delegate_task` on the Opus route; follow `next` | `bun ~/.agents/skills/review-round/peer.ts --model anthropic/claude-opus-5-5 --effort medium --access full --trace <file> < <brief>` from the worktree |
| Astra peer (GPT-6.3 Astra: review, critique, cold read) | `delegate_task` on the Astra route (`thinking: "medium"`, `mode: "async"`); follow `next` | `bun ~/.agents/skills/review-round/peer.ts --model openai-codex/gpt-6.3-astra --effort medium --access read\|shell --trace <file> < <prompt>` (the access the step names) |
| Sol verifier | `delegate_task` on the Sol route with the [assigned effort](SKILL.md#verifier); follow `next` | `bun ~/.agents/skills/review-round/peer.ts --model openai-codex/gpt-6.2-sol --effort "$verify_effort" --access full --trace <file> < <prompt>` |
| Resume a subagent | Follow delegate's `next` | Start a fresh run with the earlier brief and its result |
| Run another skill | Read that skill's `SKILL.md` and follow it | Same |
| Ask the user | Ask in reply and end turn | Same |
| Long shell wait | Start it detached (`nohup … > log 2>&1 &`) with its own exit marker, then one blocking wait on that marker within the bash timeout | Same |
| Wait for PR checks | `link_pull_request`, `watch_pull_request`, end turn; on wake check `gh pr checks <N>`, end turn while running, `unwatch_pull_request` when done (deferred T3 tools: load them with `tool_search` when not declared directly) | `gh pr checks <N> --watch` |
| Merge PR (`$method` from [Land](handover.md#land)) | `pull_request_merge` with `method: "$method"` and `expectedHeadSha: "$head"` (delete remote branch if still present) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) |

Use one background wait and its own completion signal—never a `sleep`/`until` polling loop or a second watcher task.

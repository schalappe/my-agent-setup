# Model roles and harness operations

Shared routing for `review-round`, `branch-review`, `implement`, and `scout` across Claude Code, Codex, and T3 Code (Claude, Codex, Gemini).

## Model roles

Roles are fixed regardless of harness or who wrote the code (human included). Set every non-orchestrator model explicitly at the call—never rely on the session default or skill frontmatter (frontmatter `model`/`effort` applies only in Claude Code).

**Effort cap: `medium`.** No model runs above `medium` (Opus `effort`, Neon `thought_level`, Sol `reasoningEffort`), whatever the task. `peer.ts` rejects anything higher.

| Role | Model | Route |
|---|---|---|
| Implementers, fixers, mergers | Claude Opus 5.5 (`effort: "medium"`) | Opus subagent (table below); orchestration never edits code directly |
| Read-only research / exploration | Claude Sonnet 5.5 (or GPT-6.2 Sol) | Cheaper read-only subagent; never Opus |
| High-stakes critique & review (plan critiques, `scout` cross-ticket passes and cold reads of `L` tickets touching a sensitive surface, `review-round` R1 slices touching a sensitive surface and R2+ slices re-checking a `critical` finding a Neon reviewer raised) | Gemini 4 Neon (`thought_level: "medium"`). Token budget is scarce: use it nowhere else, and see [Neon fallback](#gemini-4-neon-fallback) | Under T3 Code: `delegate_task` (`providerInstanceId: "antigravity"`, `model: "gemini-4-neon"`, `options: { thought_level: "medium" }`, `mode: "async"`, follow `next`). |
| Ordinary review (`branch-review` all axes, `review-round` R1 slices with no sensitive surface, other security slices and every other R2+ re-review, including re-checks of a `critical` finding a Sol reviewer raised, `eval.ts` runs) | GPT-6.1 Sol (`reasoningEffort: "medium"`) | Under T3 Code: `delegate_task` (GPT-6.1 Sol route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`). Outside T3: `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.1-sol --effort medium` |
| Light cold reads & verification (`scout` cold reads of non-sensitive `XS`/`S`/`M` tickets and 2nd passes, live verification) | GPT-6.2 Sol (`reasoningEffort: "medium"`) | Under T3 Code: `delegate_task` (GPT-6.2 Sol route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`). Outside T3: `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium` |
| Same-defect judgment | GPT-6.2 Sol (`reasoningEffort: "low"`) | Headless `peer.ts` invoked by `gate.ts` (`SAME_DEFECT_PEER`, cached in `same-defect.json`) |
| Verdicts (`green`, `converged`, `stalled`, `ready`) | Deterministic | `gate.ts` over recorded files |

- Call `orchestrator_capabilities` once per T3 thread before the first `delegate_task`. `trace.ts` parses both `t3_thread_read(view: "activity")` dumps and `peer.ts` JSONL traces.
- **Plan critique**: write the plan/spec/tickets to a file and dispatch a read-only Gemini 4 Neon (`thought_level: "medium"`) peer asking for gaps, risks, and wrong assumptions. Resolve every objection before implementing.
- **Why the split**: three distinct model families remove shared blind spots—Opus writes, Gemini 4 Neon brings large-context global reasoning to design, cross-ticket contracts, and the few surfaces where a missed defect costs money, access, or data (its token budget is small, so it reviews nothing else), while Sol handles live verification, standard/mechanical reviews, and headless `peer.ts` checks. Before moving a Codex review between effort levels, compare both on `eval.ts --model <model> --effort <level>`; the current cases are single-file defects, so add harder cases when a miss shows up in real use.

### Sensitive surface

The one list every skill uses to route reviews and cold reads to Gemini 4 Neon: authentication, permissions and access control, money (prices, payments, invoices, balances), data migrations and schema changes, and secrets and cryptography. A slice or ticket touches a sensitive surface when any of its files or acceptance criteria does.

API and untrusted-input handling and dependency changes still get a security review, on GPT-6.1 Sol `medium`. When unsure whether a slice touches the list above, route it to Sol `medium`: Neon's budget goes only to clear cases.

### Gemini 4 Neon fallback

Neon is never a hard dependency. When its route is unavailable (missing from `orchestrator_capabilities`, outside T3 Code, a quota or rate-limit error, or a failed run after one rerun), run that pass on Sol `medium` (GPT-6.1 Sol for a review slice, GPT-6.2 Sol for a critique or cold read) and say so where the result is reported (`Neon fallback: Sol medium (<reason>)` in the review summary or tracker comment). The reverse also holds: when a Sol review slice on a security surface ends in `cyber_policy`, rerun that slice once on Neon `medium` if its route is available.

## Antigravity review traces

An Antigravity child's activity records a `Read` call without the text it returned, and its terminal output arrives truncated (`[Earlier output truncated]`), so neither proves a whole print of a slice bundle and `gate.ts reviewed` rejects the review (`1/N files opened`). A whole-file `Read` of each per-file patch path does count (`trace.ts` `readAntigravityTool`), so Neon reviewers read the patches one by one ([Review](SKILL.md#2-review)); the generated prompts say so.

## Codex and Antigravity sandbox

A Codex or Antigravity thread running these skills needs full access: workspace sandboxes ("auto", "auto-accept-edits") cut network and block nested sandboxes, stopping `codex exec`. `peer.ts --check` catches this at preflight.

## Codex `cyber_policy` refusal

Long `gpt-6.2-sol` runs can terminate mid-turn with `codex_error_info: "cyber_policy"`, leaving `verify-N.json` unwritten. The classifier scores accumulated context, typically after offensive-looking probes (oversized/DoS payloads, anonymous floods, auth/CORS/upload bypass scripts).

1. **Inspect first**: check `$p/exec/*.json` and `ps`. Detached `gate.ts exec` processes survive the abort—wait for them instead of killing or duplicating them.
2. **Slim the retry**: move abuse/exploit probes into committed tests run through `gate.ts exec`, and list already-passing `$p/exec/*.json` records in the retry brief.
3. **Frame the prompt**: dispatch a fresh `gpt-6.2-sol` verifier framed as authorized verification of our own app on a local disposable test stack. If it hits `cyber_policy` again (or a Codex usage/quota limit), stop and report to the user (roles stay fixed to Opus, Neon, and Sol; for a security review slice, see [Neon fallback](#gemini-4-neon-fallback)).

## Harness operations

| Operation | Claude Code | Codex / Gemini under T3 Code | Codex outside T3 Code |
|---|---|---|---|
| Opus subagent (`medium`) | `Agent` tool (`model: "opus"`, `effort: "medium"`) | `delegate_task` (`claude`, `claude-opus-5-5`, `effort: "medium"` in `target.options`); follow `next` | Unsupported: stop at preflight |
| Gemini 4 Neon peer (high-stakes review/critique) | Under T3: `delegate_task` (`antigravity`, `gemini-4-neon`, `options: { thought_level: "medium" }`, `mode: "async"`). Outside T3: [Neon fallback](#gemini-4-neon-fallback) | `delegate_task` (`antigravity`, `gemini-4-neon`, `options: { thought_level: "medium" }`, `mode: "async"`); follow `next` | [Neon fallback](#gemini-4-neon-fallback) (Sol `medium`) |
| Sol peer (GPT-6.1 Sol for standard review, GPT-6.2 Sol for verifier and cold read) | Under T3: `delegate_task` (that model's route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`). Outside T3: `peer.ts --model <model> --effort medium` | `delegate_task` (that model's route from `orchestrator_capabilities`, `reasoningEffort: "medium"`, `mode: "async"`); follow `next` | `bun ~/.agents/skills/review-round/peer.ts --model <model> --effort medium` |
| Resume a subagent | `SendMessage` | Follow delegate's `next` | — |
| Run another skill | `Skill` tool | Read that skill's `SKILL.md` and follow it | Same |
| Ask the user | `AskUserQuestion` | Ask in reply and end turn | Same |
| Long shell wait | `run_in_background`, end turn (under T3, follow with `t3_background_wait` once task id returns, then end turn) | `exec_command`, then `write_stdin` (empty, ≤ 5 min polls) until exit | Same |
| Wait for PR checks | `gh pr checks <N> --watch` (under T3: use next column) | `link_pull_request`, `watch_pull_request`, end turn; on wake check `gh pr checks <N>`, end turn while running, `unwatch_pull_request` when done (deferred T3 tools: invoke via `tool_search` + `tool_call` when not declared directly) | `gh pr checks <N> --watch` |
| Merge PR (`$method` from [Land](handover.md#land)) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) (under T3: use next column) | `pull_request_merge` with `method: "$method"` and `expectedHeadSha: "$head"` (delete remote branch if still present) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) |

Use one background wait and its own completion signal—never a `sleep`/`until` polling loop or a second watcher task.

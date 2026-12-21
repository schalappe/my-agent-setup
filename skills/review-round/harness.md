# Model roles and harness operations

Shared routing for `review-round`, `branch-review`, `implement`, and `scout` across Claude Code, Codex, and T3 Code (Claude, Codex). Every model runs through its native harness (`claudeAgent` / `claude`, `codex` / `codex exec`), never through Pi.

## Model roles

Roles are fixed regardless of harness or who wrote the code (human included). Set every non-orchestrator model explicitly at the call—never rely on the session default or skill frontmatter (frontmatter `model`/`effort` applies only in Claude Code).

**Effort cap: `medium`.** No model runs above `medium` (Claude `effort`, Codex `reasoningEffort`), whatever the task. Each role keeps the default effort listed below; `peer.ts` rejects anything above `medium`.

**Default dispatch everywhere (including under T3 Code): headless `peer.ts`.** Running workers through `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts` boots with 0 MCP tools (`--strict-mcp-config`), sets the worker's working directory directly to the worktree `$wt`, injects native-tool hygiene (`Read`/`Grep`/`Glob`/`Edit`/`Write`, bounded stdout, keep Gradle daemon) via `--append-system-prompt`, and writes traces directly to disk (0 conductor context bloat). This user rule overrides T3 Code's default `delegate_task` guidance for every worker that needs no T3 Code MCP tools (implementers, explorers, mechanical workers, reviewers, critics, cold readers). Reserve `delegate_task` strictly for workers that need T3 Code MCP tools (such as `preview_*` during live browser verification) or as a fallback when `peer.ts` cannot run.

**Routes** (`peer.ts` default; `delegate_task` fallback/MCP-only):

- **Opus route**: `bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort medium --access full --trace <file> < <brief>`. Fallback/MCP-only under T3: `delegate_task` (`providerInstanceId: "claudeAgent"`, `model: "claude-opus-5-6"`, `options: { effort: "medium" }`). Outside T3 in Claude Code: `Agent` tool (`model: "opus"`, `effort: "medium"`) or `peer.ts`.
- **Sonnet route**: `bun ~/.agents/skills/review-round/peer.ts --model claude-sonnet-5-6 --effort <effort> --access read|full --trace <file> < <brief>`. Fallback/MCP-only under T3: `delegate_task` (`providerInstanceId: "claudeAgent"`, `model: "claude-sonnet-5-6"`, `options: { effort: "<effort>" }`). Outside T3 in Claude Code: `Agent` tool (`model: "sonnet"`, `effort: "<effort>"`) or `peer.ts`.
- **Sol route**: `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort <effort> --access read|shell|full --trace <file> < <prompt>`. Fallback/MCP-only under T3: `delegate_task` (`providerInstanceId: "codex"`, `model: "gpt-6.2-sol"`, `options: { reasoningEffort: "<effort>" }`).

| Role | Model | Route |
|---|---|---|
| Conductors (`/implement`, `/review-round`, `/scout`) | Claude Sonnet 5.6 (`effort: "medium"`) or GPT-6.2 Sol (`reasoningEffort: "low"`) | Orchestration never edits code directly; never run conductors on Opus 5.6. Cap at 1–2 tickets per thread (or `/compact` between tickets). |
| Implementers & non-trivial fixers | Claude Opus 5.6 (`effort: "medium"`) | Headless `peer.ts --model claude-opus-5-6 --effort medium --max-turns 75` (`45` for fixers; default `75` if omitted) `--access full` (0 MCP tools, `--disable-slash-commands`, `--tools Read,Grep,Glob,Edit,Write,Bash`, `--autocompact 120k`); never `delegate_task` unless `peer.ts` cannot run |
| Small review fixes (≤ 2 files, < 50 changed lines: tests, docs, UI polish, lint/format) | Claude Sonnet 5.6 (`effort: "medium"`) | Headless `peer.ts --model claude-sonnet-5-6 --effort medium --max-turns 25 --access full` (reserve Opus for domain, engine, or security fixes) |
| Read-only exploration & mechanical edits (`simplify`, `harmonise`, `promote lessons`, `merge base`, PR body updates) | Claude Sonnet 5.6 (`effort: "medium"`) | Headless `peer.ts --model claude-sonnet-5-6 --effort medium --max-turns 25` (`15` for mechanical) `--access read\|full` (never Opus, never `delegate_task` unless `peer.ts` cannot run) |
| Reviews, critiques & cold reads (`branch-review` all axes, `review-round` round 1, `eval.ts` runs, plan critiques, every `scout` cold read and cross-ticket pass) | GPT-6.2 Sol (`reasoningEffort: "medium"`; `low` on `review-round` incremental re-reviews `R ≥ 2`) | Headless `peer.ts --model gpt-6.2-sol --effort medium\|low --access read\|shell` (writes directly to disk, 0 tokens in conductor context); fallback only if `peer.ts` fails: `delegate_task` on the Sol route |
| Fast verification (`mode: "fast"`) | Deterministic | `bun ~/.agents/skills/review-round/gate.ts verify-fast <N> -- '<cmd1>' ...` in the conductor shell (0 LLM calls) |
| Full verification (`mode: "full"`) | Conductor shell + GPT-6.2 Sol (`reasoningEffort: "medium"`) | Conductor runs heavy checks (`gates.sh`, `postgresTest`, `e2e-run.sh`) via detached `gate.ts exec` + one blocking wait (0 LLM polling turns); Sol verifier runs only the 2–5 live scenarios and writes `verify-N.json` (use `delegate_task` only when scenarios need T3 `preview_*` tools, otherwise headless `peer.ts`). See [Verifier](SKILL.md#verifier). |
| Same-defect judgment | GPT-6.2 Sol (`reasoningEffort: "medium"`) | Headless `peer.ts` invoked by `gate.ts` (`SAME_DEFECT_PEER`, cached in `same-defect.json`) |
| Verdicts (`green`, `converged`, `stalled`, `ready`) | Deterministic | `gate.ts` over recorded files |

- Call `orchestrator_capabilities` under T3 Code **only** if you are about to call `delegate_task`, and stop if `claudeAgent` or `codex` lacks the route's model. `trace.ts` parses both `peer.ts` JSONL traces (`codex exec` / `claude -p`) and `t3_thread_read(view: "activity")` dumps (`codex` / `claudeAgent`).
- **Plan critique**: write the plan/spec/tickets to a file and dispatch a read-only GPT-6.2 Sol (`reasoningEffort: "medium"`) peer asking for gaps, risks, and wrong assumptions, judged against the repo's `REVIEW.md` "What failure looks like" when present. List the design's load-bearing claims as numbered statements and have the peer confirm or refute each against code on the current base, with file:line citations. Ask also for **fit**: name every rule the design keeps true through an enumerated list (guards, refused commands, exclusions, per-path hooks) and say whether one invariant enforced at one seam replaces it. Resolve every objection before implementing; an objection whose resolution adds a case to such a list is a misfit, so [reframe](stopped.md#reframe) instead of amending the plan.
- **Why the split**: two distinct model families remove shared blind spots—Opus writes, while Sol critiques plans, cold-reads tickets, reviews every diff, executes verification, and compares findings across rounds. Before moving a Codex review between effort levels, compare both on `eval.ts --model <model> --effort <level>`; the current cases are single-file defects, so add harder cases when a miss shows up in real use.

## Codex sandbox

A Codex thread running these skills needs full access: workspace sandboxes ("auto", "auto-accept-edits") cut network and block nested sandboxes, stopping `codex exec`. `peer.ts --check` catches this at preflight.

## OpenAI `cyber_policy` refusal

Long verification runs can terminate mid-turn with an OpenAI `cyber_policy` error (`codex_error_info: "cyber_policy"`), leaving `verify-N.json` unwritten. The classifier scores accumulated context, typically after offensive-looking probes (oversized/DoS payloads, anonymous floods, auth/CORS/upload bypass scripts).

1. **Inspect first**: check `$p/exec/*.json` and `ps`. Detached `gate.ts exec` processes survive the abort—wait for them instead of killing or duplicating them.
2. **Slim the retry**: move abuse/exploit probes into committed tests run through `gate.ts exec`, and list already-passing `$p/exec/*.json` records in the retry brief.
3. **Frame the prompt**: dispatch a fresh GPT-6.2 Sol verifier framed as authorized verification of our own app on a local disposable test stack. If it hits `cyber_policy` again (or an OpenAI usage/quota limit), stop and report to the user (roles stay fixed to Opus and Sol).

## Harness operations

| Operation | Under T3 Code (Claude or Codex) | Claude Code outside T3 | Codex outside T3 |
|---|---|---|---|
| Opus worker (`medium`) | Run headless `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort medium --access full --trace <file> < <brief> > <out>.json` via `Bash(run_in_background: true)` (0 MCP cold start; wait with `t3_background_wait` or end turn—never `nohup … &` + `sleep` loops). Never `delegate_task` unless `peer.ts` cannot run | `Agent` tool (`model: "opus"`, `effort: "medium"`) or `peer.ts` | `bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort medium --access full --trace <file> < <brief>` from the worktree |
| Sonnet worker (`medium`, read-only or mechanical) | Run headless `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts --model claude-sonnet-5-6 --effort medium --access read\|full --trace <file> < <brief> > <out>.json` (0 MCP cold start). Never `delegate_task` unless `peer.ts` cannot run | `Agent` tool (`model: "sonnet"`, `effort: "medium"`) or `peer.ts` | `bun ~/.agents/skills/review-round/peer.ts --model claude-sonnet-5-6 --effort medium --access read\|full --trace <file> < <brief>` |
| Sol peer (GPT-6.2 Sol: review, critique, cold read) | Run headless `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read\|shell --trace <file> < <prompt>` (0 conductor tokens); fallback only if `peer.ts` fails: `delegate_task` on the Sol route | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read\|shell --trace <file> < <prompt>` | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read\|shell --trace <file> < <prompt>` |
| Sol live verifier (`full` mode scenarios only) | When scenarios need T3 `preview_*` tools: `delegate_task` on the Sol route (`codex`, `gpt-6.2-sol`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`). Otherwise run headless `peer.ts --model gpt-6.2-sol --effort medium --access full --trace <file> < <prompt>` | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access full --trace <file> < <prompt>` | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access full --trace <file> < <prompt>` |
| Resume a worker | For `peer.ts`: start a fresh `peer.ts` run with the earlier brief and its result. For `delegate_task`: follow delegate's `next` | `SendMessage` | Start a fresh run with the earlier brief and its result |
| Run another skill | Read that skill's `SKILL.md` and follow it (or `Skill` tool in Claude Code) | `Skill` tool | Read that skill's `SKILL.md` and follow it |
| Ask the user | Host ask tool (`AskUserQuestion` in Claude Code) or ask in reply and end turn | `AskUserQuestion` | Ask in reply and end turn |
| Long shell wait (including `peer.ts` / `gate.ts exec`) | Run the command directly with `Bash(run_in_background: true)` (no `nohup … &`, no `.done` file), then wait once with `t3_background_wait` or end turn until the completion notification arrives. Never use `timeout 590` / `while … sleep` polling loops or pass a `delegate_task` ID to `t3_background_wait` | `run_in_background`, end turn | `exec_command`, then `write_stdin` (empty, ≤ 5 min polls) until exit |
| Wait for PR checks | `link_pull_request`, `watch_pull_request`, end turn; on wake check `gh pr checks <N>`, end turn while running, `unwatch_pull_request` when done (deferred T3 tools: load via `tool_search` when not declared directly) | `gh pr checks <N> --watch` | `gh pr checks <N> --watch` |
| Merge PR (`$method` from [Land](handover.md#land)) | `pull_request_merge` with `method: "$method"` and `expectedHeadSha: "$head"` (delete remote branch if still present) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) |

Use one background wait and its own completion signal—never a `sleep`/`until` polling loop or a second watcher task.

# Model roles and harness operations

Shared routing for `review-round`, `branch-review`, and `implement` across Claude Code and Codex. Every model runs through its native harness (`claude`, `codex exec`), never through Pi.

## Model roles

Roles are fixed regardless of harness or who wrote the code (human included). Set every non-orchestrator model explicitly at the call—never rely on the session default or skill frontmatter (frontmatter `model`/`effort` applies only in Claude Code).

**Effort: Claude `low`, Sol at most `medium`.** Every Claude role runs Opus 5.6 at `effort: "low"`, whatever the task; Sol roles use the `reasoningEffort` listed below. `peer.ts` defaults `claude-*` models to `low` and rejects anything above `medium` for any model.

**Default dispatch everywhere: headless `peer.ts`.** Running workers through `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts` boots with 0 MCP tools (`--strict-mcp-config`), sets the worker's working directory directly to the worktree `$wt`, injects native-tool hygiene (`Read`/`Grep`/`Glob`/`Edit`/`Write`, bounded stdout, keep Gradle daemon) via `--append-system-prompt`, and writes traces directly to disk (0 conductor context bloat). Use it for every worker: implementers, explorers, mechanical workers, reviewers, critics, and verifiers.

**Peer environment.** A peer inherits only the variables listed in `peer.ts` (`peerEnv`), so a token in the conductor's environment never reaches an agent that reads issue or PR text. When a brief needs another variable, name it at the call with `--env NAME`. This does not hide variables the Claude CLI loads itself from `env` in `~/.claude/settings.json`, nor files on disk: keep secrets out of that block.

**Routes**:

- **Opus route**: `bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort low --access read|full --trace <file> < <brief>`. In Claude Code, fall back to the `Agent` tool (`model: "opus"`, `effort: "low"`) only when `peer.ts` cannot run.
- **Sol route**: `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort <effort> --access read --trace <file> < <prompt>`.

| Role | Model | Route |
|---|---|---|
| Conductors (`/implement`, `/review-round`) | Claude Opus 5.6 (`effort: "low"`) or GPT-6.2 Sol (`reasoningEffort: "low"`) | Orchestration never edits code directly. Cap at 1–2 tickets per thread (or `/compact` between tickets). |
| Implementers & non-trivial fixers | Claude Opus 5.6 (`effort: "low"`) | Headless `peer.ts --model claude-opus-5-6 --effort low --max-turns 75` (`45` for fixers; default `75` if omitted) `--access full` (0 MCP tools, `--disable-slash-commands`, `--tools Read,Grep,Glob,Edit,Write,Bash`) |
| Small review fixes (≤ 2 files, < 50 changed lines: tests, docs, UI polish, lint/format) | Claude Opus 5.6 (`effort: "low"`) | Headless `peer.ts --model claude-opus-5-6 --effort low --max-turns 25 --access full` |
| Read-only exploration (`implement` step 2 context pack, when the ticket lacks pointers) | Claude Opus 5.6 (`effort: "low"`) | Headless `peer.ts --model claude-opus-5-6 --effort low --max-turns 25 --access read` |
| Mechanical edits (`simplify`, `harmonise`, `promote lessons`, `merge base`, PR body updates) | Claude Opus 5.6 (`effort: "low"`) | Headless `peer.ts --model claude-opus-5-6 --effort low --max-turns 15 --access full` |
| Reviews & critiques (`branch-review` all axes, `review-round` round 1, `eval.ts` runs, plan critiques for `L` / multi-ticket specs) | GPT-6.2 Sol (`reasoningEffort: "medium"`; `low` on `review-round` incremental re-reviews `R ≥ 2` and plan critiques) | Headless `peer.ts --model gpt-6.2-sol --effort medium\|low --access read` (writes directly to disk, 0 tokens in conductor context) |
| Fast verification (`mode: "fast"`) | Deterministic | `bun ~/.agents/skills/review-round/gate.ts verify-fast <N> -- '<cmd1>' ...` in the conductor shell (0 LLM calls) |
| Full verification (`mode: "full"`) | Conductor shell + Claude Opus 5.6 (`effort: "low"`, fresh context) | Conductor runs heavy checks (`gates.sh`, `postgresTest`, `e2e-run.sh`) via detached `gate.ts exec` + one blocking wait (0 LLM polling turns); the Opus verifier runs only the 2–5 live scenarios and writes `verify-N.json` through headless `peer.ts`. See [Verifier](SKILL.md#verifier). |
| Same-defect judgment | Claude Opus 5.6 (`effort: "low"`) | Headless `peer.ts` invoked by `gate.ts` (`SAME_DEFECT_PEER`, cached in `same-defect.json`) |
| Verdicts (`green`, `converged`, `stalled`, `ready`) | Deterministic | `gate.ts` over recorded files |

- `trace.ts` parses the JSONL traces `peer.ts` writes (`codex exec` / `claude -p`).
- **Plan critique** (`L` tickets and multi-ticket specs only; skipped for single `XS`/`S`/`M` tickets): write the plan/spec/tickets to a file and dispatch a read-only GPT-6.2 Sol (`reasoningEffort: "low"`) peer asking for gaps, risks, and wrong assumptions, judged against the repo's `REVIEW.md` "What failure looks like" when present. List the design's load-bearing claims as numbered statements and have the peer confirm or refute each against code on the current base, with file:line citations. Ask also for **fit**: name every rule the design keeps true through an enumerated list (guards, refused commands, exclusions, per-path hooks) and say whether one invariant enforced at one seam replaces it. Resolve every objection before implementing; an objection whose resolution adds a case to such a list is a misfit, so [reframe](stopped.md#reframe) instead of amending the plan.
- **Why the split**: two distinct model families remove shared blind spots—Opus writes, while Sol critiques plans and reviews every diff. Opus also runs the live scenarios, whose expected outcomes the brief fixes, and compares Sol's findings across rounds: neither role is a second opinion on the code. Before moving a Codex review between effort levels, compare both on `eval.ts --model <model> --effort <level>`; the current cases are single-file defects, so add harder cases when a miss shows up in real use.

## Codex sandbox

A Codex thread running these skills needs full access: workspace sandboxes ("auto", "auto-accept-edits") cut network and block nested sandboxes, stopping `codex exec`. `peer.ts --check` catches this at preflight.

## Verifier safety refusal

A model's safety filter can end a long verification run mid-turn, leaving `verify-N.json` unwritten, typically after offensive-looking probes (oversized/DoS payloads, anonymous floods, auth/CORS/upload bypass scripts).

1. **Inspect first**: check `$p/exec/*.json` and `ps`. Detached `gate.ts exec` processes survive the abort—wait for them instead of killing or duplicating them.
2. **Slim the retry**: move abuse/exploit probes into committed tests run through `gate.ts exec`, and list already-passing `$p/exec/*.json` records in the retry brief.
3. **Frame the prompt**: dispatch a fresh Opus 5.6 verifier framed as authorized verification of our own app on a local disposable test stack. If it is refused again, stop and report to the user (roles stay fixed to Opus and Sol).

## Harness operations

| Operation | Claude Code | Codex |
|---|---|---|
| Opus worker (`low`) | `cd "$wt" && bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort low --access read\|full --trace <file> < <brief> > <out>.json` via `Bash(run_in_background: true)` | The same command from the worktree |
| Sol peer (GPT-6.2 Sol: review, critique) | `bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read --trace <file> < <prompt>` | The same command |
| Opus live verifier (`full` mode scenarios only) | `bun ~/.agents/skills/review-round/peer.ts --model claude-opus-5-6 --effort low --access full --trace <file> < <prompt>` | The same command |
| Resume a worker | Start a fresh `peer.ts` run with the earlier brief and its result (`SendMessage` for an `Agent` worker) | Start a fresh `peer.ts` run with the earlier brief and its result |
| Run another skill | `Skill` tool | Read that skill's `SKILL.md` and follow it |
| Ask the user | `AskUserQuestion` | Ask in reply and end turn |
| Long shell wait (including `peer.ts` / `gate.ts exec`) | `Bash(run_in_background: true)` (no `nohup … &`, no `.done` file), then end turn until the completion notification arrives | `exec_command`, then `write_stdin` (empty, ≤ 5 min polls) until exit |
| Wait for PR checks | `gh pr checks <N> --watch` via `Bash(run_in_background: true)`, then end turn | `gh pr checks <N> --watch` |
| Merge PR (`$method` from [Land](handover.md#land)) | `gh pr merge <N> --$method --match-head-commit "$head"` (`--delete-branch` if `wt` removed, else `git push origin --delete <branch>`) | The same command |

Use one background wait and its own completion signal—never a `sleep`/`until` polling loop or a second watcher task.

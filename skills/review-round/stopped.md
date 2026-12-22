# Stalled or capped loop

Entered from [Loop](SKILL.md#loop) on `stalled` or after `M` rounds (`gate`, `dir`, `wt`, `N`, `p` per [SKILL.md](SKILL.md#resolve-context-every-round)).

## Class fix

A hotspot means earlier fixes patched symptoms of one unstated rule. A class fix, like any redesign after a stop, starts from the current base: run [Land](handover.md#land) step 1 first. Dispatch Opus (medium) in `wt` with the PR body, the ticket's governing rule and cited source, and every critical/major finding recorded on the hotspot file (from `round-N.json`). It states the shared invariant in one sentence, enforces it once at the seam all paths cross ([`codebase-design`](../codebase-design/SKILL.md): run the deletion test on each patch), and deletes the case-by-case patches. It also judges the ticket's mechanism: when the invariant contradicts it (the rule is kept by a refusal list, or records once what the system recomputes), it changes no code and replies `reframe:` with the invariant and the evidence; take [Reframe](#reframe). If the invariant needs a schema/contract/product change (`decision:`) or no shared invariant exists (code unchanged), take [Stopped loop](#stopped-loop). A second hotspot on the same PR, on any file, after a class fix also goes to [Reframe](#reframe), never to another class fix or an auto-resume. Otherwise commit `fix(review): <file> class fix`, push, `bun $gate resume`, and run the next round.

## Reframe

The ticket's mechanism, not the code, is wrong. Main runs this once, then presents one framing to the user (or records it in `decisions.md` with an `End`, asking first when it changes scope or a public contract):

1. **Current base.** Merge the base into the branch, or restart from it when the merge conflicts at the heart of the change; never frame on a stale base.
2. **From the governing text.** State the invariant in the text's words and `GLOSSARY.md` terms, and which wrong direction the text forbids (illegal) versus only costs (a loss). Protect the forbidden direction; accept the other as a known limit.
3. **Model the state.** When the invariant touches money or a lifecycle (a loan's status, replay, batch), run [`state-machine-audit`](../state-machine-audit/SKILL.md) steps 2–3 scoped to that flow (`tlc` is installed): its counterexample is the list of paths the frame must survive.
4. **Check the claims.** List the frame's load-bearing claims about the engine and have a read-only GPT-6.2 Sol peer confirm or refute each with file:line citations before the user sees the frame.
5. **Size.** When the invariant needs an engine redesign beyond one session, narrow the ticket to what holds today and file the redesign through [`wayfinder`](../wayfinder/SKILL.md).

Then rewrite the spec, restart the implementation from the base, and run the loop on the new PR.

## Stopped loop

1. **Closing verification** (skip if latest `verify-N.json` is already green on current `tree`): resolve `N`, `p`, `tree` (ignoring `$dir/status`), then run only `prepare`, `brief` (with carries), the verifier, and `bun $gate verify`—no base merge, no fixer on red, no review, no record. Print `last fix <commit>: verified <outcome>, not reviewed`. If the outcome is red or blocked (excluding proven base failures), stop immediately and proceed to step 2—never fix forward or start another closing verification round.
2. Print [decisions](SKILL.md#decisions), then choose the action—ask the user once for `ask`/`stop`/`send`, or take your own recommendation automatically for `full`:
   - **Resume for K more rounds**: `bun $gate resume` if stalled, set `M = K`, continue. Recommend when a repeat judgment is weak or spans different functions. In `full`, auto-resume at most once (track with `$dir/auto-resumed`); if it stalls or caps again, pick between the remaining two options.
   - **Merge with known limits** *(only when closing verification is green)*: add a `Known limits` section to the PR body (open majors + unreviewed fix + redesign/follow-up issue via `agent-ready-issue`—filed and linked in `full`, drafted otherwise), run `gh pr ready <number>`, and enter [hand over](handover.md) at step 3 with step 5 answered (Merge for `ask`/`send`/`full`; ready-to-merge for `stop`). State that this accepts every printed decision's default. Recommend when `diverging:` fires after a resume on narrowing side effects, or when a [reframe](#reframe) already ran and its frame holds.
   - **Stop**: leave PR and worktree as-is (in `full`, still file untracked known failures on base and unfixed follow-up issues via `gh issue create --assignee @me` with repo category label + `needs-triage`). Recommend when `bloat:` fires so the PR can be split into stacked PRs, or when closing verification is red/blocked.

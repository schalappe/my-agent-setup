---
name: triage
description: "Use when the user names a ticket to check against the code and the running app for a verdict, or asks which tickets need attention."
disable-model-invocation: true
---

# Triage

Run the **ticket loop** on the ticket the user names. With no ticket named, show what needs attention first.

**Wave cap:** triage at most **5 tickets per session** (or `/compact` between waves) so context never balloons on large parent epics.

## Trackers

Read the repo's `docs/agents/issue-tracker.md` (written by `/setup-repo`) first. GitHub through `gh` is the default. A second tracker (e.g. YouTrack for business requests and UAT defects) is used only when that doc declares it, with its access path, comment language, assignee, and repo-specific triage rules; the doc wins over this skill. Labels map through `docs/agents/triage-labels.md`. Missing doc: tell the user to run `/setup-repo`.

## Verdicts

| Verdict | Meaning | Label |
|---|---|---|
| fixed | Already behaves as asked, or already implemented elsewhere | close |
| real | Reproduced, or the faulty code is pinned | `ready-for-agent` |
| needs-info | A decision or answer that changes the implementation is missing | `needs-info` |
| wontfix | Out of scope, or a bug neither reproduced nor traced to code | `wontfix` + close |

An untriaged ticket carries `needs-triage` until it gets a verdict.

## Ticket loop

1. **Read.** The full ticket: body, comments, labels, dates, and every linked ticket on every tracker. Prior triage notes count as answered questions; never re-ask them. A linked ticket that already asks the business or the reporter the open question, and awaits the answer, makes this ticket needs-info: name that ticket instead of asking again.
2. **Check relevance (read-only).** Inspect the code by domain concept rather than the ticket's wording (use `GLOSSARY.md` terms) and report where you looked. Stay strictly read-only: create no worktrees, write no prototypes, and run no builds or test suites. Check the running app only when a bug cannot be confirmed statically (using the repo's `verify-<app>` skill or `review-round`'s Verifier).
3. **Verdict.** State it with its evidence (**static**, **mocked**, or **live**). Apply the repo's decision order from `AGENTS.md` (governing text → existing behavior → simplest compliant judgment) before asking the user; ask only for genuine owner decisions. Show the verdict to the user before step 4.
4. **Act.**
   - `real`: clear the fog of war in one read-only pass—no cold-read loop, no automatic hand-off to `/wayfinder`. Rewrite the ticket body with `agent-ready-issue`, then append a short **Size and pointers** section (`XS`/`S`/`M`/`L`, likely files/seams to touch, the checks to run, and `**Verification:** ~N min`, their summed duration from the repo's measured times) so the implementer starts editing immediately. Size counts verification as well as code: `XS`/`S` fits in 15 minutes of checks and live starts. Above that, drop the checks that prove nothing about this change, else size it `M`. Split into vertical child tickets only when the work genuinely exceeds one agent session (`XL`). File a side ticket only for a confirmed data-loss, financial-corruption, or security defect; drop speculative edge cases. Apply `ready-for-agent`. When the user wants the fix now, read `~/.agents/skills/implement/SKILL.md` and run it.
   - `needs-info`: post triage notes (below), label `needs-info`.
   - `fixed` or `wontfix`: no code change.
5. **Close the loop** on each tracker involved: comment in that tracker's language with the verdict and its evidence (PR or commit link for a fix), assign per the repo doc, set the state or close. A real ticket fixed in this session closes only after its PR merges or the user says so.

Done when every tracker involved shows the verdict, the label or state, and the assignee the repo doc asks for.

## Triage notes

```markdown
## Triage notes

**Established:**
- point

**Still needed from @reporter:**
- question
```

Each question is specific and answerable in one reply; "please provide more info" is not a question.

## Show what needs attention

Query each declared tracker and list, oldest first, with counts and one line per ticket:

1. Unlabeled tickets (honor the exclusions in `triage-labels.md`, e.g. grouping parents).
2. `needs-triage`.
3. `needs-info` with reporter or linked-ticket activity since the last triage notes.

Let the user pick, then run the ticket loop.

---
name: scout
description: "Use before implementing a ticket, to find what it really needs, ensure system fit across open tickets, settle its open decisions with the user, and rewrite it as ready for an unattended agent or retire it."
disable-model-invocation: true
---

# Scout

A ticket states a goal (point A to point B). It rarely states the **fog of war** (what the implementer must know about the current codebase to reach B cleanly without breaking existing behavior or contradicting established rules). Scout maps that fog before implementation starts and changes no code. It ends with a coherent, self-contained ticket an unattended agent can finish in one session without scope creep, or with the ticket retired.

Scout is the only path to `ready-for-agent`. It takes any open ticket, whatever its label, including one already marked `ready-for-agent`. `triage` sends its real tickets here.

## Preflight

Read the repo's `docs/agents/issue-tracker.md` and `docs/agents/triage-labels.md` first. They win over this skill. If either doc is missing, tell the user to run `/setup-repo`.

The cold read (step 4) runs on GPT-6.2 Sol or GPT-6.2 Astra per [model roles](../review-round/harness.md#model-roles). Check their route before step 1: `orchestrator_capabilities` under T3 Code (`codex` / `gpt-6.2-sol` and `gpt-6.2-astra`), `bun ~/.agents/skills/review-round/peer.ts --check` elsewhere. If neither route works, stop and tell the user; never fall back to another model family.

## Outcomes

| Outcome | Meaning | Tracker action |
|---|---|---|
| ready | The fog checklist is answered, the cold read is clean, and no decision is open | rewrite the body (and title if scope changed), label `ready-for-agent` |
| split | Exceeds one agent session of work (XL) or the repo's PR size limit | rewrite as parent, file the minimum vertical child tickets needed, each scouted to ready |
| blocked | Ready, but another ticket must land first | rewrite, wire the native blocking edge, label `ready-for-agent` |
| needs-info | A decision only the reporter or the business can make | post the open questions, label `needs-info` |
| fixed | Already implemented, here or elsewhere | comment with the evidence, close |
| duplicate | Another ticket covers it | merge its unique facts into the survivor, close as duplicate |
| wontfix | Contradicts the governing rules, or out of the product's scope | comment with the citation, label `wontfix`, close |

When the fog is too thick for one ticket (the destination itself is undecided), say so and point to `/wayfinder`.

## Steps

1. **Read.** Read the whole ticket (body, comments, labels, dates) and every linked ticket on every tracker. Treat earlier scout or triage notes as established. If the ticket carries `ready-for-agent`, swap that label for `needs-triage` now and tell the user, so no agent picks it up during scouting. This is the only tracker change before step 6. Record the base commit (`git rev-parse --short origin/<default branch>`) and create a temp dir (`d=$(mktemp -d)`) to record `updatedAt` timestamps on GitHub: `bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... --record "$d/snapshot.json"`. If a target was edited minutes ago or looks actively scouted in another session, flag it to the user before duplicating work.

2. **Map the fog for A → B.** Work through the [fog checklist](#fog-checklist) against the current code, open PRs, the governing domain docs, and primary sources (local copies first, then the web). Check overlap with open PRs and sibling tickets in the same scout batch; leave distant backlog tickets alone unless a direct dependency exists. When you scout several tickets, give each ticket, or each group of tickets with one root cause, to a read-only subagent on `claude-sonnet-5-5` (or `gpt-6.2-sol`, never Opus). Brief it with the ticket, the base commit, the docs that govern the area, the checklist, and the evidence labels. Re-check yourself every claim that changes an outcome (fixed, duplicate, conflict, wontfix) before keeping it. Done when every checklist item has an answer with its evidence label, or `n/a` with the reason.

3. **Settle decisions.** For each open decision that actually changes this implementation, find what the governing docs, ADRs, primary texts, and existing module conventions say. Then ask the user with the ask tool. Give one decision per question, the options, your recommendation with its citation, and one concrete example, in the words the UI or glossary uses. Explain the stakes in plain terms first, because a decision the user cannot follow is not settled. A decision only the reporter or the business can make becomes a needs-info question. Done when no decision that changes the implementation is open, or each remaining one is a needs-info question.

4. **Cold read (one pass, blockers only).** Draft each body ([Ticket body](#ticket-body)) to `$d/draft-<n>.md` and run `bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... --draft <n>:$d/draft-<n>.md` to catch unwired prose blockers, non-self-contained back-references, and batch shared surfaces before dispatching the peer. Pick the cold-read model per [model roles](../review-round/harness.md#model-roles): **`gpt-6.2-sol`** (`medium`) by default; **`gpt-6.2-astra`** (`medium`) only for `L` tickets touching a [sensitive surface](../review-round/harness.md#sensitive-surface) and for batch cross-ticket passes. Write the draft with the brief below to `$d/cold-read-N.prompt`. Dispatch a fresh read-only peer on it: under T3 Code, `delegate_task` (`codex`, `<model>`, `reasoningEffort: "medium"`, `mode: "async"`, follow `next`) told to read that file and work read-only in the repo; elsewhere, `cd <repo> && bun ~/.agents/skills/review-round/peer.ts --model <model> --access read --trace "$d/cold-read-N.jsonl" < "$d/cold-read-N.prompt"`. A different model family reads the draft, so it does not share the drafter's blind spots. The peer gets the draft and the repo only: none of your notes, none of this conversation. Brief: *play the implementer and list only real blockers—false assumptions about the current code, contradicting contracts, or untestable acceptance criteria. Skip edge-case wishlists, adjacent cleanups, and repo-wide refactors.* If a cold read fails or makes 0 tool calls (`t3_thread_read(view: "activity")` under T3 Code; `is_error` or `tool_calls == 0` from `peer.ts`), rerun once with a fresh peer, then stop and tell the user—never treat a failed or zero-tool-call run as clean. Fix each confirmed blocker in the draft from evidence, or settle it as a decision (step 3). Re-run a second cold read on `gpt-6.2-sol` only if a ticket's contract changed fundamentally.

   **Cross-ticket pass (batch only).** Run one combined read-only Astra pass only when scouting a multi-ticket batch meant to land together, over those drafts and their proposed `blocked_by` graph. Brief: find contradicting contracts, broken intermediate states, and missing `blocked_by` edges within the batch. Resolve confirmed blockers before step 5.

5. **Show the plan.** Give the outcome with its evidence, the rewritten body (and title if changed), the landing order and `blocked_by` edges, and every tracker action you will take: labels, closures, new tickets (if XL split), parent updates, and comments. Wait for the user's go; apply their corrections.

6. **Act**, in this order, so a crash never leaves a ticket marked ready with a stale body:
   1. **Concurrent-edit guard.** On GitHub, run `bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... --check-snapshot "$d/snapshot.json"`. If any ticket to edit changed since step 1, stop on it, compare with the live version, and ask the user which decision wins instead of overwriting.
   2. **Body is the sole contract.** Rewrite each body ([Ticket body](#ticket-body)) and update its **title** whenever scope or outcome changed. Put every scope boundary, ordering rule, and contract detail in the body—never leave coordination rules only in a comment. On a tracker the repo doc declares as the business or reporter tracker, keep the reporter's text and post the result as a comment in that tracker's language instead.
   3. File any XL split child tickets, update parent summaries, wire native `blocked_by` edges (per `docs/agents/issue-tracker.md`), and close duplicates and retired tickets.
   4. Set the outcome's label last.
   5. Comment on every tracker involved: the outcome, what changed in the ticket, the decisions taken with who took them, and (when step 4 ran) which peer (`GPT-6.2 Sol` or `GPT-6.2 Astra`) cold-read this version at the base commit.

Done when every tracker involved shows the outcome, the updated title/parent/blocking edges, the label or state, and the comment.

A second run starts from the existing **Scout map**: it re-checks the areas that changed since its base commit and keeps the rest.

## Fog checklist

Answer each item for the ticket's path from today's code (point A) to its stated goal (point B). Stay on that path—avoid speculative audits and side quests.

- **Relevance.** Is it already implemented in code, an open PR, or a closed ticket? Does an open PR or active sibling duplicate, contradict, or block it? Is it in the product's scope?
- **Rules.** What do the domain docs, ADRs, and governing texts (regulation, accounting standards, contracts) require for this ticket? Cite section and source.
- **System fit.** Keep the change coherent with the surrounding code without turning a local ticket into a repo-wide campaign:
  - *Follow the module's existing convention:* reuse the existing shared operation, error shape, and patterns of the area you touch instead of inventing a local exception or triggering a platform-wide harmonization.
  - *Drop dead scope:* if an open PR or active sibling removes the mechanism this ticket patches, drop the dead scope instead of patching code about to be deleted.
  - *Green intermediate states:* when an XL split is genuinely needed, each child ticket must pass its own tests on its own.
- **Reach.** The entry points, readers, and writers that must change for this ticket to work without breaking existing callers.
- **Data.** What the change needs, whether it exists today, whether a migration is required, and what happens to existing records.
- **Expected values.** Concrete numbers and outputs the acceptance criteria need, with arithmetic where relevant. Cover the domain edges that directly affect this behavior.
- **Hostile states.** Only the failure, retry, concurrency, or legacy-data cases that can realistically break this change. State the expected behavior in the body or settle it as a decision; skip speculative sweeps of unrelated sibling actions.
- **Consistency.** Check the criteria against each other, against the repo's conventions (`AGENTS.md`, UI rules), and against open PRs or siblings in the same batch. Read a blocked ticket against the code as its blockers will leave it.
  - *Shared-surface ordering:* wire native `blocked_by` edges only between tickets in the same wave that genuinely rewrite the same method, contract, or schema.
  - *Out of scope means no:* `Out of scope` states what this ticket intentionally leaves untouched—no follow-up ticket is required. File a new `needs-triage` ticket for a side finding **only** for a confirmed data-loss, financial-corruption, or security bug; note minor findings in one line in the closing comment or drop them.
  - *Self-contained body:* write every rule in full in this ticket's body; never delegate it via "same as `#X`".
- **Feasibility.** A criterion that depends on something the repo does not control (a model, a browser, a platform, an upstream library, an external service) needs **live** evidence that it can pass, or a decision on the fallback when it does not.
- **Authorizations.** What the run will need that only the user grants: a migration that deletes data and its override label, a reset of a shared local stack, a deploy or any change outside the repo, a final verification longer than an hour. Settle each as a decision, so the run never stops to ask for it.
- **Root cause** (bugs). Pinned with evidence, or ranked hypotheses with the evidence for each and the cheapest way to tell them apart.
- **Tests.** Which existing tests pin today's behavior and will break or contradict the ticket; which new tests are needed, at which seam; which harness runs them, on what infrastructure, in how much wall-clock time. When acceptance is expensive, find a cheaper faithful check.
- **Docs.** Which docs, ADRs, and examples must change with the code.
- **Size.** List the files, migrations, tests, and gates the work touches, and rate it against one agent session of work: `L` fills the session, `M` about half of it, `S` about a quarter, `XS` a few lines in one file. `/implement` budgets a run from these sizes. **Keep cohesive work in one ticket** (including backend + frontend or closely related fixes that fit in `M`/`L`); splitting `L` into `S`+`M` or back+front doubles gates and creates temporary intermediate states. Rate `XL` and split into vertical child tickets **only** when the work genuinely exceeds one agent session or the repo's PR size limit.

Evidence labels, one per claim: **static** (read in code or docs), **mocked** (test with doubles), **live** (observed on a running system), **source** (cited from a text). Mocks never prove persistence.

## Ticket body

Call the Skill tool with `agent-ready-issue` and write its template in full: the durable contract. Keep every fact the reporter supplied (reproduction, screenshots, links). Then append:

```markdown
## Decisions
- Decision — who took it, when, citation

## Size and plan
XS/S/M/L/XL — what is touched, the order of work, the gates to run and their wall-clock cost.

## Scout map (base <commit>, <date>)
Snapshot for the implementer; re-check an area if the code there has moved since the base commit.
- Entry points, readers, and writers to change — evidence label
- Tests to update or add, with their expected values — evidence label
- Docs to update
- References: doc sections, texts, related tickets
```

The **Scout map** is the one place in the ticket where file paths and test names belong: it is a dated snapshot, while the template above it stays true after a refactor.

The gates in **Size and plan** run every test the Scout map lists as pinning today's behavior. A pinned test that no gate runs is marked `not gated` in the Scout map, with the reason. Implementers and verifiers run the gates, not the map, so a pinned test left out of them silently goes unrun.

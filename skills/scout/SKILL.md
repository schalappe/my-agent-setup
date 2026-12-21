---
name: scout
description: "Use before implementing a ticket, to find what it really needs, ensure system fit across open tickets, settle its open decisions with the user, and rewrite it as ready for an unattended agent or retire it."
disable-model-invocation: true
---

# Scout

A ticket states a goal (point A to point B). It rarely states the **fog of war** (what the implementer must know about the current codebase to reach B cleanly without breaking existing behavior or contradicting established rules). Scout maps that fog before implementation starts and changes no code. It ends with a coherent, self-contained ticket an unattended agent can finish in one session without stopping to ask questions, or with the ticket retired.

Scout is the only path to `ready-for-agent`. It takes any open ticket, whatever its label, including one already marked `ready-for-agent`. `triage` sends its real tickets here.

## Preflight

Read the repo's `docs/agents/issue-tracker.md` and `docs/agents/triage-labels.md` first. They win over this skill. If either doc is missing, tell the user to run `/setup-repo`.

**Conductor model preflight:** if you are running on a Claude model (Opus or Sonnet), stop immediately before starting work and tell the user to switch the thread to GPT-6.2 Sol (`low`).

Both step 2 (fog-of-war workers) and step 4 (cold read) run on GPT-6.2 Sol (`medium`) through headless `peer.ts` ([model roles](../review-round/harness.md#model-roles)). Check the route before step 1 via `bun ~/.agents/skills/review-round/peer.ts --check` (fallback under T3 Code only if `peer.ts` cannot run: `orchestrator_capabilities`). If it is unavailable, stop and tell the user.

**Wave cap:** scout at most **5 tickets per session**. If more are requested, split into domain-cohesive waves of 3–5 and tell the user which wave runs first.

## Outcomes

| Outcome | Meaning | Tracker action |
|---|---|---|
| ready | The fog checklist + 5 proofs are answered, the cold read is clean, and no decision is open | rewrite the body (and title if scope changed), label `ready-for-agent` |
| split | Exceeds one agent session of work (XL) or the repo's PR size limit | rewrite as parent, file the minimum vertical child tickets needed, each scouted to ready |
| blocked | Ready, but another ticket must land first | rewrite, wire the native blocking edge, label `ready-for-agent` |
| needs-info | A decision only the reporter or the business can make | post the open questions, label `needs-info` |
| fixed | Already implemented, here or elsewhere | comment with the evidence, close |
| duplicate | Another ticket covers it | merge its unique facts into the survivor, close as duplicate |
| wontfix | Contradicts the governing rules, or out of the product's scope | comment with the citation, label `wontfix`, close |

When the fog is too thick for one ticket (the destination itself is undecided, or the ticket's invariant needs a redesign of the engine it sits on), say so and point to `/wayfinder`.

## Steps

1. **Fetch & baseline.** Record the base commit (`git rev-parse --short origin/<default branch>`), create a temp dir (`d=$(mktemp -d)`), and fetch all targets, comments, linked sub-issues, open PRs, and `updatedAt` timestamps in one command:
   ```bash
   bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... --fetch "$d"
   ```
   This writes `$d/issue-<n>.md`, `$d/open-prs.json`, `$d/summary.json`, and `$d/snapshot.json`. Treat earlier scout or triage notes as established. If any target prints `HAS_READY_LABEL`, swap `ready-for-agent` for `needs-triage` now and tell the user so no agent picks it up during scouting (only tracker write before step 6). If any target prints `EDITED_<n>m_AGO`, flag it before duplicating work.

2. **Map the fog & draft in parallel.** Work through the [5 mandatory code proofs](#5-mandatory-code-proofs) and [fog checklist](#fog-checklist) against the current code, `$d/open-prs.json`, governing domain docs, and primary sources (local copies first, then web).
   - **Parallel workers:** run **one read-only worker per ticket** on GPT-6.2 Sol (`medium`, never Claude) via headless `peer.ts` everywhere, including under T3 Code (`bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read --add-dir "$d" --trace "$d/scout-<n>.jsonl" < "$d/scout-<n>.prompt" 2> "$d/scout-<n>.log" > "$d/scout-<n>.json" &`, then `wait` and save `jq -r .result` to `$d/draft-<n>.md`; never `delegate_task` unless `peer.ts` cannot run). Keep each worker to one ticket (pair two tiny XS/S tickets only when they touch the exact same file; never stack two heavy tickets on one worker). For a single XS/S ticket, Main may map and draft directly in ≤ 10 targeted reads.
   - **Worker deliverables:** brief each worker with `$d/issue-<n>.md`, `$d/open-prs.json`, the base commit, the governing docs, the 5 proofs + fog checklist, and the `agent-ready-issue` template. Each read-only worker outputs the complete draft ([Ticket body](#ticket-body)) plus a compact footer (`PROPOSED OUTCOME`, `OPEN DECISIONS` ≤ 5 lines, `SURFACES TOUCHED`) on stdout, which Main saves to `$d/draft-<n>.md`.
   - **Wave synchronization:** wait for every worker in the wave to finish before synthesizing—process the batch once instead of reacting on every individual wakeup. Re-check yourself every claim that changes an outcome (`fixed`, `duplicate`, `conflict`, `wontfix`).
   - Done when every ticket has `$d/draft-<n>.md` and every checklist item has an answer with its evidence label, or `n/a` with the reason.

3. **Settle decisions (single round, user's language).** For every open decision that actually changes implementation, check governing docs, ADRs, primary texts, and module conventions first. Then ask the user **all open decisions for the wave in one batched ask-tool call**, **in the user's language** (French when the user writes in French). Give one decision per question, the options, your recommendation with its citation, and one concrete example in UI/glossary words. Explain stakes in plain terms first. A decision only the reporter or business can make becomes a `needs-info` question.
   - When the wave has no destructive or structural actions (`close`, `wontfix`, `duplicate`, `XL split`), state that answering settles the decisions and authorizes direct GitHub application once Cold Read is clean.
   - Apply the user's choices to the affected `$d/draft-<n>.md` files before step 4. Done when no implementation-changing decision remains open.

4. **Cold read (one pass, blockers only).** Run the coherence check and auto-generate cold-read prompts in one command:
   ```bash
   bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... \
     --draft <n>:$d/draft-<n>.md ... --write-prompts "$d" --base <commit>
   ```
   `--draft` automatically scans all open `ready-for-agent` tickets (`--all-ready`) for cross-session shared-surface conflicts, checks unwired prose blockers and back-references, and writes `$d/cold-read-<n>.prompt` for every draft. Fix any hard error before dispatching peers.
   - **Dispatch:** launch fresh read-only GPT-6.2 Sol peers in parallel via headless `peer.ts` everywhere, including under T3 Code (`bun ~/.agents/skills/review-round/peer.ts --model gpt-6.2-sol --effort medium --access read --add-dir "$d" --trace "$d/cold-read-<n>.jsonl" < "$d/cold-read-<n>.prompt" 2> "$d/cold-read-<n>.log" > "$d/cold-read-<n>.json" &`, then `wait`; fallback under T3 Code only if `peer.ts` cannot run: `delegate_task` with `reasoningEffort: "medium"`, `mode: "async"`). The peer sees only the prompt file and the repo—none of your notes or this conversation.
   - **Reliability:** if a cold read fails or makes 0 tool calls (`t3_thread_read(view: "activity")` under T3, or `.tool_calls == 0` from `peer.ts`), rerun once with a fresh peer, then stop and tell the user—never treat a failed or zero-tool-call run as clean.
   - **Single fix pass:** wait for all cold reads in the wave to complete, then fix all confirmed blockers across the drafts in one pass (or settle any newly discovered owner decision in step 3). Re-run a second cold read on GPT-6.2 Sol **only** if a ticket's contract changed fundamentally.
   - **Cross-ticket pass (batch only):** run one combined read-only GPT-6.2 Sol (`medium`) pass only when multiple tickets in the wave are meant to land together and share surfaces, to catch contradicting contracts, broken intermediate states, and missing `blocked_by` edges.

5. **Confirm or auto-apply.**
   - **Auto-apply (proceed straight to step 6)** when every ticket in the wave is `ready`, `blocked`, or `needs-info`, all step 3 decisions are settled, and step 4 is clean. GitHub edits are versioned and reversible, so no extra "go" round-trip is needed.
   - **Show the plan and wait for the user's go** only when the wave includes a destructive or structural action (`close`, `fixed`, `duplicate`, `wontfix`, `XL split`), or when step 4 surfaced an unresolved owner decision.

6. **Act (crash-safe batch apply).** Write `$d/plan.json` (actions + optional `createChildren`, matching the schema in `check-coherence.ts`) and run:
   ```bash
   bun ~/.agents/skills/scout/check-coherence.ts <owner/repo> <issue>... \
     --check-snapshot "$d/snapshot.json" --apply "$d/plan.json"
   ```
   The script enforces the concurrent-edit guard first (aborts with 0 writes if any `updatedAt` moved since step 1—compare with live and ask the user before overwriting), then applies in crash-safe order:
   1. Rewrite bodies and titles (body is the sole contract; never leave coordination rules only in a comment).
   2. Create any XL split child tickets and attach them to their parent.
   3. Wire native `blocked_by` edges.
   4. Set labels and close retired/duplicate/wontfix tickets last.
   5. Post closing comments: outcome, what changed, decisions taken (with who took them), and which peer (`GPT-6.2 Sol`) cold-read this version at the base commit.

   On a tracker the repo doc declares as the business or reporter tracker, keep the reporter's text and post the result as a comment in that tracker's language instead.

   End by reporting what was applied (outcomes, titles/edges/labels updated, decisions settled, cold-read peer and base commit). A second run starts from the existing **Scout map**: re-check areas that moved since its base commit and keep the rest.

## 5 mandatory code proofs

Every Step 2 worker must verify these five mechanical invariants in the code before writing `$d/draft-<n>.md`. They eliminate the main causes of Cold Read blockers and post-scout `/implement` stops:

1. **Red-before-green test proof.** Verify the named test fixture actually fails on `base` before the fix: check what the fixture depends on (dates relative to today, currency decimals, JSON `null` handling in the test client, how the assertion groups records) and whether the harness can send the required payload. Repo-specific fixture traps belong in that repo's `AGENTS.md`.
2. **Caller & bypass sweep.** List every caller of each touched method, DTO, or enum—including undo, waiver, replay, batch/COB, and template endpoints—and confirm each crosses the seam that enforces the [Frame](#fog-checklist) invariant, so none bypasses the rule or breaks. A sweep that ends in a list of commands to refuse is the misfit the Frame item names, not a finished proof.
3. **Exact API, error & serialization contract.** Verify actual HTTP status codes, `parameterName` values, validation precedence when multiple checks fail, and Jackson/JSON null-omission rules.
4. **Transaction, lock & execution order.** Confirm validation runs before any money-moving write, lock acquisition order cannot deadlock with concurrent flows (e.g. undo vs COB), and rollback / maker-checker audit rows behave as claimed.
5. **Permissions & explicit input→output table.** Check required permissions on every touched read and write. Express every hostile-state rule as a concrete `input → expected output` table—zero ambiguous prose (never write vague phrases like *"keeps its amount"* without exact values).

## Fog checklist

Answer each item for the ticket's path from today's code (point A) to its stated goal (point B). Stay on that path—avoid speculative audits and side quests.

- **Frame** (answer first; every other item builds on it). Restate the ticket's rule as an **invariant**: what must always hold in the system's state, in the governing text's words and `GLOSSARY.md` terms, plus the wrong direction that text forbids (which error is illegal, which is only a loss). Then find how the system holds that state: recorded once, or recomputed (replay, recalculation, batch). A ticket that records once a fact the system recomputes, or keeps its rule true by refusing a list of commands, is a **misfit**: an *unenforced invariant* in [`state-machine-audit`](../state-machine-audit/SKILL.md) terms. Write the invariant into the body with the one **seam** every path crosses to enforce it ([`codebase-design`](../codebase-design/SKILL.md): apply the deletion test to any guard), or settle the mismatch as a step 3 decision. A mechanism the reporter proposed is evidence, never the contract. Done when the body names the invariant, its source, and its enforcement seam.

- **Relevance.** Is it already implemented in code, an open PR, or a closed ticket? Does an open PR or active sibling duplicate, contradict, or block it? Is it in the product's scope?
- **Rules.** What do the domain docs, ADRs, and governing texts (regulation, accounting standards, contracts) require for this ticket? Cite section and source.
- **System fit.** Keep the change coherent with the surrounding code without turning a local ticket into a repo-wide campaign:
  - *Follow the module's existing convention:* reuse the existing shared operation, error shape, and patterns of the area you touch instead of inventing a local exception or triggering a platform-wide harmonization.
  - *Drop dead scope:* if an open PR or active sibling removes the mechanism this ticket patches, drop the dead scope instead of patching code about to be deleted.
  - *Green intermediate states:* when an XL split is genuinely needed, each child ticket must pass its own tests on its own.
- **Reach.** The entry points, readers, and writers that must change for this ticket to work without breaking existing callers.
- **Data.** What the change needs, whether it exists today, whether a migration is required, and what happens to existing records.
- **Expected values.** Concrete numbers and outputs the acceptance criteria need, with arithmetic where relevant. Cover the domain edges that directly affect this behavior.
- **Hostile states.** Only the failure, retry, concurrency, or legacy-data cases that can realistically break this change. State expected behavior as an explicit input→output table or settle it as a decision; skip speculative sweeps of unrelated sibling actions.
- **Consistency.** Check the criteria against each other, against the repo's conventions (`AGENTS.md`, UI rules), against open PRs, and against open `ready-for-agent` tickets touching the same files (`SHARED_SURFACE`). Read a blocked ticket against the code as its blockers will leave it.
  - *Shared-surface ordering:* wire native `blocked_by` edges only between tickets that genuinely rewrite the same method, contract, or schema.
  - *Out of scope means no:* `Out of scope` states what this ticket intentionally leaves untouched—no follow-up ticket is required. File a new `needs-triage` ticket for a side finding **only** for a confirmed data-loss, financial-corruption, or security bug; note minor findings in one line in the closing comment or drop them.
  - *Self-contained body:* write every rule in full in this ticket's body; never delegate it via "same as `#X`".
- **Feasibility & live smoke gate.** A criterion that depends on something the repo does not control (a model, a browser, a platform, an upstream library, an external service) needs **live** evidence that it can pass, or a fallback decision. For any **framework/runtime upgrade, DDL migration, or test-harness ticket**, run one targeted live check of the affected gate (e.g. targeted SpotBugs, Liquibase DDL gate, or 1 COB/integration test) in step 2 so runtime/gate breaks surface before `ready-for-agent`.
- **Authorizations.** What the run will need that only the user grants: a migration that deletes data and its override label, a reset of a shared local stack, a deploy or any change outside the repo, a final verification longer than an hour. Settle each as a decision, so the run never stops to ask for it.
- **Root cause** (bugs). Pinned with evidence, or ranked hypotheses with the evidence for each and the cheapest way to tell them apart.
- **Tests.** Which existing tests pin today's behavior and will break or contradict the ticket; which new tests are needed, at which seam; which harness runs them, on what infrastructure, in how much wall-clock time. When acceptance is expensive, find a cheaper faithful check.
- **Docs.** Which docs, ADRs, and examples must change with the code.
- **Size.** List the files, migrations, tests, and gates the work touches, and rate it against one agent session of work: `L` fills the session, `M` about half of it, `S` about a quarter, `XS` a few lines in one file. `/implement` budgets a run from these sizes. **Keep cohesive work in one ticket** (including backend + frontend or closely related fixes that fit in `M`/`L`); splitting `L` into `S`+`M` or back+front doubles gates and creates temporary intermediate states. Rate `XL` and split into vertical child tickets **only** when the work genuinely exceeds one agent session or the repo's PR size limit.

Evidence labels, one per claim: **static** (read in code or docs), **mocked** (test with doubles), **live** (observed on a running system), **source** (cited from a text). Mocks never prove persistence.

## Ticket body

Read `agent-ready-issue` (via the `Skill` tool in Claude Code, or its `SKILL.md` directly) and write its template in full: the durable contract. Keep every fact the reporter supplied (reproduction, screenshots, links). Then append:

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

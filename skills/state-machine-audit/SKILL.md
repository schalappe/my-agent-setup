---
name: state-machine-audit
description: Discover all explicit and implicit state machines in a codebase, model them in TLA+, verify reachable states and invariants, and present findings as a visual HTML report.
disable-model-invocation: true
---

# State Machine Audit

Surface every **explicit** and **implicit** state machine in a codebase, formalize the non-trivial ones in **TLA+**, and report every reachable bug, illegal transition, stuck state, concurrency race, and untested case. Read-only: never edit repository files during the audit.

Inspired by Tobi Lütke's verification-engineering playbook: legacy and human-written code hides ad-hoc state machines across scattered flags, nullable fields, and branching logic; making them explicit and checking their state space against a TLA+ model exposes corner-case bugs that code review misses.

## Process

### 1. Scope

Decide where to look before scanning:

- If the user named a subsystem, module, or flow, scope to it.
- Otherwise, check `GLOSSARY.md` and `docs/adr/` (if present) for domain vocabulary and settled constraints, then inspect recent commit hotspots (`git log --oneline -n 40`) to prioritize core lifecycle domains (money/payments, auth/sessions, orders/workflows, background jobs/queues, sync/locks, multi-step UI flows).

### 2. Discover explicit and implicit state machines

For a large or multi-layer codebase, spawn 2–3 read-only explorer subagents in parallel split by subsystem or layer, then reconcile their findings against the code yourself. Hunt both kinds:

- **Explicit**: status/state enums, database state columns, workflow engines, statechart definitions, transition tables.
- **Implicit (highest priority)**:
  - **Boolean flag clusters**: `isLoading`, `isSubmitted`, `hasError`, `isCancelled`, `isVerified`, `retryCount` — $N$ booleans create $2^N$ states where only a few are legal.
  - **Nullable timestamp/field progressions**: `createdAt`, `approvedAt`, `settledAt`, `cancelledAt`, `deletedAt` — check whether mutually exclusive fields can both be populated or out of order.
  - **Split-state orchestrations**: multi-step workflows, webhooks, retries, or sagas whose state is spread across database rows, queues, caches, and external APIs.
  - **Implicit lifecycle phases**: connection, lock, form, or resource lifecycles enforced only by scattered `if`/`else` guards across callers.

**Completion criterion**: Every discovered state machine has a domain name (using `GLOSSARY.md` terms if present), kind (`explicit` or `implicit`), every state variable, every mutation/transition site (`file:line`), all triggers/actors, and whether concurrent execution (parallel requests, retries, webhooks, workers) can interleave on it.

### 3. Formalize in TLA+ and check the state space

Create a scratch output directory outside the repo: `<tmpdir>/state-machine-audit-<timestamp>/` (resolving `<tmpdir>` from `$TMPDIR`, falling back to `/tmp`), with a `specs/` subdirectory.

For every non-trivial state machine — prioritizing implicit machines, money/auth/data-integrity flows, and concurrent flows — write a self-contained `<MachineName>.tla` and `<MachineName>.cfg` in `specs/`:

1. **Model what the code actually does, not what it intends.** Encode the real state variables (`VARIABLES`), real initialization (`Init`), and every real transition path (`Next`) including missing guards, partial failures (crash halfway between two writes), duplicate/out-of-order deliveries, and concurrent actors.
2. **State the invariants explicitly**:
   - `TypeOK`: valid value domains for every variable.
   - **Safety invariants (`Inv_*`)**: properties that must always hold (e.g., terminal states never mutate, mutually exclusive flags/timestamps never co-occur, balances/counters never go negative, required preconditions cannot be bypassed).
   - **Progress / deadlock check**: every non-terminal state has at least one valid exit (no **stuck states**).
3. **Run TLC when available.** Check for `tlc` or `tla2tools.jar` (`which tlc` or `java -cp ... tlc2.TLC`).
   - If TLC is installed, run it on each `<MachineName>.tla` + `<MachineName>.cfg` and capture exact counterexample traces.
   - If TLC is unavailable, run a systematic reachability and interleaving trace by hand against the `.tla` actions, mark every finding as `Analytical trace (TLC not run)`, and include the exact command to run TLC locally.

**Completion criterion**: Every prioritized state machine has a `.tla` + `.cfg` file on disk and has been checked (by TLC or analytical trace) against `TypeOK`, safety invariants, deadlock freedom, and concurrent interleavings.

### 4. Classify findings with concrete evidence

Filter out noise. Every reported defect must have:

- **Category**: `Contradictory reachable state` | `Illegal transition / missing guard` | `Stuck state / deadlock` | `Concurrency / interleaving race` | `Unhandled state / test gap`.
- **Evidence tier**:
  - `Verified bug`: concrete trace (`Init -> Action1 -> Action2 -> Violation`) backed by `file:line` (and TLC counterexample when run).
  - `Unenforced invariant`: currently prevented only by caller convention, not enforced by code, types, or DB constraints.
  - `Test gap`: reachable state or transition with no automated test coverage.
- **Concrete fix**: how to make the state machine explicit (single discriminated union / state column / transition table) and enforce the invariant once at the seam where all writers pass.

### 5. Present findings as an HTML report

Write a self-contained HTML report to `<tmpdir>/state-machine-audit-<timestamp>/report.html` alongside `specs/`, so nothing lands in the repo. Open it for the user (`open <path>` on macOS, `xdg-open <path>` on Linux, `start <path>` on Windows) and print the absolute paths to `report.html` and `specs/` in chat along with a 5-line executive summary.

Build it from [report-template.html](report-template.html), a dark verification-ledger design with Mermaid for state graphs and interleaving timelines. [HTML-REPORT.md](HTML-REPORT.md) gives the page order, the finding card, the visual patterns, and the style rules.

Every report includes:
- **Cover**: verification mode (`TLC model-checked` vs `Analytical trace`), a ledger of findings by severity, and explicit vs implicit machine counts.
- **Verdict, first**: which state machine to make explicit first and why, then what the findings mean for the app's users.
- **Severity-ranked finding cards**: counterexample tape (`Init -> ... -> Violation`), impact, fix, a diagram/matrix visual, `file:line` evidence, and collapsible `<details>` with the TLA+ snippet and TLC command.
- **Test gaps and state machine inventory**: every discovered machine, its state variables, mutation sites, concurrency exposure, and TLA+ spec status.

End by asking which state machine or finding the user wants to make explicit, guard, or turn into permanent specs/tests first.

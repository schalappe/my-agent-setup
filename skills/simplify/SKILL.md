---
name: simplify
description: "Single-pass refactoring of changed code for reuse, clarity, and efficiency before verification. Use after implementing a branch or when asked to simplify or clean up a diff."
---

# Simplify

One focused refactoring pass over the branch's changed code before final verification. Run in a single agent pass—never spawn subagents.

## Scope

Inspect `git diff <base>...HEAD` (plus any uncommitted changes; if no base is given, use the default branch's merge-base). Edit only code touched by the diff, plus dead code or duplicate helpers this branch introduced. Preserve behavior, public interfaces, and every test's intent.

## Three checks

1. **Reuse.** Search the repo before keeping a new helper, validator, mapper, or query: replace it with an existing utility when an exact match exists, and collapse duplication introduced across the diff.
2. **Clarity.** Flatten nesting with early returns, inline single-use shallow wrappers, align names with `GLOSSARY.md` and neighbouring code, and delete dead branches, unused exports, and speculative guards.
3. **Efficiency.** Remove obvious wasted work added by the diff: N+1 queries or repeated I/O in loops, redundant parses/allocations, and duplicate fetches across adjacent calls.

Skip any change that requires a redesign, schema/contract change, or new abstraction layer; note it briefly instead.

## Done when

Run the touched modules' focused tests and fast static checks (typecheck, lint, formatter per `AGENTS.md`). Done when every check passes and you report a one-line summary per simplification (or `no simplification needed`).

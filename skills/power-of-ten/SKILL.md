---
name: power-of-ten
description: "Use when the user asks for Power of Ten or NASA/JPL coding rules, or when writing, changing, or reviewing safety- or mission-critical or embedded code, or code in a repo whose AGENTS.md opts in: applies Holzmann's ten rules (simple control flow, bounded loops and memory, short functions, assertions, narrow scope, checked returns, limited metaprogramming and indirection, zero warnings)."
---

# Power of Ten

Gerard Holzmann's ten rules (NASA/JPL, 2006) for code a tool can check and a reader can verify. Source text and rationale: [references/p10.md](references/p10.md).

The rules target C. Every rule protects one of four properties, and the property is what you carry into other languages:

- **Bounded**: every execution terminates (or provably never does) and uses a known amount of stack, memory, and time.
- **Local**: each function, variable, and failure can be understood without reading the rest of the program.
- **Checked**: invalid states are caught where they appear and turned into an explicit error path.
- **Analyzable**: the call graph and data flow are visible to tools, so compilers and analyzers can prove the above.

## Mode

Pick one before writing or reviewing, and state it in one line:

- **Strict**: C, C++, embedded or `no_std` Rust, safety- or mission-critical code, or a repo whose `AGENTS.md` opts in. Apply the rules literally; a violation is a finding.
- **Adapted** (any other code the user asks to check): apply each rule through its language translation in [references/languages.md](references/languages.md) (read the section for the language you touch: Python, TypeScript/JavaScript, Java, Rust, or the method for any other language). A deviation is acceptable when the code carries a one-line comment saying why the rule does not fit here; an unexplained deviation is a finding.

The paper's own stance on exceptions: "it will be easier to comply with the rule than to explain why non-compliance might be acceptable." Reach for compliance first, a justification comment second.

## The ten rules

Each rule: what it demands, then the **signals** to look for in code.

1. **Simple control flow.** No `goto`, `setjmp`/`longjmp`, and no direct or indirect recursion, so the call graph is acyclic and stack depth is bounded. Early error returns are fine; single exit is not required.
   Signals: a function reaching itself through any call chain; non-local jumps; exceptions used to steer normal flow.
2. **Every loop has a fixed upper bound** a tool could prove. A loop whose iteration count depends on external data (network pages, retries, polling, linked structures, convergence, input) gets an explicit cap; exceeding it is an error path, not a silent exit. A loop meant to run forever (scheduler, server loop) must provably never terminate.
   Signals: `while (true)` / `while cond` / `loop` without a counter or deadline; retry or pagination without a max; traversal of a linked or user-shaped structure without a depth limit.
3. **No dynamic allocation after initialization.** Allocate pools, buffers, and connections at startup; the running system lives inside that budget. With no recursion, stack use is bounded too.
   Signals: allocation in steady-state paths (Strict); unbounded growth of caches, queues, buffers, or in-memory reads of untrusted size (Adapted).
4. **Functions fit on one printed page**: about 60 lines, one statement or declaration per line. Each function is one logical unit, understandable and verifiable alone.
   Signals: a function over ~60 lines; a body that needs section comments to be readable.
5. **Assertion density: at least two per function on average.** Assertions check conditions that should never happen: preconditions, postconditions, parameter and return values, loop invariants. They are Boolean, side-effect free, and a failure triggers an explicit recovery (return an error to the caller). An assertion a tool can prove always true or always false does not count, so `assert(true)` padding fails the rule.
   Signals: functions with no invariant checks; assertions with side effects; assertions that a type already guarantees; failed checks that only log and continue.
6. **Smallest possible scope for data.** Declare each object in the narrowest block that uses it; one variable, one purpose.
   Signals: module or global mutable state; variables declared far above first use; a variable reused for a different meaning.
7. **Check every non-void return value, and validate parameters inside every function.** Ignoring a result is allowed only explicitly (`(void)` cast or the language's equivalent) and, when not obvious, with a comment saying why.
   Signals: discarded results or errors; swallowed exceptions; un-awaited promises; public functions trusting their arguments.
8. **Preprocessor limited to header includes and simple macros.** No token pasting, variadic macros, or recursive macros; every macro expands to a complete syntactic unit. Conditional compilation is rare and justified in code: ten flags mean up to 2^10 versions to test.
   Signals: clever macros or metaprogramming; build flags or feature switches multiplying code paths.
9. **Restricted pointers.** At most one level of dereference; no dereference hidden in macros or typedefs; no function pointers, because they hide the call graph and defeat the proof of no recursion.
   Signals: `**p`, `->a->b` chains; call targets chosen from data at runtime (registries, `getattr`, handler maps) where a direct call or a closed `switch`/`match` would do.
10. **Zero warnings from day one.** Compile with every warning at the most pedantic setting and run at least one static analyzer, preferably more, with zero warnings. When a tool is confused by valid code, rewrite the code until it is trivially valid; a suppression is the last resort and carries a reason.
    Signals: new warnings; blanket `noqa`, `@ts-ignore`, `eslint-disable`, `@SuppressWarnings`, `#[allow]`, `-w`; checks not run.

Rules 1, 2, and 9 together make the call graph acyclic and every execution bounded; rules 4 to 7 are design-by-contract hygiene. Read them as one system: function pointers (9) break the recursion proof (1); unbounded loops (2) break the memory bound (3).

## When writing code

1. **Decide bounds before code**: for each loop, recursion candidate, collection, and buffer in the change, name its maximum (a constant, a config value read at startup, or the size of a finite in-memory input). A value with no nameable bound is a design question, not a detail.
2. **Write within the rules**: iterate instead of recursing (explicit stack with a depth cap); cap and fail on loop overrun; keep functions under the page; declare at first use; check each result and each parameter; prefer direct calls and closed `switch`/`match` over runtime dispatch.
3. **Place assertions where they earn their keep**: preconditions on inputs, invariants inside loops, postconditions before returning. If a check would fire because some other code produced an invalid state, fix that code first; the assertion guards what the types cannot express.
4. **Run the pedantic tools**: the repo's compiler, type checker, linter, and analyzers on touched files, at their strictest configured level. Clear every warning in code you touched. If the repo's configuration is laxer than rule 10 wants, say so in the final report and propose the stricter setting; changing repo-wide tool config is the owner's call.

Done when every loop and buffer in the change has a named bound, every touched function is under ~60 lines, every new result is checked or explicitly ignored, and the tools report zero warnings on touched files.

## When reviewing code

Scope is the diff (or the files the user names), not the whole repository, unless asked.

1. State the mode (Strict or Adapted) and the language sections of [references/languages.md](references/languages.md) you applied.
2. Walk all ten rules over every changed function. Run the repo's checkers when you can and cite their output for rule 10; if you could not run them, say so.
3. Report each finding in this shape, most severe first:

```
[P10-<rule>] <file>:<line> — <what violates the rule, in one sentence>
  Risk: <the property lost: unbounded / non-local / unchecked / unanalyzable, and the concrete failure>
  Fix: <the smallest change that complies, or the justification comment that would make it acceptable>
```

Severity follows the property lost: unbounded execution or memory and ignored errors outrank length and scope findings. A deviation already justified in a comment is listed under **Accepted deviations** with its reason, not as a finding, unless the reason does not hold.

4. End with a one-line tally per rule (`1 ✓ · 2 ✗2 · 3 ✓ · …`) so the reader sees coverage, not just findings.

Done when every rule has a verdict for the reviewed scope: compliant, finding(s), accepted deviation, or not applicable with the reason.

## Verification

Checklist for both modes; each line is one rule. `review-round/gate.ts` reads it into the correctness reviewer's prompt, so keep one `- [ ] ` bullet per line under this heading.

- [ ] No recursion (direct or indirect) and no non-local jumps; early returns only.
- [ ] Every loop has a provable or explicit upper bound, and overrunning it is an error path; intentional infinite loops cannot exit.
- [ ] No allocation after initialization (Strict), or no unbounded growth of memory, queues, caches, or reads (Adapted).
- [ ] Every function is about 60 lines or fewer.
- [ ] About two meaningful, side-effect-free assertions per function on average, each failure leading to an explicit error path.
- [ ] Every variable lives in the narrowest scope and has one purpose; no new mutable globals.
- [ ] Every return value and error is checked or explicitly ignored with a reason; every function validates its parameters.
- [ ] Macros and metaprogramming are simple; each conditional-compilation or feature-flag branch is justified.
- [ ] At most one level of dereference; no runtime-chosen call targets without a stated reason.
- [ ] Compiler, type checker, linter, and static analyzers report zero warnings on touched code; every suppression has a reason.

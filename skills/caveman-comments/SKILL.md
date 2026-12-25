---
name: caveman-comments
description: "Use when writing or editing code comments or docstrings (including JSDoc and Rustdoc) in Python, TypeScript/TSX, or Rust."
---

Write few comments, and make each one a short, complete sentence that says why the code is the way it is.

## Load References

Before editing, load only references matching touched files:

- Python: `references/code-style.md` and `references/python.md`
- TypeScript/TSX: `references/code-style.md` and `references/typescript.md`

## Mode

Once triggered, apply to every new or touched comment/docstring this session.

## Process

1. Load matching references.
2. Prefer self-documenting code; delete prose code already says.
3. Shorten the rest: cut filler and hedging, use short words, and keep the articles and verbs so the comment reads at first glance.
4. Preserve contracts: technical terms, error strings, types, units, side effects, preconditions, invariants.
5. Take the space you need when brevity risks harm: `unsafe`, security warnings, irreversible operations, tricky preconditions.

Comment-only work never changes code, signatures, imports, or behavior. Requested code changes still follow loaded style rules.

Done when every targeted comment or docstring is deleted because it restates the code, left untouched because of a boundary below, or shortened with all its contracts preserved.

## Style

Drop:

- Filler: `just`, `really`, `basically`, `simply`
- Pleasantries, throat-clearing, narrative
- Prose repeating nearby code

Prefer:

- Imperative mood
- One sentence when it is enough
- Exact domain words over generic synonyms

Bad: `// We need to do this because the API sometimes returns null on rate-limit`
Good: `// The API returns null when rate-limited, so retry once.`

Bad: `// Increment the counter by one`
Good: delete.

## Rust — Rustdoc

Keep `///`, `//!`, and sections (`# Errors`, `# Panics`, `# Safety`, `# Examples`). Keep the prose short.

```rust
/// Fetches a user. The cached copy may be up to 60 s old.
///
/// # Errors
/// Returns `Err` if `id` is negative or the database is unreachable.
fn fetch_user(id: i64) -> Result<User, FetchErr> { ... }
```

## Safety comments

```rust
/// # Safety
///
/// Caller must ensure `ptr` is non-null, aligned to 8 bytes, and that no
/// other reference to the same memory exists for the duration of this call.
/// Violating either constraint is undefined behavior.
```

## Boundaries

- This skill covers code comments and docstrings only. Prose outside code (docs, PR bodies, issues) follows the `unslop` skill.
- Rewrite prose inside comments/docstrings only during comment-only work.
- Keep project-required prefixes; edit only the text after the prefix.
- Keep licenses, generated-file banners, and external spec text exact unless explicitly asked.

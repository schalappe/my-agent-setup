# TypeScript and TSX

## JSDoc

Write JSDoc when it tells the caller something the name and types do not. Skip it otherwise, unless the repo's linter requires it.

- **Module:** Add a top-level `@module` JSDoc when the responsibility is not clear from the file name.
- **Exported functions:** Include only the `@param`, `@returns`, and `@throws` tags that add information.
- **Non-obvious behavior:** Document side effects, preconditions, and business rules.
- Keep tag bodies short, and preserve existing contracts.

```ts
/**
 * @module userService
 * Fetches users. Cached copies may be up to 60 s old.
 */

/**
 * Fetches a user by id.
 * @param id - Must not be negative.
 * @returns The fully loaded user, never null.
 * @throws {RangeError} If `id` is negative.
 */
```

## Comment Prefixes

Keep the prefix and edit only the text after it.

| Prefix    | Purpose                                          |
| --------- | ------------------------------------------------ |
| `// [!]:` | Warning, gotcha, pitfall, critical note          |
| `// [>]:` | Explanation, reason, context, business logic     |
| `// [?]:` | Question, uncertainty, needs review              |
| `// [@]:` | TODO, future improvement, planned change         |
| `// [~]:` | Workaround, hack, temporary fix                  |
| `// [&]:` | Dependency, external API behavior, library quirk |

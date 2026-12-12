# Language translations

How each rule reads outside literal C. Read only the section for the language you touch. These translations are interpretations that keep the rule's property (bounded, local, checked, analyzable); the paper itself only covers C. Where the repo's `AGENTS.md` or tool config sets a stricter standard, the repo wins.

## Contents

- [C and C++](#c-and-c)
- [Python](#python)
- [TypeScript and JavaScript](#typescript-and-javascript)
- [Java](#java)
- [Rust](#rust)
- [Other languages](#other-languages)

## C and C++

Strict mode by default: the rules apply as written.

| Rule | In practice |
| ---- | ----------- |
| 1 | No `goto`, `setjmp`/`longjmp`, recursion. C++: no exceptions for normal flow; prefer error codes or `std::expected`. |
| 2 | Loops over `for (i = 0; i < MAX_X && cond; i++)`; on `i == MAX_X` take the error path. |
| 3 | No `malloc`/`new`/growing STL containers after init; static or startup-allocated pools, `std::array`, reserved capacity. |
| 5 | The paper's `c_assert` pattern: the check returns `false` and the caller returns an error. Plain `assert()` aborts, which is not a recovery action. |
| 7 | Check every return, including `snprintf`, `fclose`, `write`. Deliberate ignore: `(void)f();`. C++: `[[nodiscard]]` on your own functions. |
| 8 | Header guards or `#pragma once`, simple `#define` constants; no `##`, `__VA_ARGS__`, recursive macros; each `#if` justified in a comment. C++: prefer `constexpr` and templates kept simple. |
| 9 | One level of `*`; no pointer typedefs (`typedef int *IntPtr`); no function pointers or virtual dispatch without a justification and a list of the possible targets. |
| 10 | GCC/Clang `-Wall -Wextra -Wpedantic -Werror` (plus `-Wconversion -Wshadow`); analyzers such as `clang-tidy`, `cppcheck`, the Clang static analyzer. |

## Python

| Rule | In practice |
| ---- | ----------- |
| 1 | No recursion: CPython has no tail calls and a ~1000-frame limit. Walk trees with an explicit stack and a depth cap. Exceptions signal errors; they do not drive normal flow (no `raise` as a `goto` out of nested loops: extract a function and `return`). |
| 2 | `for attempt in range(MAX_RETRIES):` with an `else:` that raises; `while` loops carry a counter or deadline (`time.monotonic()`); pagination stops at `MAX_PAGES` and raises. Iterating a finite in-memory collection is bounded by its size. Generators fed by external sources need a cap (`itertools.islice`). |
| 3 | No unbounded growth: `functools.lru_cache(maxsize=N)` (never `maxsize=None` on untrusted keys), `queue.Queue(maxsize=N)`, `collections.deque(maxlen=N)`. Read files and responses with a size limit or stream them. Create pools, clients, and connections at startup. |
| 4 | ~60 lines per function or method body. |
| 5 | `assert` disappears under `python -O`, so it cannot be the recovery action. Check invariants with an explicit `if not cond: raise SomeError(...)` (or return an error value) so failure takes a defined path. Skip checks the type checker already proves. |
| 6 | No module-level mutable state; no `global`/`nonlocal` writes; define variables at first use. Python has no block scope, so a variable needed by only part of a long function is a sign to extract that part. |
| 7 | Never `except:` / `except Exception: pass`. Catch the narrowest exception and handle or re-raise. Deliberate ignore: `_ = f()` with a reason when not obvious. Validate arguments of public functions (or parse them at the boundary into a typed model and trust the type inside). |
| 8 | Metaprogramming is the preprocessor here: no `eval`/`exec`, monkeypatching, metaclasses, or dynamic attribute creation without a reason. Each environment- or flag-driven branch is a code version to test. |
| 9 | Call targets known statically: prefer direct calls or `match` over `getattr(obj, name)()`, string-keyed handler dicts, or plugin registries. Lambdas passed to `sorted`, `map`, and similar known higher-order functions are fine. |
| 10 | `ruff check` with a broad rule set (at least `E`, `F`, `B`, `BLE`, `C90`, `PLR0915` for statement count, `SIM`, `RET`), `mypy --strict` or `pyright` strict. Suppressions are `# noqa: CODE` / `# type: ignore[code]` with a reason, never bare. |

## TypeScript and JavaScript

| Rule | In practice |
| ---- | ----------- |
| 1 | No recursion (V8 has no tail calls); explicit stack with a depth cap. `throw` for errors, not for leaving nested loops. Promise chains and `async` flows stay linear; no callback ping-pong that recurses through the event loop. |
| 2 | `for (let attempt = 0; attempt < MAX_RETRIES; attempt++)` then throw; `while` loops carry a counter or deadline; pagination, polling, and `for await` over external streams stop at a cap. `setInterval`/reconnect loops need a stop condition or must be provably eternal. |
| 3 | Bounded `Map`/array caches (LRU with max size), bounded queues, size limits on `request.json()` / body parsing and file reads, streaming for large data. Clients, pools, and DB connections created once at startup. |
| 4 | ~60 lines per function, including React components (extract sub-components and hooks). |
| 5 | An `invariant(cond, message)` helper that throws a typed error, or a returned `Result`; checks the type system already guarantees do not count. Node's `assert` is acceptable on the server when the throw reaches a defined handler. |
| 6 | `const` by default, `let` only when reassigned, never `var`; declare at first use; no module-level mutable state (singletons included) without a reason. |
| 7 | No floating promises: every promise is awaited, returned, or explicitly `void`ed with a reason. No empty `catch {}`. Results of functions returning errors or `Result` values are checked. Validate untrusted input with a schema at the boundary; inside, typed parameters plus invariants. |
| 8 | No `eval`/`new Function`, prototype patching, or decorator magic hiding behavior. Build-time flags (`process.env.X` branches, `import.meta.env`) and feature flags each double the versions to test: keep few, justify each. |
| 9 | Prefer direct calls and exhaustive `switch` over a discriminated union to `handlers[name]()` lookups. Callbacks to known higher-order functions (`map`, `filter`, event handlers wired once) are fine. Avoid deep optional chains on untyped data (`a?.b?.c?.d`) that hide which level was missing. |
| 10 | `tsc` with `"strict": true`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; ESLint with `typescript-eslint` `strict-type-checked` (includes `no-floating-promises`), `complexity`, `max-lines-per-function`, `max-depth`. Every `@ts-expect-error` / `eslint-disable-next-line rule` carries a reason; no `@ts-ignore`, no file-wide disables. |

## Java

| Rule | In practice |
| ---- | ----------- |
| 1 | No recursion: the JVM has no tail calls, and a deep input ends in `StackOverflowError`. Walk trees with an `ArrayDeque` stack and a depth cap. Exceptions signal errors, not normal flow. Labeled `break`/`continue` are the nearest thing to `goto`: extract a method and `return` instead. |
| 2 | `for (int attempt = 0; attempt < MAX_ATTEMPTS; attempt++)` then throw; `while` loops carry a counter or a deadline (`System.nanoTime()`); pagination stops at `MAX_PAGES`. `Stream.iterate`/`Stream.generate` and iterators over external sources need `.limit(MAX)` or an explicit cap. |
| 3 | No unbounded growth: caches with a maximum size (Caffeine `maximumSize`), `ArrayBlockingQueue` rather than an unbounded `LinkedBlockingQueue`, a `ThreadPoolExecutor` with a bounded queue (`Executors.newFixedThreadPool` hides an unbounded one). Read untrusted streams with `readNBytes(MAX)`, not `readAllBytes()`. Create `HttpClient`, `DataSource`, and pools once at startup. Strict (real-time or embedded JVM): preallocate and reuse objects in steady-state paths. |
| 4 | ~60 lines per method, lambdas included. |
| 5 | `assert` is off unless the JVM runs with `-ea`, so it cannot be the recovery action. Use explicit checks that throw: `Objects.requireNonNull`, `if (!cond) throw new IllegalArgumentException(...)` / `IllegalStateException`, or Guava `Preconditions`. Validate invariants in record compact constructors so an invalid value cannot exist. Skip checks the type system already proves. |
| 6 | Declare locals at first use, `final` by default; no mutable `static` fields; fields and classes `private` or package-private unless needed wider; one variable, one purpose. |
| 7 | No empty `catch`, no `catch (Exception \| Throwable)` that swallows; catch the narrowest type and handle or rethrow with the cause. Check booleans and counts the JDK returns: `File.delete()`/`mkdirs()`, `Lock.tryLock()`, `Queue.offer()`, `InputStream.read()`. Every `CompletableFuture` is joined, returned, or given an error handler. No `Optional.get()` without a check. Mark your own result-bearing methods `@CheckReturnValue` (Error Prone). Validate parameters of public methods. |
| 8 | Reflection, dynamic proxies, bytecode generation, and annotation magic are the preprocessor here: use them only through established frameworks and in simple, documented ways. Lombok beyond plain accessors hides code; prefer records. Spring profiles, `@ConditionalOnProperty`, and feature flags each multiply the configurations to test: few, and justified. |
| 9 | Short reference chains: `a.getB().getC().getD()` hides which link was null and couples to distant structure. Call targets known statically: prefer a `sealed` interface with an exhaustive `switch` (Java 21 pattern matching) to `Map<String, Handler>` lookups, `Class.forName`, or `Method.invoke`. Lambdas passed to streams, comparators, and callbacks wired once are fine. |
| 10 | `javac -Xlint:all -Werror`; Error Prone (with NullAway) and at least one of SpotBugs or PMD; Checkstyle `MethodLength`. `@SuppressWarnings("...")` on the narrowest element with a comment giving the reason. |

## Rust

`no_std`, embedded, and firmware code use Strict mode.

| Rule | In practice |
| ---- | ----------- |
| 1 | No recursion; explicit `Vec` stack with a depth cap. `panic!` is not control flow. |
| 2 | `for attempt in 0..MAX_RETRIES` then `Err`; bare `loop {}` only for eternal tasks; `while let` over external sources carries a cap (`.take(MAX)`). |
| 3 | Strict: no heap after init (`heapless`, fixed arrays, arena allocated at startup). Adapted: `Vec::with_capacity` where the bound is known, bounded channels (`mpsc::sync_channel(N)`, `tokio::sync::mpsc::channel(N)`), size-limited reads (`Read::take`). |
| 4 | ~60 lines per function. |
| 5 | `debug_assert!` checks are compiled out in release, and `assert!` panics: neither is a recovery action. For runtime invariants return `Err` (`ensure!`-style or explicit `if !cond { return Err(...) }`); use `debug_assert!` for extra checks on top. Encode invariants in types (newtypes, enums) and assert only what types cannot express. |
| 6 | Bind at first use, shadow deliberately rather than reuse `mut` variables for new meanings; no `static mut`; minimize `pub`. |
| 7 | Propagate with `?`; no `unwrap()`/`expect()` outside tests and proven-infallible cases (with the proof as the `expect` message). `let _ = f();` only with a reason. `#[must_use]` on your functions whose result matters. |
| 8 | `macro_rules!` kept simple and expanding to a full item, expression, or statement; procedural macros only from established crates. `#[cfg(...)]` and Cargo features each multiply build variants: few and justified. |
| 9 | Strict: no raw pointers or `unsafe` without a `// SAFETY:` justification; no `&&&T` chains. Prefer `enum` + `match` and generics over `dyn Trait` and `fn` pointers when the set of targets is closed. |
| 10 | `cargo clippy --all-targets -- -D warnings -W clippy::pedantic` (Strict also `clippy::nursery`, `clippy::unwrap_used`, `clippy::indexing_slicing`); `#[allow(...)]` only at the narrowest item with a reason. |

## Other languages

Map each rule to the property it protects (see `SKILL.md`): find the language's recursion and loop-bound constructs, its unbounded collections, its way of ignoring results or errors, its metaprogramming and dynamic dispatch, and its strictest compiler and linter settings. State the mapping you used in the review or final report.

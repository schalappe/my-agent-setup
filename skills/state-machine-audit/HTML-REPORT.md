# HTML Report Format

The report is a **verification ledger**: a quiet, dark, night-blue audit document. Patinated gold is the verification seal. A guilloché rosette (the banknote security pattern) sits in the header. Severity colours run through the page. Each finding's centrepiece is its counterexample, printed like a till receipt.

## Start from the template

Copy [report-template.html](report-template.html) to `<tmpdir>/state-machine-audit-<timestamp>/report.html`, beside `specs/`. Replace every `{{placeholder}}` and repeat the marked blocks, then delete the template comment at the top of `<body>`.

The template already carries the whole design system: tokens, type, layout, the Mermaid dark theme, and the rosette script. Write content into its classes and leave its `<style>` as it is. The only scripts are the Mermaid ESM import and the inline rosette script. Fonts come from Google Fonts: Anybody for headings, Atkinson Hyperlegible for text, JetBrains Mono for code, traces and paths.

## Page order

1. **Cover**: the verification mode in the seal line (`TLC model-checked (tla2tools x.y)` or `Analytical trace — TLC not run`), repo, HEAD, date. Then a one-line title naming the count and scope, and a two-to-three sentence lede.
2. **Ledger**: one segment per finding, F1…Fn, coloured by severity (`g` High/Critical, `m` Medium, `l` Low). Mark `data-tlc` when TLC produced its counterexample. The legend counts each severity and the explicit/implicit machines.
3. **Verdict**: two panels, conclusion first. The gold-ruled panel names the machine to make explicit first and why (invariant risk × blast radius), linking its findings. The second panel lists what the defects mean for the app's users, one concrete case per line.
4. **Severity sections**: one `.band` heading per non-empty level, followed by its finding cards in severity order.
5. **Low findings** without a trace as compact `.low` cards.
6. **Test gaps**: reachable states or transitions with no test.
7. **Inventory**: every machine, with kind badge, state variables, mutation sites, concurrency exposure and check status, linking to its findings.

## Finding card

Each `<article class="finding" data-sev="g|m|l">` carries, in this order:

- **Tags**: severity, category (`Contradictory reachable state` | `Illegal transition / missing guard` | `Stuck state / deadlock` | `Concurrency / interleaving race` | `Unhandled state / test gap`), and evidence tier (`Verified bug` | `Unenforced invariant` | `Test gap`).
- **Title**: the defect stated as what happens. The machine's glossary name goes underneath.
- **Counterexample tape**: one `<li>` per trace step with the exact variable values (`Init → Action → … → violation`). The last step is `li.bad` for an invariant violation or `li.stuck` for a deadlock. Use an analytical trace when TLC did not run, and say so in the tape label.
- **Why it matters / Fix**: one or two sentences each. Impact on a user, data, or money. The fix makes the machine explicit and enforces the invariant once, at the seam every writer passes.
- **Visual**: pick the pattern below that exposes the defect fastest.
- **Evidence**: `file:line` list, each line saying what that code does.
- **`<details>`**: the TLA+ action and invariant that matter, plus the exact TLC command.

## Visual patterns

Mix them across the report; each finding gets the one that fits.

- **State graph** (Mermaid `flowchart` or `stateDiagram-v2`) for illegal transitions, missing guards and stuck states. Guarded transitions are solid edges and unguarded paths are dotted (`-.label.->`). Mark states with the two classDefs already in the template: `bad` (coral) for a contradictory state, `stuck` (amber) for a state with no exit.
- **Interleaving timeline** (Mermaid `sequenceDiagram`) for races. Show both actors reading the same state, both passing the guard, both committing, and end with a `Note` stating the broken invariant.
- **State matrix** (`.matrix`) for implicit machines built from flags or nullable fields. It is a grid of combinations × writers, with each cell tagged `ok` (unreachable or legal), `bad` (reachable bug) or `race` (reachable under concurrency).
- **Figure + note** (`.duo`): the diagram, with a `.note` underneath holding an exit table ("who can unblock?") or `.doors` (two entry points to one transition, guarded vs unguarded).

Keep diagrams under about 340px tall.

## Style rules

- **Restraint is the register.** Colour does semantic work only: coral/amber/slate for severity, gold for the seal and the first recommendation, and soft red/amber tints for violations in the tape and matrix.
- **One title size per level.** The cover title, section headings and card titles keep the template's sizes. Emphasis comes from weight and the gold accent.
- **Monospace** for code, paths, variable values and traces only.
- **Language**: plain words, short sentences, no hedging. Every claim ties back to a `file:line` or a trace step. If a defect needs a paragraph to be understood, redraw its visual or tighten its trace.

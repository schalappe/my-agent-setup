# HTML Report Format

The review is an **architect's plan**: a quiet, dark, night-blue document. Ice-blue ink marks the deep modules and seams. A faint blueprint grid runs under the header. Recommendation strength sets the colours. Each candidate's centrepiece is a pair of before/after plates.

## Start from the template

Copy [report-template.html](report-template.html) to `<tmpdir>/architecture-review-<timestamp>.html`. Replace every `{{placeholder}}` and repeat the marked blocks, then delete the template comment at the top of `<body>`.

The template already carries the whole design system: tokens, type, layout, the blueprint grid, the plate patterns and the Mermaid dark theme. Write content into its classes and leave its `<style>` as it is. The only script is the Mermaid ESM import; the report is otherwise static. Fonts come from Google Fonts: Anybody for headings, Atkinson Hyperlegible for text, JetBrains Mono for paths and dimensions.

## Page order

1. **Cover**: repo, HEAD, date. Then a one-line title naming the count and area, and a two-to-three sentence lede.
2. **Strength strip**: one segment per candidate, C1…Cn, strongest first. Use class `st` for Strong, `we` for Worth exploring and `sp` for Speculative. Set `flex-grow` from 1 to 3 to show relative leverage.
3. **Verdict, first**: the ice-ruled panel holds the **top recommendation**: which candidate to tackle first, one sentence on why, and a link to its card. The second panel holds the legend: module, deep module, seam, leakage.
4. **Strength sections**: one `.band` heading per non-empty strength, followed by its candidate cards.
5. **Footer**: scope explored, hot spots used, ADRs respected.

## Candidate card

Each `<article class="finding" data-str="st|we|sp">` carries, in this order:

- **Tags**: strength, plus the dependency category (`in-process`, `local-substitutable`, `ports & adapters`, `mock`).
- **Title**: names the deepening (e.g. "Deepen the Order intake module"). The modules involved go underneath.
- **Before / After plates**: the centrepiece, two `.plate`s side by side, labelled `Before · shallow` and `After · deep`. Close each plate with a `.dim` line (e.g. `3 modules · 9 call sites` → `1 interface · 1 seam`).
- **Problem / Solution**: one sentence each.
- **Wins**: chips of six words or fewer, each naming the gain in glossary terms. Lead with `<b>locality</b>` or `<b>leverage</b>` when that is the gain.
- **ADR callout** (`.adr`, only when the candidate contradicts an ADR): one line, *"contradicts ADR-0007, but worth reopening because…"*.
- **Files**: monospaced list of the modules involved.

Prose stays sparse. If a plate needs a paragraph to be understood, redraw the plate.

## Plate patterns

Pick the pattern that shows this candidate's shallowness and its deepening, and vary them across the report.

**Mass diagram** (interface as wide as implementation). Two bars per state, sized in px through inline `height`. Before: the interface bar is nearly as tall as the implementation bar. After: a short interface bar over a tall implementation bar. The template's first card shows it.

**Cross-section** (layered shallowness): one band per module a call passes through, collapsing into one thick deep band.

```html
<div class="xsec"><div>OrderHandler</div><div>OrderValidator</div><div class="leak">OrderRepo leaks pricing</div></div>
<div class="xsec"><div class="deep">Order intake module</div></div>
```

**Call-graph collapse**: nested call boxes before; after, one `.calls.deep` box with the now-internal calls faded inside. Add `<div class="seam"></div>` to draw a seam.

```html
<div class="calls"><span class="mod-label">OrderHandler</span>
  <div class="calls">OrderValidator <div class="calls">OrderRepo</div></div>
</div>
<div class="calls deep"><span class="mod-label">Order intake</span>
  <div class="calls">validate</div><div class="calls">persist</div>
</div>
```

**Mermaid graph** (dependencies, call flow, round-trips): put a `<pre class="mermaid">` inside the plate. Mark leakage edges and nodes with the `leak` classDef and the deep module with `deep`. A `sequenceDiagram` works for "before: 6 round-trips; after: 1".

```text
flowchart LR
  A["OrderHandler"] --> B["OrderValidator"]
  B --> C["OrderRepo"]
  C -.leak.-> D["PricingClient"]
  classDef leak stroke:#e07a63,stroke-width:2px,color:#f6d3ca;
  classDef deep fill:#13243f,stroke:#7fb2e6,stroke-width:2.5px;
  class C,D leak
```

Keep plates under about 300px tall so before and after sit side by side.

## Style rules

- **Restraint is the register.** Ice blue does semantic work only: deep modules, seams, dimensions, the top recommendation and Strong. Amber is for Worth exploring and ADR callouts, slate for Speculative, and coral for leakage.
- **One title size per level.** Keep the template's sizes. Emphasis comes from weight and the ice accent.
- **Monospace** for paths, file names and dimension lines only.

## Tone

Plain English, concise, but the architectural nouns and verbs come straight from the `/codebase-design` skill. Concision is not an excuse to drift.

**Use exactly:** module, interface, implementation, depth, deep, shallow, seam, adapter, leverage, locality.

**Never substitute:** component, service, unit (for module) · API, signature (for interface) · boundary (for seam) · layer, wrapper (for module, when you mean module).

**Phrasings that fit the style:**

- "Order intake module is shallow: interface nearly matches the implementation."
- "Pricing leaks across the seam."
- "Deepen: one interface, one place to test."
- "Two adapters justify the seam: HTTP in prod, in-memory in tests."

**Wins chips** name the gain in glossary terms: *"locality: bugs concentrate in one module"*, *"leverage: one interface, N call sites"*, *"interface shrinks; implementation absorbs the wrappers"*. Don't write *"easier to maintain"* or *"cleaner code"*, because those terms aren't in the glossary and don't earn their place.

No hedging, no throat-clearing, no "it's worth noting that…". If a sentence could be a chip, make it a chip. If a chip could be cut, cut it. If a term isn't in the `/codebase-design` glossary, reach for one that is before inventing a new one.

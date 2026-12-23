# Figures (charts) in articles

Ten MDX components draw charts at build time: static SVG, no JavaScript, one palette, captions in both
languages, the numbers always available as a table. Use them where a picture says something the
text and the tables do not say at a glance. The content check (`npm run content:check`) refuses a
figure that is wrong or empty, with the reason.

The contract lives in `web/src/lib/content/figures/spec.ts` (props, limits, units) and
`figures/data.ts` (what each entity figure reads); the drawing code is in `web/src/components/charts/`.

## Syntax rules (all figures)

- One figure per line, with a blank line before and after. Never inside a paragraph or a list.
- Props are plain strings in double quotes: `models="a,b"`. No `{expressions}`, numbers, JSON or
  extra props: an unknown prop is an error that lists the allowed ones.
- Ids are entity ids (`content/entities/models/<id>.json`, `.../companies/<id>.json`), comma-separated.
- `caption` (optional on entity figures, required on data figures): 10 to 220 characters, plain text,
  says what is measured, in which unit, and (for prices) as of when. It states no conclusion the text
  does not support; it is scanned by the quality gate like prose (claims, prices).
- The Turkish post carries the same figures, same ids, same numbers; its captions are in Turkish.
  Without a `caption` the default comes from the dictionary in the page's language.

## Entity figures: numbers from the entity files

The figure reads the data at build time, so it can never disagree with the entity files. An unknown
id, a model without the needed field, or a figure that would show a single value or no variation
fails the check.

| Component | Shows | Needs | Limits |
| --- | --- | --- | --- |
| `PriceBars` | current input and output price per 1M tokens, bars | `pricing` | 2 to 10 models |
| `PriceHistory` | price over time, step lines (more than 2 models: small panels) | a recorded price change | 1 to 6 models |
| `PriceRanges` | one row per company, a dot per current priced model | a current priced model per company | 2 to 10 companies |
| `ContextScale` | context windows, bars to scale | `contextWindowTokens`, not all equal | 2 to 10 models |
| `ReleaseTimeline` | release dates on a vertical time axis | `releaseDate` | 2 to 40 releases |
| `LifespanBars` | release to retirement per model, today marked | `releaseDate` (+ `retirementDate` if retired) | 2 to 30 models |
| `ModalityMatrix` | which inputs each model takes (a table of dots) | inputs that differ | 2 to 10 models |

```mdx
<PriceBars models="gpt-6-3-astra,claude-opus-5-6,gemini-4-carbon" />
```
Optional: `measure="both|input|output"` (default both), `sort="desc|asc|none"` (default desc by input
price; `none` keeps your order, e.g. a ranking you already explained), `caption`.

```mdx
<PriceHistory models="gpt-4o,o3,gpt-5-6-sol" />
```
Optional: `measure="input|output"` (default input; use output when only the output price changed), `caption`.
Two models share one chart (blue and orange lines with a legend); three to six become small panels
on one price scale.

```mdx
<PriceRanges companies="openai,anthropic,google" />
```
Optional: `measure="input|output"`, `caption`. A log scale is used automatically when prices span
more than 25×, and the caption says so.

```mdx
<ContextScale models="gpt-6-3-astra,grok-4-7,claude-haiku-4-5,phi-4" />
```
Optional: `sort="desc|asc|none"` (none: e.g. chronological), `caption`.

```mdx
<ReleaseTimeline company="openai" from="2025" />
<ReleaseTimeline companies="google,openai" from="2026" />
<ReleaseTimeline models="gpt-4,gpt-4-turbo,gpt-4o,gpt-5" />
```
Exactly one of `company`, `companies` (two), `models`. Optional `from`, `to` (years), `caption`.

```mdx
<LifespanBars company="openai" from="2024" />
```
Exactly one of `company`, `models`. Optional `from`, `caption`.

```mdx
<ModalityMatrix models="gpt-6-3-astra,claude-opus-5-6,gemini-4-carbon" />
```

## Data figures: numbers you publish in a table

For numbers that are not in the entity files (benchmark scores, plan prices, computed costs). The
numbers live in an ordinary Markdown table that the figure wraps: readers see the table under the
chart, verifiers and the gate check it like any table (prices of tracked models are compared with
the entity files). Required: `caption`, `unit`, `source`.

- `source`: the URL of the page the numbers come from, exactly as listed in the frontmatter
  `sources` (several URLs separated by spaces when the table is compiled from several pages).
- `unit`: `usd-per-mtok`, `usd`, `percent`, `score`, `tokens`, `count`, `ratio`, `seconds`.
- First column: labels (dates for `LineChart`). Then value columns; the header names each series.
- One number per cell, written the post's way: English `$2.50`, `1,250`, `45.2%`, `8×`; Turkish
  `2,50 $`, `1.250`, `%45,2`, `8×`. A sign that contradicts the unit (`%` with `unit="usd"`) is an error.
  The chart keeps the precision you wrote.

```mdx
<BarChart caption="Score on SWE-bench Verified as reported on each vendor's model page, December 2026." unit="percent" source="https://example.com/model-a https://example.com/model-b">

| Model | Score |
| --- | ---: |
| Model A | 71.2% |
| Model B | 64.0% |

</BarChart>
```
`BarChart`: 2 to 15 rows, 1 or 2 value columns (2: grouped bars, grey then black), values 0 or more,
every cell filled. Optional `sort="desc|asc|none"` (default desc), `reference="2.5"` with
`referenceLabel="Average"` (a vertical rule).

```mdx
<RangeChart caption="Input price per million tokens up to and above 200,000 prompt tokens." unit="usd-per-mtok" source="https://example.com/pricing">

| Model | Up to 200K | Above 200K |
| --- | ---: | ---: |
| Model A | $3 | $6 |
| Model B | $1.25 | $2.50 |

</RangeChart>
```
`RangeChart`: exactly 2 value columns (low, high), 2 to 15 rows. Optional `scale="log"` (values above zero).

```mdx
<LineChart caption="Monthly API requests reported by the vendor, in billions." unit="count" source="https://example.com/report" step="false">

| Month | Requests |
| --- | ---: |
| January 2026 | 12 |
| April 2026 | 18 |
| July 2026 | 27 |

</LineChart>
```
`LineChart`: first column dates (`13 June 2025`, `June 2025`, `2025`, Turkish `13 Haziran 2025`,
oldest first), 1 or 2 value columns, 2 to 60 rows, an empty cell (`—`) leaves a gap. `step="true"` for
values that hold until they change (prices).

## Which chart

- Compare a few models' prices: `PriceBars`. A company's spread or many labs at once: `PriceRanges`.
- A price that changed: `PriceHistory` (only models with a recorded change).
- How much bigger one context window is: `ContextScale`.
- Cadence of releases: `ReleaseTimeline`; how long models lasted: `LifespanBars`.
- Which inputs: `ModalityMatrix`, only when the models differ.
- Anything else with a source and a number: `BarChart` (categories), `RangeChart` (low/high pairs),
  `LineChart` (over time).

## Do and don't

- Do put the figure next to the paragraph it supports, at most about one per `##` section.
- Do keep the text: a figure adds to the prose and tables, it never replaces a sentence that states
  the key number.
- Don't chart one value, or values that are all the same; write a sentence (the gate refuses it).
- Don't exceed the limits by splitting arbitrarily: choose the models the point is about.
- Don't write SVG, images or HTML; nothing but these components draws a chart.
- Don't restate the chart in the caption as a verdict ("X is the best value"); comparisons on this
  site declare no winner.

## What readers get

Each figure is a `<figure>`: the drawing is one `role="img"` element with a title and a description
that states the extremes, a `<figcaption>`, and the numbers as a table (a "Data" block under entity
figures, the author's own table under data figures). Colours: black ink for one series; grey and
black for input and output; blue and orange (validated for colour-blind readers) only for two
overlaid series, always with a legend. Text is never coloured. Layout works from 360px up: names wrap
and sit above their bars on narrow screens. In print the "Data" block opens, and every figure except the
two-series ones (which keep their legend) reads the same in black and white.

The same components draw the automatic figures of compare pages, model pages, company pages and the
pricing page (`web/src/components/charts/page-figures.tsx`).

import type { ReactNode } from "react";
import type {
  ContextScaleData,
  LifespanData,
  ModalityData,
  PriceBarsData,
  PriceHistoryData,
  PriceRangesData,
  TimelineData,
} from "@/lib/content/figures/data";
import type { ParsedDataTable, Unit } from "@/lib/content/figures/spec";
import type { Model } from "@/lib/content/schemas";
import { MODALITIES } from "@/lib/content/schemas";
import { formatDateMedium, formatDateShort, getDictionary, type Lang } from "@/lib/i18n";
import { Bars } from "./Bars";
import { ChartFigure, type LegendItem } from "./Figure";
import { dateMedium, dateTick, tokens, unitFormat, unitTick, usd, usdTick } from "./format";
import { monthsBetween, niceTicks } from "./geometry";
import { Lines } from "./Lines";
import { INK, MEASURE, SERIES } from "./palette";
import { rangeScaleOf, Ranges } from "./Ranges";
import { Spans } from "./Spans";
import { Timeline } from "./Timeline";

/**
 * Figures: data (entity data resolved by lib/content/figures/data.ts, or an author table parsed by
 * lib/content/figures/spec.ts) turned into a captioned, described chart with its data table. Used
 * by the MDX components (mdx-components.tsx) and directly by the page views.
 */

type Base = { lang: Lang; caption?: string };

const listNames = (lang: Lang, names: string[]) =>
  new Intl.ListFormat(lang === "en" ? "en-US" : "tr-TR", { style: "long", type: "conjunction" }).format(names);

function ranked(lang: Lang, items: { name: string; value: number }[], format: (v: number) => string) {
  const t = getDictionary(lang).charts;
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const hi = sorted[0]!;
  const lo = sorted.at(-1)!;
  return t.desc.ranked(items.length, `${hi.name} ${format(hi.value)}`, `${lo.name} ${format(lo.value)}`);
}

/* -------------------------------------------------------------------------- */
/* Prices                                                                     */
/* -------------------------------------------------------------------------- */

export function PriceBarsFigure({ lang, data, caption }: Base & { data: PriceBarsData }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const f = usd(lang);
  const both = data.measure === "both";
  const pick = (r: PriceBarsData["rows"][number]) => (both ? [r.input, r.output] : [data.measure === "input" ? r.input : r.output]);
  const legend: LegendItem[] = both
    ? [
        { label: c.input, color: MEASURE.input },
        { label: c.output, color: MEASURE.output },
      ]
    : [];
  return (
    <ChartFigure
      kind="price-bars"
      title={c.priceBars.title}
      description={ranked(lang, data.rows.map((r) => ({ name: r.model.name, value: data.measure === "output" ? r.output : r.input })), f)}
      caption={`${caption ?? c.priceBars.caption(data.measure)} ${c.recorded(formatDateMedium(lang, data.asOf))}`}
      legend={legend}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "m", label: c.model },
          { key: "i", label: t.pricingTable.input, numeric: true },
          { key: "o", label: t.pricingTable.output, numeric: true },
        ],
        rows: data.rows.map((r) => ({ m: r.model.name, i: f(r.input), o: f(r.output) })),
      }}
    >
      <Bars
        rows={data.rows.map((r) => ({ key: r.model.id, label: r.model.name, values: pick(r) }))}
        colors={both ? [MEASURE.input, MEASURE.output] : [INK]}
        format={f}
      />
    </ChartFigure>
  );
}

export function PriceHistoryFigure({ lang, data, caption }: Base & { data: PriceHistoryData }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const f = usd(lang);
  const measure = data.measure;
  const names = data.series.map((s) => s.model.name);
  const yMax = Math.max(...data.series.flatMap((s) => s.points.map((p) => p[measure])));
  const toSeries = (s: PriceHistoryData["series"][number], color: string) => ({
    key: s.model.id,
    color,
    points: s.points.map((p) => ({ date: p.date, value: p[measure] })),
    end: s.end,
  });
  const common = { step: true, format: f, formatTick: usdTick(lang), formatDate: dateTick(lang) };
  const multiples = data.series.length > 2;
  const legend: LegendItem[] =
    data.series.length === 2 ? data.series.map((s, i) => ({ label: s.model.name, color: SERIES[i]!, shape: "line" as const })) : [];
  const description = data.series
    .map((s) => c.desc.history(s.model.name, f(s.points[0]![measure]), f(s.points.at(-1)![measure]), s.points.length - 1))
    .join(" ");
  return (
    <ChartFigure
      kind="price-history"
      title={c.priceHistory.title(listNames(lang, names))}
      description={description}
      caption={`${caption ?? c.priceHistory.caption(measure)}${multiples ? ` ${c.priceHistory.shared}` : ""}`}
      legend={legend}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "d", label: c.date },
          { key: "m", label: c.model },
          { key: "i", label: t.pricingTable.input, numeric: true },
          { key: "o", label: t.pricingTable.output, numeric: true },
        ],
        rows: data.series.flatMap((s) => s.points.map((p) => ({ d: formatDateMedium(lang, p.date), m: s.model.name, i: f(p.input), o: f(p.output) }))),
      }}
    >
      {multiples ? (
        <div className="chart-multiples">
          {data.series.map((s) => (
            <div key={s.model.id} className="chart-panel">
              <p className="chart-panel-title">{s.model.name}</p>
              <Lines series={[toSeries(s, INK)]} {...common} xDomain={[s.points[0]!.date, s.end]} yMax={yMax} height={120} />
            </div>
          ))}
        </div>
      ) : (
        <Lines series={data.series.map((s, i) => toSeries(s, data.series.length === 1 ? INK : SERIES[i]!))} {...common} />
      )}
    </ChartFigure>
  );
}

export function PriceRangesFigure({ lang, data, caption, both = false }: Base & { data: PriceRangesData; both?: boolean }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const f = usd(lang);
  type Row = { key: string; label: string; values: number[]; tone?: "low" | "high"; company: string; measure: "input" | "output" };
  const rows: Row[] = data.rows.flatMap((r) => {
    const value = (m: Model, measure: "input" | "output") => (measure === "input" ? m.pricing!.inputPerMTok : m.pricing!.outputPerMTok);
    const measures: ("input" | "output")[] = both ? ["input", "output"] : [data.measure];
    return measures.map((measure) => ({
      key: `${r.company.id}-${measure}`,
      label: both ? c.priceRanges.rowLabel(r.company.name, measure) : r.company.name,
      values: r.models.map((m) => value(m.model, measure)),
      tone: both ? (measure === "input" ? ("low" as const) : ("high" as const)) : undefined,
      company: r.company.name,
      measure,
    }));
  });
  const scale = rangeScaleOf(rows.flatMap((r) => r.values));
  const base = caption ?? (both ? c.priceRanges.bothCaption : c.priceRanges.caption(data.measure));
  return (
    <ChartFigure
      kind="price-ranges"
      title={c.priceRanges.title}
      description={rows.map((r) => c.desc.range(r.label, r.values.length, f(Math.min(...r.values)), f(Math.max(...r.values)))).join(" ")}
      caption={`${base}${scale === "log" ? c.logNote : ""}`}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "c", label: c.company },
          { key: "m", label: c.model },
          { key: "i", label: t.pricingTable.input, numeric: true },
          { key: "o", label: t.pricingTable.output, numeric: true },
        ],
        rows: data.rows.flatMap((r) =>
          r.models.map((m) => ({ c: r.company.name, m: m.model.name, i: f(m.model.pricing!.inputPerMTok), o: f(m.model.pricing!.outputPerMTok) })),
        ),
      }}
    >
      <Ranges
        rows={rows.map((r) => ({ key: r.key, label: r.label, points: r.values.map((v) => ({ value: v, tone: r.tone })) }))}
        format={f}
        formatTick={usdTick(lang)}
        scale={scale}
      />
    </ChartFigure>
  );
}

/* -------------------------------------------------------------------------- */
/* Context, modalities                                                        */
/* -------------------------------------------------------------------------- */

export function ContextScaleFigure({ lang, data, caption }: Base & { data: ContextScaleData }) {
  const c = getDictionary(lang).charts;
  const f = tokens(lang);
  return (
    <ChartFigure
      kind="context-scale"
      title={c.contextScale.title}
      description={ranked(lang, data.rows.map((r) => ({ name: r.model.name, value: r.tokens })), f)}
      caption={caption ?? c.contextScale.caption}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "m", label: c.model },
          { key: "t", label: c.tokens, numeric: true },
        ],
        rows: data.rows.map((r) => ({ m: r.model.name, t: f(r.tokens) })),
      }}
    >
      <Bars rows={data.rows.map((r) => ({ key: r.model.id, label: r.model.name, values: [r.tokens] }))} colors={[INK]} format={f} />
    </ChartFigure>
  );
}

export function ModalityMatrixFigure({ lang, data, caption }: Base & { data: ModalityData }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const used = MODALITIES.filter((m) => data.models.some((x) => x.modalities.includes(m)));
  return (
    <figure className="chart not-prose" data-chart="modality-matrix">
      <div className="chart-matrix-scroll" role="region" aria-label={c.modality.title} tabIndex={0}>
        <table className="chart-matrix">
          <caption className="sr-only">{c.modality.title}</caption>
          <thead>
            <tr>
              <th scope="col">{c.model}</th>
              {used.map((m) => (
                <th key={m} scope="col">
                  {t.compare.modality[m]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.models.map((model) => (
              <tr key={model.id}>
                <th scope="row">{model.name}</th>
                {used.map((m) => {
                  const yes = model.modalities.includes(m);
                  return (
                    <td key={m}>
                      <svg width="12" height="12" aria-hidden="true">
                        {yes ? <circle cx="6" cy="6" r="5" fill={INK} /> : <circle cx="6" cy="6" r="4.5" fill="none" stroke={MEASURE.input} />}
                      </svg>
                      <span className="sr-only">{yes ? c.yes : c.no}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption>{caption ?? c.modality.caption}</figcaption>
    </figure>
  );
}

/* -------------------------------------------------------------------------- */
/* Time                                                                       */
/* -------------------------------------------------------------------------- */

export function ReleaseTimelineFigure({ lang, data, caption }: Base & { data: TimelineData }) {
  const c = getDictionary(lang).charts;
  const names = data.companies.map((x) => x.name);
  const colorOf = (companyId: string) => (data.companies.length > 1 ? SERIES[data.companies.findIndex((x) => x.id === companyId)] ?? INK : INK);
  const d = dateMedium(lang);
  return (
    <ChartFigure
      kind="release-timeline"
      title={c.timeline.title(listNames(lang, names))}
      description={c.desc.timeline(data.events.length, `${data.events[0]!.model.name} (${d(data.from)})`, `${data.events.at(-1)!.model.name} (${d(data.to)})`)}
      caption={caption ?? c.timeline.caption(listNames(lang, names))}
      legend={data.companies.length > 1 ? data.companies.map((x, i) => ({ label: x.name, color: SERIES[i]!, shape: "dot" as const })) : []}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "d", label: c.released },
          { key: "m", label: c.model },
          ...(data.companies.length > 1 ? [{ key: "c", label: c.company }] : []),
        ],
        rows: data.events.map((e) => ({ d: d(e.date), m: e.model.name, c: data.companies.find((x) => x.id === e.model.companyId)?.name ?? "" })),
      }}
    >
      <Timeline
        events={data.events.map((e) => ({ key: e.model.id, date: e.date, label: e.model.name, dateLabel: formatDateShort(lang, e.date), dateLabelLong: d(e.date), color: colorOf(e.model.companyId) }))}
        formatTick={dateTick(lang)}
      />
    </ChartFigure>
  );
}

export function LifespanFigure({ lang, data, caption, subject }: Base & { data: LifespanData; subject: string }) {
  const c = getDictionary(lang).charts;
  const d = dateMedium(lang);
  const longest = [...data.rows].sort((a, b) => monthsBetween(b.start, b.end) - monthsBetween(a.start, a.end))[0]!;
  return (
    <ChartFigure
      kind="lifespan"
      title={c.lifespan.title(subject)}
      description={c.desc.lifespan(data.rows.length, `${longest.model.name} (${c.months(monthsBetween(longest.start, longest.end))})`)}
      caption={caption ?? c.lifespan.caption}
      legend={
        data.rows.some((r) => r.kind === "scheduled")
          ? [
              { label: c.released, color: INK },
              { label: c.retirement, color: MEASURE.input },
            ]
          : []
      }
      dataLabel={c.data}
      data={{
        columns: [
          { key: "m", label: c.model },
          { key: "s", label: c.released },
          { key: "e", label: c.retirement },
          { key: "n", label: c.duration, numeric: true },
        ],
        rows: data.rows.map((r) => ({
          m: r.model.name,
          s: d(r.start),
          e: r.kind === "open" ? c.noRetirement : d(r.end),
          n: c.months(monthsBetween(r.start, r.end)),
        })),
      }}
    >
      <Spans
        rows={data.rows.map((r) => ({
          key: r.model.id,
          label: r.model.name,
          start: r.start,
          end: r.end,
          kind: r.kind,
          note: r.kind === "retired" ? c.months(monthsBetween(r.start, r.end)) : undefined,
        }))}
        today={data.today}
        todayLabel={c.today}
        formatDate={dateTick(lang)}
      />
    </ChartFigure>
  );
}

/* -------------------------------------------------------------------------- */
/* Page figures                                                               */
/* -------------------------------------------------------------------------- */

/** One model among its company's current, priced models (model pages): input price, emphasis on the model. */
export function PositionFigure({ lang, model, companyName, siblings }: { lang: Lang; model: Model; companyName: string; siblings: Model[] }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const f = usd(lang);
  const rows = [...siblings].sort((a, b) => b.pricing!.inputPerMTok - a.pricing!.inputPerMTok || a.name.localeCompare(b.name));
  return (
    <ChartFigure
      kind="price-position"
      title={c.position.title(model.name, companyName)}
      description={ranked(lang, rows.map((m) => ({ name: m.name, value: m.pricing!.inputPerMTok })), f)}
      caption={c.position.caption(model.name)}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "m", label: c.model },
          { key: "i", label: t.pricingTable.input, numeric: true },
          { key: "o", label: t.pricingTable.output, numeric: true },
        ],
        rows: rows.map((m) => ({ m: m.name, i: f(m.pricing!.inputPerMTok), o: f(m.pricing!.outputPerMTok) })),
      }}
    >
      <Bars
        rows={rows.map((m) => ({ key: m.id, label: m.name, values: [m.pricing!.inputPerMTok], emphasis: m.id === model.id }))}
        colors={[INK]}
        format={f}
        emphasis
      />
    </ChartFigure>
  );
}

/** A company's current line-up by price (company hubs): input and output per model. */
export function LineupFigure({ lang, companyName, models }: { lang: Lang; companyName: string; models: Model[] }) {
  const t = getDictionary(lang);
  const c = t.charts;
  const f = usd(lang);
  const rows = [...models].sort((a, b) => b.pricing!.inputPerMTok - a.pricing!.inputPerMTok || b.pricing!.outputPerMTok - a.pricing!.outputPerMTok || a.name.localeCompare(b.name));
  return (
    <ChartFigure
      kind="lineup"
      title={c.lineup.title(companyName)}
      description={ranked(lang, rows.map((m) => ({ name: m.name, value: m.pricing!.inputPerMTok })), f)}
      caption={c.lineup.caption}
      legend={[
        { label: c.input, color: MEASURE.input },
        { label: c.output, color: MEASURE.output },
      ]}
      dataLabel={c.data}
      data={{
        columns: [
          { key: "m", label: c.model },
          { key: "i", label: t.pricingTable.input, numeric: true },
          { key: "o", label: t.pricingTable.output, numeric: true },
        ],
        rows: rows.map((m) => ({ m: m.name, i: f(m.pricing!.inputPerMTok), o: f(m.pricing!.outputPerMTok) })),
      }}
    >
      <Bars
        rows={rows.map((m) => ({ key: m.id, label: m.name, values: [m.pricing!.inputPerMTok, m.pricing!.outputPerMTok] }))}
        colors={[MEASURE.input, MEASURE.output]}
        format={f}
      />
    </ChartFigure>
  );
}

/** Pricing page: small multiples, one panel per company, ranked input prices on one shared scale. The data is the page's price table. */
export function PricingOverviewFigure({ lang, groups, dataHref }: { lang: Lang; groups: { name: string; models: Model[] }[]; dataHref: string }) {
  const c = getDictionary(lang).charts;
  const f = usd(lang);
  const all = groups.flatMap((g) => g.models.map((m) => m.pricing!.inputPerMTok));
  const max = niceTicks(0, Math.max(...all), 2).at(-1)!;
  const items = groups.flatMap((g) => g.models.map((m) => ({ name: m.name, value: m.pricing!.inputPerMTok })));
  return (
    <ChartFigure
      kind="pricing-overview"
      title={c.pricingOverview.title}
      description={`${ranked(lang, items, f)} ${groups.map((g) => c.desc.range(g.name, g.models.length, f(Math.min(...g.models.map((m) => m.pricing!.inputPerMTok))), f(Math.max(...g.models.map((m) => m.pricing!.inputPerMTok))))).join(" ")}`}
      caption={c.pricingOverview.caption}
      dataLabel={c.data}
      after={
        <p className="chart-data-link">
          <a href={dataHref}>{c.pricingOverview.dataLink}</a>
        </p>
      }
    >
      {/*
        Two drawings of the same prices, chosen by the figure's width in CSS (container query, no
        script): below 36rem one row per lab (the lab's range of current input prices), so a phone
        gets a short chart; from 36rem the per-model panels. The data table is the page's table.
      */}
      <div className="chart-narrow">
        <Ranges
          rows={groups.map((g) => ({ key: g.name, label: g.name, points: g.models.map((m) => ({ value: m.pricing!.inputPerMTok })) }))}
          format={f}
          formatTick={usdTick(lang)}
          scale={rangeScaleOf(all)}
        />
      </div>
      <div className="chart-wide">
        <div className="chart-multiples chart-multiples--3">
          {groups.map((g) => (
            <div key={g.name} className="chart-panel">
              <p className="chart-panel-title">{g.name}</p>
              <Bars
                rows={[...g.models]
                  .sort((a, b) => b.pricing!.inputPerMTok - a.pricing!.inputPerMTok || a.name.localeCompare(b.name))
                  .map((m) => ({ key: m.id, label: m.name, values: [m.pricing!.inputPerMTok] }))}
                colors={[INK]}
                format={f}
                formatTick={usdTick(lang)}
                values="none"
                max={max}
                compact
              />
            </div>
          ))}
        </div>
      </div>
    </ChartFigure>
  );
}

/* -------------------------------------------------------------------------- */
/* Author data figures                                                         */
/* -------------------------------------------------------------------------- */

export interface DataFigureProps {
  lang: Lang;
  kind: "BarChart" | "RangeChart" | "LineChart";
  table: ParsedDataTable;
  unit: Unit;
  caption: string;
  sources: { href: string; title: string }[];
  /** The author's table, rendered under the chart as its data. */
  children?: ReactNode;
  sort?: "desc" | "asc" | "none";
  reference?: { value: number; label?: string };
  scale?: "linear" | "log";
  step?: boolean;
}

export function DataFigure({ lang, kind, table, unit, caption, sources, children, sort = "desc", reference, scale = "linear", step = false }: DataFigureProps) {
  const c = getDictionary(lang).charts;
  // Each value keeps the precision its cell was written with ("$0.49" stays "$0.49", "$30" stays "$30").
  const precision = new Map(table.series.flatMap((s) => s.values.flatMap((v) => (v ? [[v.value, v.decimals] as const] : []))));
  const f = (v: number) => unitFormat(lang, unit, precision.get(v) ?? (Number.isInteger(v) ? 0 : 2))(v);
  const tick = unitTick(lang, unit);
  const series = table.series;
  const legend: LegendItem[] =
    series.length > 1
      ? kind === "LineChart"
        ? series.map((s, i) => ({ label: s.name, color: SERIES[i]!, shape: "line" as const }))
        : series.map((s, i) => ({ label: s.name, color: i === 0 ? MEASURE.input : MEASURE.output, shape: kind === "RangeChart" ? ("dot" as const) : ("bar" as const) }))
      : [];
  const value = (s: number, r: number) => series[s]!.values[r]?.value ?? 0;
  const order = table.labels.map((_, i) => i);
  if (kind === "BarChart" && sort !== "none") order.sort((a, b) => (sort === "desc" ? value(0, b) - value(0, a) : value(0, a) - value(0, b)));
  const items = table.labels.map((l, i) => ({ name: l, value: value(0, i) }));
  const captionNode = (
    <>
      {caption}
      {kind === "RangeChart" && scale === "log" ? c.logNote : ""} {sources.length > 1 ? c.sources : c.source}{" "}
      {sources.map((s, i) => (
        <span key={s.href}>
          {i > 0 ? "; " : null}
          <a href={s.href} rel="noopener noreferrer">
            {s.title}
          </a>
        </span>
      ))}
      .
    </>
  );
  const body =
    kind === "BarChart" ? (
      <Bars
        rows={order.map((i) => ({ key: String(i), label: table.labels[i]!, values: series.map((_, s) => value(s, i)) }))}
        colors={series.length > 1 ? [MEASURE.input, MEASURE.output] : [INK]}
        format={f}
        reference={reference ? { value: reference.value, label: reference.label ? `${reference.label} ${f(reference.value)}` : f(reference.value) } : undefined}
      />
    ) : kind === "RangeChart" ? (
      <Ranges
        rows={table.labels.map((l, i) => ({
          key: String(i),
          label: l,
          points: [
            { value: value(0, i), tone: "low" as const },
            { value: value(1, i), tone: "high" as const },
          ],
        }))}
        format={f}
        formatTick={tick}
        scale={scale}
      />
    ) : (
      <Lines
        series={series.map((s, i) => ({
          key: String(i),
          color: series.length > 1 ? SERIES[i]! : INK,
          points: table.dates!.map((d, r) => ({ date: d, value: s.values[r]?.value ?? null })),
        }))}
        step={step}
        format={f}
        formatTick={tick}
        formatDate={dateTick(lang)}
      />
    );
  return (
    <ChartFigure
      kind={`data-${kind === "BarChart" ? "bar" : kind === "RangeChart" ? "range" : "line"}`}
      title={caption}
      description={kind === "LineChart" ? series.map((s) => `${s.name}: ${f(s.values.find(Boolean)!.value)} → ${f([...s.values].reverse().find(Boolean)!.value)}.`).join(" ") : ranked(lang, items, f)}
      caption={captionNode}
      legend={legend}
      dataLabel={c.data}
      after={<div className="chart-source-table">{children}</div>}
    >
      {body}
    </ChartFigure>
  );
}

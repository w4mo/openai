import "server-only";
import type { ReactNode } from "react";
import type { Company, Model } from "@/lib/content";
import {
  currentPriced,
  resolveContextScale,
  resolveModalityMatrix,
  resolvePriceBars,
  resolvePriceHistory,
  resolvePriceRanges,
  resolveReleaseTimeline,
  pricePoints,
  type TimelineData,
} from "@/lib/content/figures/data";
import { LIMITS } from "@/lib/content/figures/spec";
import type { Lang } from "@/lib/i18n";
import { figureEntities } from "./context";
import {
  ContextScaleFigure,
  LineupFigure,
  ModalityMatrixFigure,
  PositionFigure,
  PriceBarsFigure,
  PriceHistoryFigure,
  PriceRangesFigure,
  PricingOverviewFigure,
  ReleaseTimelineFigure,
} from "./figures";

/**
 * Automatic figures of the data pages, from entity data. Each figure is drawn only when it adds
 * something at a glance: the same resolvers as the MDX figures refuse a single bar, identical
 * values or a missing field, and a refused figure is simply left out of the page.
 */

/** The latest window of releases that fits a timeline (oldest years dropped first). */
function fittingTimeline(ids: { company?: string; companies?: string[]; models?: string[] }, cap = 30): TimelineData | null {
  const ctx = figureEntities();
  const years = ctx.models.flatMap((m) => (m.releaseDate ? [Number(m.releaseDate.slice(0, 4))] : [])).sort();
  for (let from = years[0] ?? 2000; from <= (years.at(-1) ?? 2000); from++) {
    const r = resolveReleaseTimeline({ ...ids, from: from === years[0] ? undefined : String(from) }, ctx);
    if (r.ok && r.data.events.length <= cap) return r.data;
    if (!r.ok && !r.errors.some((e) => e.includes(`takes at most ${LIMITS.timelineEvents}`))) return null;
  }
  return null;
}

/** Models that have a recorded price change (input or output). */
const hasPriceChange = (m: Model) => pricePoints(m).length >= 2;

/** Compare page, two models: prices, context, inputs, release dates, price history. */
export function compareModelsFigures(lang: Lang, models: Model[]): ReactNode {
  const ctx = figureEntities();
  const ids = models.map((m) => m.id);
  const bars = resolvePriceBars({ models: ids, measure: "both", sort: "none" }, ctx);
  const context = resolveContextScale({ models: ids, sort: "none" }, ctx);
  // Two windows within 10% of each other read as "the same" at a glance: the specs table says it better.
  const contextOk = context.ok && Math.max(...context.data.rows.map((r) => r.tokens)) >= 1.1 * Math.min(...context.data.rows.map((r) => r.tokens));
  const modality = resolveModalityMatrix({ models: ids }, ctx);
  const timeline = resolveReleaseTimeline({ models: ids }, ctx);
  const changed = models.filter(hasPriceChange);
  const measure = changed.every((m) => new Set(pricePoints(m).map((p) => p.input)).size > 1) ? "input" : "output";
  const history = changed.length > 0 ? resolvePriceHistory({ models: changed.map((m) => m.id), measure }, ctx) : null;
  const figures = [
    bars.ok ? <PriceBarsFigure key="bars" lang={lang} data={bars.data} /> : null,
    history?.ok ? <PriceHistoryFigure key="history" lang={lang} data={history.data} /> : null,
    context.ok && contextOk ? <ContextScaleFigure key="context" lang={lang} data={context.data} /> : null,
    modality.ok ? <ModalityMatrixFigure key="modality" lang={lang} data={modality.data} /> : null,
    timeline.ok ? <ReleaseTimelineFigure key="timeline" lang={lang} data={timeline.data} /> : null,
  ].filter(Boolean);
  return figures.length > 0 ? <>{figures}</> : null;
}

/** Compare page, two companies: price ranges of the current line-ups, release timelines. */
export function compareCompaniesFigures(lang: Lang, companies: Company[]): ReactNode {
  const ctx = figureEntities();
  const ids = companies.map((c) => c.id);
  const ranges = resolvePriceRanges({ companies: ids, measure: "input" }, ctx);
  const rangesOk = ranges.ok && ranges.data.rows.some((r) => r.models.length > 1);
  const timeline = fittingTimeline({ companies: ids });
  const figures = [
    ranges.ok && rangesOk ? <PriceRangesFigure key="ranges" lang={lang} data={ranges.data} both /> : null,
    timeline ? <ReleaseTimelineFigure key="timeline" lang={lang} data={timeline} /> : null,
  ].filter(Boolean);
  return figures.length > 0 ? <>{figures}</> : null;
}

/** Model page: the price history step chart, when the price ever changed. */
export function modelHistoryFigure(lang: Lang, model: Model): ReactNode {
  if (!hasPriceChange(model)) return null;
  const ctx = figureEntities();
  const points = pricePoints(model);
  const measure = new Set(points.map((p) => p.input)).size > 1 ? "input" : "output";
  const r = resolvePriceHistory({ models: [model.id], measure }, ctx);
  return r.ok ? <PriceHistoryFigure lang={lang} data={r.data} /> : null;
}

/** Model page: where a current model's input price sits among its company's current, priced models. */
export function modelPositionFigure(lang: Lang, model: Model, companyName: string): ReactNode {
  if (model.status !== "current" || !model.pricing) return null;
  const siblings = currentPriced(figureEntities().models, model.companyId);
  const prices = new Set(siblings.map((m) => m.pricing!.inputPerMTok));
  if (siblings.length < 3 || prices.size < 2) return null;
  return <PositionFigure lang={lang} model={model} companyName={companyName} siblings={siblings} />;
}

/** Company hub: current line-up by price, and the release timeline. */
export function companyFigures(lang: Lang, company: Company): ReactNode {
  const lineup = currentPriced(figureEntities().models, company.id);
  const prices = new Set(lineup.map((m) => m.pricing!.inputPerMTok));
  const timeline = fittingTimeline({ company: company.id });
  const figures = [
    lineup.length >= 2 && prices.size >= 2 ? <LineupFigure key="lineup" lang={lang} companyName={company.name} models={lineup} /> : null,
    timeline ? <ReleaseTimelineFigure key="timeline" lang={lang} data={timeline} /> : null,
  ].filter(Boolean);
  return figures.length > 0 ? <>{figures}</> : null;
}

/** Pricing page: current input prices, one small panel per company (company order as on the page). */
export function pricingFigure(lang: Lang, companies: Company[], dataHref: string): ReactNode {
  const models = figureEntities().models;
  const groups = companies
    .map((c) => ({ name: c.name, models: currentPriced(models, c.id) }))
    .filter((g) => g.models.length > 0);
  if (groups.reduce((n, g) => n + g.models.length, 0) < 2) return null;
  return <PricingOverviewFigure lang={lang} groups={groups} dataHref={dataHref} />;
}

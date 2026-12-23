/**
 * What each entity figure shows, derived from the entity files. Pure and deterministic (the
 * reference date `today` is passed in). The content check calls the same resolvers the renderer
 * uses, so a figure that passes the check is exactly the figure that renders, and a figure that
 * would be empty, a single bar or show no variation fails the check with a message instead.
 */
import type { Company, Model } from "../schemas";
import {
  isDataFigure,
  parseDataTable,
  parseFigureProps,
  sameSourceUrl,
  type FigureProps,
  type FigureUse,
  type ParsedDataTable,
  LIMITS,
} from "./spec";

export interface EntityContext {
  modelById: ReadonlyMap<string, Model>;
  companyById: ReadonlyMap<string, Company>;
  /** All models (for company-wide figures). */
  models: readonly Model[];
  /** Reference date (YYYY-MM-DD) for open-ended spans. */
  today: string;
}

type Result<T> = { ok: true; data: T } | { ok: false; errors: string[] };

/* -------------------------------------------------------------------------- */
/* Prices                                                                     */
/* -------------------------------------------------------------------------- */

export interface PricePoint {
  date: string;
  input: number;
  output: number;
}

const day = (iso: string) => iso.slice(0, 10);

/**
 * A model's recorded price points, oldest first: its `priceHistory`, then its current `pricing`
 * when that is newer and different. Consecutive identical prices are merged into the first.
 */
export function pricePoints(m: Pick<Model, "priceHistory" | "pricing">): PricePoint[] {
  const points: PricePoint[] = m.priceHistory.map((h) => ({ date: day(h.date), input: h.inputPerMTok, output: h.outputPerMTok }));
  const p = m.pricing;
  if (p) {
    const last = points.at(-1);
    if (!last || last.input !== p.inputPerMTok || last.output !== p.outputPerMTok) {
      if (!last || day(p.asOf) > last.date) points.push({ date: day(p.asOf), input: p.inputPerMTok, output: p.outputPerMTok });
    }
  }
  return points.filter((pt, i) => i === 0 || pt.input !== points[i - 1]!.input || pt.output !== points[i - 1]!.output);
}

/** Where a model's price line ends: its retirement for a retired model, else the newest of its price check and `today`. */
export function priceLineEnd(m: Pick<Model, "status" | "retirementDate" | "pricing" | "priceHistory">, today: string): string {
  const points = pricePoints(m);
  const last = points.at(-1)?.date ?? today;
  if (m.status === "retired") return m.retirementDate && day(m.retirementDate) > last ? day(m.retirementDate) : last;
  const asOf = m.pricing ? day(m.pricing.asOf) : last;
  return [last, asOf, today].sort().at(-1)!;
}

export type Measure = "input" | "output";
const valueOf = (p: PricePoint, measure: Measure) => (measure === "input" ? p.input : p.output);

export interface PriceBarsData {
  rows: { model: Model; input: number; output: number }[];
  measure: "both" | Measure;
  asOf: string;
}

export function resolvePriceBars(props: FigureProps<"PriceBars">, ctx: EntityContext): Result<PriceBarsData> {
  const errors: string[] = [];
  const rows: PriceBarsData["rows"] = [];
  for (const id of props.models) {
    const m = ctx.modelById.get(id);
    if (!m) errors.push(`unknown model \`${id}\``);
    else if (!m.pricing) errors.push(`model \`${id}\` has no current price (\`pricing\`) to chart`);
    else rows.push({ model: m, input: m.pricing.inputPerMTok, output: m.pricing.outputPerMTok });
  }
  if (errors.length) return { ok: false, errors };
  const values = rows.flatMap((r) => (props.measure === "both" ? [r.input, r.output] : [r[props.measure]]));
  if (values.every((v) => v === values[0])) return { ok: false, errors: ["every model has the same price; state it in a sentence instead of a chart"] };
  if (props.sort !== "none") {
    const key = (r: PriceBarsData["rows"][number]) => (props.measure === "output" ? r.output : r.input);
    rows.sort((a, b) => (props.sort === "desc" ? key(b) - key(a) || b.output - a.output : key(a) - key(b) || a.output - b.output));
  }
  const asOf = rows.map((r) => r.model.pricing!.asOf.slice(0, 10)).sort().at(-1)!;
  return { ok: true, data: { rows, measure: props.measure, asOf } };
}

export interface PriceHistoryData {
  series: { model: Model; points: PricePoint[]; end: string }[];
  measure: Measure;
}

export function resolvePriceHistory(props: FigureProps<"PriceHistory">, ctx: EntityContext): Result<PriceHistoryData> {
  const errors: string[] = [];
  const series: PriceHistoryData["series"] = [];
  for (const id of props.models) {
    const m = ctx.modelById.get(id);
    if (!m) {
      errors.push(`unknown model \`${id}\``);
      continue;
    }
    const points = pricePoints(m);
    const distinct = new Set(points.map((p) => valueOf(p, props.measure)));
    if (points.length < 2 || distinct.size < 2) {
      errors.push(
        `model \`${id}\` has no recorded ${props.measure} price change (needs at least 2 different prices in \`priceHistory\`/\`pricing\`, has ${points.length} price point${points.length === 1 ? "" : "s"})` +
          (props.measure === "input" && new Set(points.map((p) => p.output)).size > 1 ? '; its output price changed: use measure="output"' : ""),
      );
      continue;
    }
    series.push({ model: m, points, end: priceLineEnd(m, ctx.today) });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, data: { series, measure: props.measure } };
}

export interface PriceRangesData {
  rows: { company: Company; models: { model: Model; value: number }[] }[];
  measure: Measure;
}

/** Current, priced models of a company (the line-up on sale today). */
export const currentPriced = (models: readonly Model[], companyId: string) =>
  models.filter((m) => m.companyId === companyId && m.status === "current" && m.pricing);

export function resolvePriceRanges(props: FigureProps<"PriceRanges">, ctx: EntityContext): Result<PriceRangesData> {
  const errors: string[] = [];
  const rows: PriceRangesData["rows"] = [];
  for (const id of props.companies) {
    const c = ctx.companyById.get(id);
    if (!c) {
      errors.push(`unknown company \`${id}\``);
      continue;
    }
    const models = currentPriced(ctx.models, id)
      .map((m) => ({ model: m, value: props.measure === "input" ? m.pricing!.inputPerMTok : m.pricing!.outputPerMTok }))
      .sort((a, b) => a.value - b.value || a.model.name.localeCompare(b.model.name));
    if (models.length === 0) errors.push(`company \`${id}\` has no current model with a price`);
    else rows.push({ company: c, models });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, data: { rows, measure: props.measure } };
}

/* -------------------------------------------------------------------------- */
/* Context, modalities                                                        */
/* -------------------------------------------------------------------------- */

export interface ContextScaleData {
  rows: { model: Model; tokens: number }[];
}

export function resolveContextScale(props: FigureProps<"ContextScale">, ctx: EntityContext): Result<ContextScaleData> {
  const errors: string[] = [];
  const rows: ContextScaleData["rows"] = [];
  for (const id of props.models) {
    const m = ctx.modelById.get(id);
    if (!m) errors.push(`unknown model \`${id}\``);
    else if (!m.contextWindowTokens) errors.push(`model \`${id}\` has no \`contextWindowTokens\``);
    else rows.push({ model: m, tokens: m.contextWindowTokens });
  }
  if (errors.length) return { ok: false, errors };
  if (rows.every((r) => r.tokens === rows[0]!.tokens)) return { ok: false, errors: ["every model has the same context window; state it in a sentence instead of a chart"] };
  if (props.sort !== "none") rows.sort((a, b) => (props.sort === "desc" ? b.tokens - a.tokens : a.tokens - b.tokens) || a.model.name.localeCompare(b.model.name));
  return { ok: true, data: { rows } };
}

export interface ModalityData {
  models: Model[];
}

export function resolveModalityMatrix(props: FigureProps<"ModalityMatrix">, ctx: EntityContext): Result<ModalityData> {
  const errors: string[] = [];
  const models: Model[] = [];
  for (const id of props.models) {
    const m = ctx.modelById.get(id);
    if (!m) errors.push(`unknown model \`${id}\``);
    else models.push(m);
  }
  if (errors.length) return { ok: false, errors };
  const key = (m: Model) => [...m.modalities].sort().join(",");
  if (models.every((m) => key(m) === key(models[0]!))) {
    return { ok: false, errors: ["every model takes the same inputs; state them in a sentence instead of a matrix"] };
  }
  return { ok: true, data: { models } };
}

/* -------------------------------------------------------------------------- */
/* Time                                                                       */
/* -------------------------------------------------------------------------- */

export interface TimelineData {
  events: { model: Model; date: string }[];
  /** Companies in legend order (one or two). */
  companies: Company[];
  from: string;
  to: string;
}

export function resolveReleaseTimeline(props: FigureProps<"ReleaseTimeline">, ctx: EntityContext): Result<TimelineData> {
  const errors: string[] = [];
  const from = props.from ? `${props.from}-01-01` : "0000-01-01";
  const to = props.to ? `${props.to}-12-31` : "9999-12-31";
  if (props.from && props.to && props.to < props.from) return { ok: false, errors: ["`to` is before `from`"] };
  let pool: Model[] = [];
  let companies: Company[] = [];
  if (props.models) {
    for (const id of props.models) {
      const m = ctx.modelById.get(id);
      if (!m) errors.push(`unknown model \`${id}\``);
      else if (!m.releaseDate) errors.push(`model \`${id}\` has no \`releaseDate\``);
      else pool.push(m);
    }
    const ids = [...new Set(pool.map((m) => m.companyId))];
    companies = ids.flatMap((id) => ctx.companyById.get(id) ?? []);
    if (ids.length > 2) errors.push("a timeline compares at most 2 companies; the models listed belong to more");
  } else {
    const ids = props.company ? [props.company] : props.companies!;
    for (const id of ids) {
      const c = ctx.companyById.get(id);
      if (!c) errors.push(`unknown company \`${id}\``);
      else companies.push(c);
    }
    pool = ctx.models.filter((m) => ids.includes(m.companyId) && m.releaseDate);
  }
  if (errors.length) return { ok: false, errors };
  const events = pool
    .filter((m) => day(m.releaseDate!) >= from && day(m.releaseDate!) <= to)
    .map((m) => ({ model: m, date: day(m.releaseDate!) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.model.name.localeCompare(b.model.name));
  const span = props.from || props.to ? ` between ${props.from ?? "the start"} and ${props.to ?? "today"}` : "";
  if (events.length < 2) errors.push(`only ${events.length} dated release${events.length === 1 ? "" : "s"}${span}; a timeline needs at least 2`);
  if (events.length > LIMITS.timelineEvents) errors.push(`${events.length} releases${span}; a timeline takes at most ${LIMITS.timelineEvents} (narrow it with \`from\`/\`to\`)`);
  for (const c of companies) {
    if (companies.length > 1 && !events.some((e) => e.model.companyId === c.id)) errors.push(`company \`${c.id}\` has no dated release${span}`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, data: { events, companies, from: events[0]!.date, to: events.at(-1)!.date } };
}

export interface LifespanData {
  rows: { model: Model; start: string; end: string; /** retired: ended; scheduled: retirement date ahead; open: no end announced */ kind: "retired" | "scheduled" | "open" }[];
  today: string;
}

export function resolveLifespanBars(props: FigureProps<"LifespanBars">, ctx: EntityContext): Result<LifespanData> {
  const errors: string[] = [];
  const from = props.from ? `${props.from}-01-01` : "0000-01-01";
  let pool: Model[] = [];
  if (props.models) {
    for (const id of props.models) {
      const m = ctx.modelById.get(id);
      if (!m) errors.push(`unknown model \`${id}\``);
      else if (!m.releaseDate) errors.push(`model \`${id}\` has no \`releaseDate\``);
      else if (m.status === "retired" && !m.retirementDate) errors.push(`model \`${id}\` is retired but has no \`retirementDate\``);
      else pool.push(m);
    }
  } else {
    if (!ctx.companyById.get(props.company!)) errors.push(`unknown company \`${props.company}\``);
    pool = ctx.models.filter(
      (m) => m.companyId === props.company && m.releaseDate && !(m.status === "retired" && !m.retirementDate) && m.status !== "announced",
    );
  }
  if (errors.length) return { ok: false, errors };
  const today = ctx.today;
  const rows = pool
    .filter((m) => day(m.releaseDate!) >= from)
    .map((m) => {
      const start = day(m.releaseDate!);
      const r = m.retirementDate ? day(m.retirementDate) : null;
      const kind: LifespanData["rows"][number]["kind"] = r ? (r <= today ? "retired" : "scheduled") : "open";
      return { model: m, start, end: r ?? (today > start ? today : start), kind };
    })
    .sort((a, b) => a.start.localeCompare(b.start) || a.model.name.localeCompare(b.model.name));
  if (rows.length < 2) errors.push(`only ${rows.length} model${rows.length === 1 ? "" : "s"} with a release date${props.from ? ` since ${props.from}` : ""}; the chart needs at least 2`);
  if (rows.length > LIMITS.lifespanRows) errors.push(`${rows.length} models; LifespanBars takes at most ${LIMITS.lifespanRows} (narrow it with \`from\` or list \`models\`)`);
  if (errors.length) return { ok: false, errors };
  return { ok: true, data: { rows, today } };
}

/* -------------------------------------------------------------------------- */
/* Validation of one use (content check)                                       */
/* -------------------------------------------------------------------------- */

export interface FigureCheckContext extends EntityContext {
  lang: "en" | "tr";
  /** URLs of the post's frontmatter `sources`. */
  sourceUrls: readonly string[];
}

export type ResolvedFigure =
  | { name: "PriceBars"; data: PriceBarsData }
  | { name: "PriceHistory"; data: PriceHistoryData }
  | { name: "PriceRanges"; data: PriceRangesData }
  | { name: "ContextScale"; data: ContextScaleData }
  | { name: "ReleaseTimeline"; data: TimelineData }
  | { name: "LifespanBars"; data: LifespanData }
  | { name: "ModalityMatrix"; data: ModalityData }
  | { name: "BarChart" | "RangeChart" | "LineChart"; data: ParsedDataTable };

/** Resolves a figure use against the entities (and, for data figures, parses its table). */
export function resolveFigure(use: FigureUse, ctx: FigureCheckContext): { ok: true; figure: ResolvedFigure } | { ok: false; errors: string[] } {
  const parsed = parseFigureProps(use.name, use.props);
  if (!parsed.ok) return parsed;
  const props = parsed.props as Record<string, unknown>;
  if (isDataFigure(use.name)) {
    const p = parsed.props as FigureProps<"BarChart"> & Partial<FigureProps<"RangeChart">>;
    const errors: string[] = [];
    for (const src of p.source) {
      if (!ctx.sourceUrls.some((u) => sameSourceUrl(u, src))) {
        errors.push(`\`source\` ${src} is not in the frontmatter \`sources\`; add it there (with title and retrievedAt) or cite a listed source`);
      }
    }
    const table = parseDataTable(use.name, use.table ?? [], ctx.lang, p.unit, { scale: p.scale });
    if (!table.ok) errors.push(...table.errors);
    if (errors.length || !table.ok) return { ok: false, errors };
    return { ok: true, figure: { name: use.name, data: table.table } };
  }
  const wrap = <N extends ResolvedFigure["name"], T>(name: N, r: Result<T>) =>
    r.ok ? { ok: true as const, figure: { name, data: r.data } as ResolvedFigure } : r;
  switch (use.name) {
    case "PriceBars":
      return wrap("PriceBars", resolvePriceBars(props as FigureProps<"PriceBars">, ctx));
    case "PriceHistory":
      return wrap("PriceHistory", resolvePriceHistory(props as FigureProps<"PriceHistory">, ctx));
    case "PriceRanges":
      return wrap("PriceRanges", resolvePriceRanges(props as FigureProps<"PriceRanges">, ctx));
    case "ContextScale":
      return wrap("ContextScale", resolveContextScale(props as FigureProps<"ContextScale">, ctx));
    case "ReleaseTimeline":
      return wrap("ReleaseTimeline", resolveReleaseTimeline(props as FigureProps<"ReleaseTimeline">, ctx));
    case "LifespanBars":
      return wrap("LifespanBars", resolveLifespanBars(props as FigureProps<"LifespanBars">, ctx));
    case "ModalityMatrix":
      return wrap("ModalityMatrix", resolveModalityMatrix(props as FigureProps<"ModalityMatrix">, ctx));
    default:
      return { ok: false, errors: [`unknown figure <${use.name}>`] };
  }
}

/** Messages for every invalid figure use, prefixed with the component name. */
export function checkFigureUses(uses: readonly FigureUse[], ctx: FigureCheckContext): { line?: number; message: string }[] {
  const out: { line?: number; message: string }[] = [];
  for (const use of uses) {
    const r = resolveFigure(use, ctx);
    if (!r.ok) for (const e of r.errors) out.push({ line: use.line, message: `<${use.name}>: ${e}` });
  }
  return out;
}

/** Today as YYYY-MM-DD (UTC): the reference date of open-ended spans at build time. */
export const todayIso = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

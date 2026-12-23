/**
 * Figure components an article may use: the authoring contract, shared by the MDX safety gate
 * (structure: names, props, children), the content check (entities, sources, numbers) and the
 * renderer (web/src/components/charts). Pure: no React, no file system, no server-only imports.
 *
 * Two kinds:
 *
 *   Entity figures read their numbers from content/entities at build time, so a figure can never
 *   disagree with the data. Authors pass ids only:
 *     <PriceBars models="gpt-6-3-astra,claude-fable-5-2" />
 *
 *   Data figures chart numbers that are not in the entities (benchmark scores, plan prices). The
 *   numbers live in a normal Markdown table that the figure wraps, so they stay visible and
 *   checkable; `caption`, `source` (a URL listed in the frontmatter `sources`) and `unit` are required:
 *     <BarChart caption="..." source="https://..." unit="percent">
 *
 *     | Model | Score |
 *     | --- | ---: |
 *     | A | 71.2% |
 *
 *     </BarChart>
 *
 * Every prop is a plain string (`name="value"`); expressions, JSON and children other than the one
 * table are rejected. Full author documentation: docs/figures.md.
 */
import { z } from "zod";

export const ENTITY_FIGURES = [
  "PriceBars",
  "PriceHistory",
  "PriceRanges",
  "ContextScale",
  "ReleaseTimeline",
  "LifespanBars",
  "ModalityMatrix",
] as const;
export const DATA_FIGURES = ["BarChart", "RangeChart", "LineChart"] as const;
export const FIGURE_COMPONENTS = [...ENTITY_FIGURES, ...DATA_FIGURES] as const;

export type EntityFigureName = (typeof ENTITY_FIGURES)[number];
export type DataFigureName = (typeof DATA_FIGURES)[number];
export type FigureName = (typeof FIGURE_COMPONENTS)[number];

export const isFigureName = (name: string): name is FigureName => (FIGURE_COMPONENTS as readonly string[]).includes(name);
export const isDataFigure = (name: string): name is DataFigureName => (DATA_FIGURES as readonly string[]).includes(name);

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

/** Category caps: past these a chart stops being readable at 360px; split it or use a table. */
export const LIMITS = {
  /** Models in PriceBars, ContextScale, ModalityMatrix. */
  models: 10,
  /** Overlaid lines; more models in PriceHistory become small multiples (one panel each). */
  historyModels: 6,
  /** Companies in PriceRanges. */
  companies: 10,
  /** Release events in a timeline / rows in LifespanBars (narrow with from/to or models). */
  timelineEvents: 40,
  lifespanRows: 30,
  /** Rows of an author table (BarChart, RangeChart). */
  dataRows: 15,
  /** Series (value columns) of a BarChart and of a LineChart. */
  barSeries: 2,
  lineSeries: 2,
  linePoints: 60,
  captionMin: 10,
  captionMax: 220,
} as const;

/* -------------------------------------------------------------------------- */
/* Units of author data                                                       */
/* -------------------------------------------------------------------------- */

export const UNITS = ["usd-per-mtok", "usd", "percent", "score", "tokens", "count", "ratio", "seconds"] as const;
export type Unit = (typeof UNITS)[number];

/** Symbols a cell may carry, per unit (anything else is an error: the cell would not mean the declared unit). */
const UNIT_SYMBOLS: Record<Unit, RegExp | null> = {
  "usd-per-mtok": /^(?:US\$|\$|USD)|(?:\$|USD)$/,
  usd: /^(?:US\$|\$|USD)|(?:\$|USD)$/,
  percent: /^%|%$/,
  score: null,
  tokens: null,
  count: null,
  ratio: /[×x]$/,
  seconds: /\s?s$/,
};

/* -------------------------------------------------------------------------- */
/* Prop schemas (strings only)                                                */
/* -------------------------------------------------------------------------- */

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const idList = (what: string, min: number, max: number) =>
  z
    .string()
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
    .superRefine((ids, ctx) => {
      if (ids.length < min) ctx.addIssue({ code: "custom", message: `needs at least ${min} ${what} id${min === 1 ? "" : "s"}, comma-separated` });
      if (ids.length > max) ctx.addIssue({ code: "custom", message: `takes at most ${max} ${what} ids (got ${ids.length}); split the figure or use a table` });
      const bad = ids.filter((id) => !ID.test(id));
      if (bad.length) ctx.addIssue({ code: "custom", message: `\`${bad.join("`, `")}\` is not an entity id (lowercase kebab-case, e.g. gpt-6-3-astra)` });
      if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "lists an id twice" });
    });

const oneId = (what: string) => z.string().regex(ID, `must be one ${what} id (lowercase kebab-case)`);
const year = z.string().regex(/^(19|20)\d{2}$/, "must be a four-digit year, e.g. 2023");
const caption = z
  .string()
  .trim()
  .min(LIMITS.captionMin, `must be at least ${LIMITS.captionMin} characters`)
  .max(LIMITS.captionMax, `must be at most ${LIMITS.captionMax} characters`);
const HTTPS_URL = /^https:\/\/[^\s"<>]+\.[^\s"<>]+$/;
/** One URL, or several separated by spaces (a table compiled from several pages); each must be a frontmatter source. */
const sourceList = z
  .string()
  .transform((s) => s.split(/\s+/).filter(Boolean))
  .superRefine((urls, ctx) => {
    if (urls.length === 0) ctx.addIssue({ code: "custom", message: "is required: the URL of the page the numbers come from" });
    if (urls.length > 6) ctx.addIssue({ code: "custom", message: "lists more than 6 URLs; cite the pages the numbers actually come from" });
    for (const u of urls) if (!HTTPS_URL.test(u)) ctx.addIssue({ code: "custom", message: `\`${u}\` is not an absolute https:// URL (separate several URLs with a space)` });
  });
const unit = z.enum(UNITS, { message: `must be one of: ${UNITS.join(", ")}` });

/** Exactly one of `keys` must be present. */
const exactlyOne =
  (keys: string[]) =>
  (v: Record<string, unknown>, ctx: z.RefinementCtx) => {
    const set = keys.filter((k) => v[k] !== undefined);
    if (set.length !== 1) ctx.addIssue({ code: "custom", message: `give exactly one of ${keys.map((k) => `\`${k}\``).join(", ")}` });
  };

export const FIGURE_PROPS = {
  PriceBars: z.strictObject({
    models: idList("model", 2, LIMITS.models),
    measure: z.enum(["both", "input", "output"]).default("both"),
    sort: z.enum(["desc", "asc", "none"]).default("desc"),
    caption: caption.optional(),
  }),
  PriceHistory: z.strictObject({
    models: idList("model", 1, LIMITS.historyModels),
    measure: z.enum(["input", "output"]).default("input"),
    caption: caption.optional(),
  }),
  PriceRanges: z.strictObject({
    companies: idList("company", 2, LIMITS.companies),
    measure: z.enum(["input", "output"]).default("input"),
    caption: caption.optional(),
  }),
  ContextScale: z.strictObject({
    models: idList("model", 2, LIMITS.models),
    /** desc: largest first; none: the order written (e.g. chronological). */
    sort: z.enum(["desc", "asc", "none"]).default("desc"),
    caption: caption.optional(),
  }),
  ReleaseTimeline: z
    .strictObject({
      company: oneId("company").optional(),
      companies: idList("company", 2, 2).optional(),
      models: idList("model", 2, LIMITS.timelineEvents).optional(),
      from: year.optional(),
      to: year.optional(),
      caption: caption.optional(),
    })
    .superRefine(exactlyOne(["company", "companies", "models"])),
  LifespanBars: z
    .strictObject({
      company: oneId("company").optional(),
      models: idList("model", 2, LIMITS.lifespanRows).optional(),
      from: year.optional(),
      caption: caption.optional(),
    })
    .superRefine(exactlyOne(["company", "models"])),
  ModalityMatrix: z.strictObject({
    models: idList("model", 2, LIMITS.models),
    caption: caption.optional(),
  }),
  BarChart: z.strictObject({
    caption,
    source: sourceList,
    unit,
    sort: z.enum(["desc", "asc", "none"]).default("desc"),
    reference: z.string().regex(/^-?\d+(?:\.\d+)?$/, "must be a plain number with a dot decimal, e.g. 2.5").optional(),
    referenceLabel: z.string().trim().min(2).max(40).optional(),
  }),
  RangeChart: z.strictObject({
    caption,
    source: sourceList,
    unit,
    scale: z.enum(["linear", "log"]).default("linear"),
  }),
  LineChart: z.strictObject({
    caption,
    source: sourceList,
    unit,
    step: z.enum(["true", "false"]).default("false"),
  }),
} satisfies Record<FigureName, z.ZodType>;

export type FigureProps<N extends FigureName> = z.output<(typeof FIGURE_PROPS)[N]>;

/** Parses a figure's props; returns readable messages on failure. */
export function parseFigureProps<N extends FigureName>(
  name: N,
  raw: Record<string, string>,
): { ok: true; props: FigureProps<N> } | { ok: false; errors: string[] } {
  const parsed = FIGURE_PROPS[name].safeParse(raw);
  if (parsed.success) return { ok: true, props: parsed.data as FigureProps<N> };
  const errors = parsed.error.issues.map((i) => {
    if (i.code === "unrecognized_keys") return `unknown prop${i.keys.length > 1 ? "s" : ""} ${i.keys.map((k) => `\`${k}\``).join(", ")} (allowed: ${figurePropNames(name).join(", ")})`;
    const key = i.path.length ? `\`${i.path.join(".")}\` ` : "";
    if (i.path.length === 1 && raw[String(i.path[0])] === undefined) return `${key}is required`;
    return `${key}${i.message}`;
  });
  return { ok: false, errors };
}

/** Prop names a figure accepts (for messages and docs). */
export function figurePropNames(name: FigureName): string[] {
  return Object.keys((FIGURE_PROPS[name] as unknown as z.ZodObject).shape);
}

/* -------------------------------------------------------------------------- */
/* Author tables: numbers and dates                                           */
/* -------------------------------------------------------------------------- */

export type CellNumber = { value: number; decimals: number };

const EMPTY = /^(?:|-|–|—|n\/a|N\/A|yok)$/;

/**
 * Parses a numeric cell as written in a post of `lang`: English "1,048,576" and "2.50", Turkish
 * "1.048.576" and "2,50". Currency, percent, × and K/M suffixes are accepted where they fit the
 * declared unit. Returns null for an empty cell ("", "-", "—", "n/a").
 */
export function parseNumberCell(raw: string, lang: "en" | "tr", unitName: Unit): CellNumber | null | { error: string } {
  let s = raw.replace(/[  ]/g, " ").trim();
  if (EMPTY.test(s)) return null;
  const sym = UNIT_SYMBOLS[unitName];
  const hasDollar = /\$|USD/.test(s);
  const hasPercent = /%/.test(s);
  const hasTimes = /\d\s?[×x]$/.test(s);
  if (hasDollar && unitName !== "usd" && unitName !== "usd-per-mtok") return { error: `"${raw}" has a currency sign but the unit is \`${unitName}\`` };
  if (hasPercent && unitName !== "percent") return { error: `"${raw}" has a % sign but the unit is \`${unitName}\`` };
  if (hasTimes && unitName !== "ratio") return { error: `"${raw}" has a × sign but the unit is \`${unitName}\`` };
  if (sym) s = s.replace(/^US\$|^\$|^USD|\$$|USD$|^%|%$|[×x]$|\s?s$/g, "").trim();
  if (sym && unitName === "seconds") s = s.replace(/\s?s$/, "");
  let mult = 1;
  const suffix = /^(.*\d)\s?([KkMB])$/.exec(s);
  if (suffix && (unitName === "tokens" || unitName === "count")) {
    s = suffix[1]!;
    mult = suffix[2] === "B" ? 1e9 : suffix[2] === "M" ? 1e6 : 1e3;
  }
  const re =
    lang === "en"
      ? /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/
      : /^-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/;
  const m = re.exec(s);
  if (!m) {
    return {
      error:
        `"${raw}" is not one number written the ${lang === "en" ? "English" : "Turkish"} way` +
        (lang === "en" ? ' (e.g. "1,250", "2.50", "$2.50", "45.2%")' : ' (e.g. "1.250", "2,50", "2,50 $", "%45,2")'),
    };
  }
  const normal = lang === "en" ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  const value = Number(normal) * mult;
  if (!Number.isFinite(value)) return { error: `"${raw}" is not a finite number` };
  return { value, decimals: mult === 1 ? (m[1]?.length ?? 0) : 0 };
}

const MONTHS: Record<"en" | "tr", string[][]> = {
  en: [
    ["january", "jan"],
    ["february", "feb"],
    ["march", "mar"],
    ["april", "apr"],
    ["may"],
    ["june", "jun"],
    ["july", "jul"],
    ["august", "aug"],
    ["september", "sep", "sept"],
    ["october", "oct"],
    ["november", "nov"],
    ["december", "dec"],
  ],
  tr: [
    ["ocak", "oca"],
    ["şubat", "şub"],
    ["mart", "mar"],
    ["nisan", "nis"],
    ["mayıs", "may"],
    ["haziran", "haz"],
    ["temmuz", "tem"],
    ["ağustos", "ağu"],
    ["eylül", "eyl"],
    ["ekim", "eki"],
    ["kasım", "kas"],
    ["aralık", "ara"],
  ],
};

function monthIndex(word: string, lang: "en" | "tr"): number {
  const w = word.toLocaleLowerCase(lang === "tr" ? "tr-TR" : "en-US").replace(/\.$/, "");
  return MONTHS[lang].findIndex((names) => names.includes(w));
}

const pad = (n: number) => String(n).padStart(2, "0");
function validDay(y: number, m: number, d: number): boolean {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Parses a date cell: "2025", "June 2025" / "Haziran 2025", "13 June 2025" / "13 Haziran 2025",
 * "13 Jun 2025", "June 13, 2025", or ISO "2025-06-13" / "2025-06". Returns an ISO day (the first of
 * the month or year when only those are given) or an error.
 */
export function parseDateCell(raw: string, lang: "en" | "tr"): { iso: string } | { error: string } {
  const s = raw.replace(/\s+/g, " ").trim();
  let m: RegExpExecArray | null;
  const ok = (y: number, mo: number, d: number) =>
    validDay(y, mo, d) ? { iso: `${y}-${pad(mo)}-${pad(d)}` } : { error: `"${raw}" is not a real date` };
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) return ok(+m[1]!, +m[2]!, +m[3]!);
  if ((m = /^(\d{4})-(\d{2})$/.exec(s))) return ok(+m[1]!, +m[2]!, 1);
  if ((m = /^(\d{4})$/.exec(s))) return ok(+m[1]!, 1, 1);
  if ((m = /^(\d{1,2})\.? ([\p{L}.]+) (\d{4})$/u.exec(s))) {
    const mo = monthIndex(m[2]!, lang);
    if (mo >= 0) return ok(+m[3]!, mo + 1, +m[1]!);
  }
  if ((m = /^([\p{L}.]+) (\d{1,2}),? (\d{4})$/u.exec(s))) {
    const mo = monthIndex(m[1]!, lang);
    if (mo >= 0) return ok(+m[3]!, mo + 1, +m[2]!);
  }
  if ((m = /^([\p{L}.]+) (\d{4})$/u.exec(s))) {
    const mo = monthIndex(m[1]!, lang);
    if (mo >= 0) return ok(+m[2]!, mo + 1, 1);
  }
  return {
    error: `"${raw}" is not a date the chart can read (write ${lang === "en" ? '"13 June 2025", "June 2025" or "2025"' : '"13 Haziran 2025", "Haziran 2025" or "2025"'})`,
  };
}

export interface DataSeries {
  name: string;
  /** One value per row (null: empty cell). */
  values: (CellNumber | null)[];
}

export interface ParsedDataTable {
  /** Header of the label (first) column. */
  labelHeader: string;
  labels: string[];
  /** ISO dates of the rows (LineChart only). */
  dates?: string[];
  series: DataSeries[];
}

/**
 * Validates an author table for a data figure and returns its numbers. `rows[0]` is the header.
 * The rules per figure:
 *   BarChart    label column + 1 or 2 value columns, 2..15 rows, every value >= 0 and present
 *   RangeChart  label column + exactly 2 value columns (low, high), 2..15 rows, every value present
 *   LineChart   date column (ascending) + 1 or 2 value columns, 2..60 rows, empty cells allowed
 */
export function parseDataTable(
  name: DataFigureName,
  rows: string[][],
  lang: "en" | "tr",
  unitName: Unit,
  options: { scale?: "linear" | "log" } = {},
): { ok: true; table: ParsedDataTable } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const [header = [], ...data] = rows;
  const cols = header.length;
  const valueCols = cols - 1;
  if (name === "RangeChart" && valueCols !== 2) errors.push(`the table needs a label column and exactly 2 value columns (low, high); it has ${cols} column(s)`);
  if (name === "BarChart" && (valueCols < 1 || valueCols > LIMITS.barSeries)) errors.push(`the table needs a label column and 1 or ${LIMITS.barSeries} value columns; it has ${cols} column(s)`);
  if (name === "LineChart" && (valueCols < 1 || valueCols > LIMITS.lineSeries)) errors.push(`the table needs a date column and 1 or ${LIMITS.lineSeries} value columns; it has ${cols} column(s)`);
  const maxRows = name === "LineChart" ? LIMITS.linePoints : LIMITS.dataRows;
  if (data.length < 2) errors.push(`the table needs at least 2 data rows (one row is a sentence, not a chart); it has ${data.length}`);
  if (data.length > maxRows) errors.push(`the table has ${data.length} data rows; a ${name} takes at most ${maxRows}`);
  if (errors.length) return { ok: false, errors };

  header.slice(1).forEach((h, i) => {
    if (!h.trim()) errors.push(`value column ${i + 2} has no header (the header names the series)`);
  });
  const labels = data.map((r) => (r[0] ?? "").trim());
  labels.forEach((l, i) => {
    if (!l) errors.push(`row ${i + 1} has an empty first cell`);
  });
  if (name !== "LineChart" && new Set(labels).size !== labels.length) errors.push("two rows have the same label");

  let dates: string[] | undefined;
  if (name === "LineChart") {
    dates = [];
    for (const [i, l] of labels.entries()) {
      const d = parseDateCell(l, lang);
      if ("error" in d) errors.push(`row ${i + 1}: ${d.error}`);
      else dates.push(d.iso);
    }
    if (dates.length === labels.length) {
      for (let i = 1; i < dates.length; i++) {
        if (dates[i]! <= dates[i - 1]!) {
          errors.push(`row ${i + 1}: dates must increase from row to row (oldest first)`);
          break;
        }
      }
    }
  }

  const series: DataSeries[] = [];
  for (let c = 1; c < cols; c++) {
    const values: (CellNumber | null)[] = [];
    data.forEach((r, i) => {
      const parsed = parseNumberCell(r[c] ?? "", lang, unitName);
      if (parsed && "error" in parsed) {
        errors.push(`row ${i + 1}, column "${header[c]}": ${parsed.error}`);
        values.push(null);
        return;
      }
      if (parsed === null && name !== "LineChart") {
        errors.push(`row ${i + 1}, column "${header[c]}": empty cell; a ${name} needs every value`);
      }
      if (parsed && parsed.value < 0 && name === "BarChart") errors.push(`row ${i + 1}, column "${header[c]}": negative value; bars start at zero`);
      if (parsed && parsed.value <= 0 && options.scale === "log") errors.push(`row ${i + 1}, column "${header[c]}": a log scale needs values above zero`);
      values.push(parsed);
    });
    if (name === "LineChart" && values.filter(Boolean).length < 2) errors.push(`column "${header[c]}" needs at least 2 values`);
    series.push({ name: (header[c] ?? "").trim(), values });
  }
  if (errors.length) return { ok: false, errors };

  const all = series.flatMap((s) => s.values.flatMap((v) => (v ? [v.value] : [])));
  if (all.length > 0 && all.every((v) => v === all[0])) {
    errors.push("every value is the same; state it in a sentence instead of a chart");
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, table: { labelHeader: (header[0] ?? "").trim(), labels, dates, series } };
}

/** Same URL for the purpose of "is the figure's source in the frontmatter": ignores a trailing slash and the fragment. */
export function sameSourceUrl(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().replace(/#.*$/, "").replace(/\/+$/, "");
  return norm(a) === norm(b);
}

/* -------------------------------------------------------------------------- */
/* Use of a figure in a body (collected by the MDX safety gate)               */
/* -------------------------------------------------------------------------- */

export interface FigureUse {
  name: FigureName;
  /** 1-based line in the body. */
  line?: number;
  /** Props as written (plain strings). */
  props: Record<string, string>;
  /** Data figures: the wrapped table's cells, header row first (inline text, Markdown removed). */
  table?: string[][];
}

/** Minimal mdast shape (the gate's and compiler's parsers produce it). */
export interface MdNode {
  type: string;
  value?: string;
  name?: string | null;
  children?: MdNode[];
  attributes?: { type: string; name?: string; value?: unknown }[];
  position?: { start: { line: number } };
}

/** Inline text of an mdast subtree, as a reader sees it in a cell. */
export function mdInlineText(node: MdNode): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  if (node.type === "break") return " ";
  if (node.type === "footnoteReference" || node.type === "image" || node.type.startsWith("mdx")) {
    return node.type === "mdxJsxTextElement" ? (node.children ?? []).map(mdInlineText).join("") : "";
  }
  return (node.children ?? []).map(mdInlineText).join("");
}

/** Rows of cells of an mdast `table` node, header first. */
export function mdTableRows(table: MdNode): string[][] {
  return (table.children ?? []).map((tr) => (tr.children ?? []).map((td) => mdInlineText(td).replace(/\s+/g, " ").trim()));
}

/**
 * Structural check of one figure element (no entity data needed): string props that pass the
 * component's schema, and the right children (none for entity figures; exactly one Markdown table
 * for data figures). Returns the messages and, when the structure is sound, the figure use.
 */
export function checkFigureElement(node: MdNode): { errors: string[]; use: FigureUse | null } {
  const name = node.name as FigureName;
  const errors: string[] = [];
  const props: Record<string, string> = {};
  for (const attr of node.attributes ?? []) {
    if (attr.type !== "mdxJsxAttribute" || !attr.name) {
      errors.push(`<${name}> takes plain \`name="value"\` props only`);
      continue;
    }
    if (typeof attr.value !== "string") {
      errors.push(`prop \`${attr.name}\` on <${name}> must be a plain string in quotes, e.g. ${attr.name}="..." (no {expressions}, numbers or JSON)`);
      continue;
    }
    props[attr.name] = attr.value;
  }
  const parsed = parseFigureProps(name, props);
  if (!parsed.ok) errors.push(...parsed.errors.map((e) => `<${name}>: ${e}`));

  const kids = (node.children ?? []).filter((c) => !(c.type === "text" && !(c.value ?? "").trim()));
  let table: string[][] | undefined;
  if (isDataFigure(name)) {
    const tables = kids.filter((c) => c.type === "table");
    if (tables.length !== 1 || kids.length !== 1) {
      errors.push(
        `<${name}> must wrap exactly one Markdown table and nothing else (blank line after the opening tag and before the closing tag)` +
          (kids.length ? `; found: ${kids.map((k) => k.type).join(", ")}` : ""),
      );
    } else {
      table = mdTableRows(tables[0]!);
    }
  } else if (kids.length > 0) {
    errors.push(`<${name}> takes no content; write it self-closing: <${name} ... />`);
  }
  if (node.type === "mdxJsxTextElement") errors.push(`<${name}> must stand on its own line (a block), not inside a paragraph`);
  return { errors, use: errors.length ? null : { name, line: node.position?.start.line, props, table } };
}

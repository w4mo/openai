/**
 * Figures in a text, normalised so that two sources writing the same number differently
 * ("$0.08", "0.08 USD", "0,08 $", "US$0.08 / 1M tokens") give the same key, while a different
 * currency, amount or unit gives a different one. Pure.
 */

const CURRENCY: Record<string, string> = { $: "usd", "us$": "usd", usd: "usd", dollar: "usd", dollars: "usd", "€": "eur", eur: "eur", euro: "eur", euros: "eur", "£": "gbp", gbp: "gbp", "₺": "try", tl: "try", try: "try" };
const MULTIPLIER: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

/** "0,08" and "0.08" are 0.08; "1,000", "1.000" and "1,234.5" are thousands. */
export function parseAmount(raw: string): number | null {
  const t = raw.replace(/[.,]+$/, "");
  const lastDot = t.lastIndexOf(".");
  const lastComma = t.lastIndexOf(",");
  let n: string;
  if (lastDot >= 0 && lastComma >= 0) {
    const at = Math.max(lastDot, lastComma);
    n = `${t.slice(0, at).replace(/[.,]/g, "")}.${t.slice(at + 1)}`;
  } else {
    const sep = lastDot >= 0 ? "." : lastComma >= 0 ? "," : "";
    if (!sep) n = t;
    else {
      const parts = t.split(sep);
      const last = parts[parts.length - 1]!;
      const grouped = parts.length > 2 || (last.length === 3 && parts[0] !== "0" && parts[0] !== "");
      n = grouped ? parts.join("") : `${parts[0]}.${last}`;
    }
  }
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

const UNIT_AFTER = /^\s*(?:\/|per|a|each)\s*(?:1\s?m\b|1,?000,?000|(?:1\s?)?million|mtok|m\s?tokens?|1\s?k\b|1,?000\b|(?:1\s?)?thousand|ktok|k\s?tokens?|tokens?|images?|requests?|minutes?|hours?|seconds?|users?|seats?|months?|years?|gb|characters?|pages?)/i;

function unitAfter(text: string, from: number): string {
  const m = UNIT_AFTER.exec(text.slice(from, from + 40));
  if (!m) return "";
  const u = m[0].replace(/^\s*(?:\/|per|a|each)\s*/i, "").toLowerCase().replace(/\s+/g, "");
  if (/^(1m|1000000|1,000,000|million|1million|mtok|mtoken)/.test(u)) return "/mtok";
  if (/^(1k|1000|1,000|thousand|1thousand|ktok|ktoken)/.test(u)) return "/ktok";
  if (/^tokens?/.test(u)) return "/tok";
  return `/${u.replace(/s$/, "")}`;
}

export interface Figure {
  /** Currency- and unit-qualified key: "usd:0.08/mtok", "pct:12", "date:2027-03-01", "num:1500". */
  full: string;
  /** The same without the unit, for a figure one source writes with a unit and another without. */
  bare: string;
  unit: string;
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const CUR_SYM = "(?:us\\$|[$€£₺])";
const CUR_WORD = "(?:usd|eur|gbp|try|tl|dollars?|euros?)";
const NUM = "\\d[\\d.,]*";
const MULT = "(?:\\s?(?:thousand|million|billion|bn|mn|k|m|b)\\b)?";
const FIGURE_RE = new RegExp(
  [
    `(?<cs>${CUR_SYM})\\s?(?<ca>${NUM})(?<cm>${MULT})`, // $0.08, US$ 5 m
    `(?<ba>${NUM})(?<bm>${MULT})\\s?(?<bc>${CUR_WORD}\\b|[$€£₺])`, // 0.08 USD, 0,08 $
    `(?<pa>${NUM})\\s?%|%\\s?(?<pb>${NUM})`, // 12%, %12
    "(?<iso>\\b\\d{4}-\\d{2}-\\d{2}\\b)",
    `(?<md>\\b${MONTH} \\d{1,2}(?:, \\d{4})?)`,
    `(?<dm>\\b\\d{1,2} ${MONTH}(?: \\d{4})?)`,
    "(?<n>\\b\\d[\\d,.]{2,}\\b)",
  ].join("|"),
  "gi",
);

export function figuresOf(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(FIGURE_RE)) {
    const g = m.groups!;
    const end = (m.index ?? 0) + m[0].length;
    const money = (cur: string, amount: string, mult: string | undefined) => {
      const v = parseAmount(amount);
      if (v === null) return;
      const k = mult ? (MULTIPLIER[mult.trim().toLowerCase()] ?? 1) : 1;
      const bare = `${CURRENCY[cur.toLowerCase()] ?? cur.toLowerCase()}:${+(v * k).toPrecision(12)}`;
      const unit = unitAfter(text, end);
      out.push({ full: `${bare}${unit}`, bare, unit });
    };
    if (g.cs !== undefined) money(g.cs, g.ca!, g.cm);
    else if (g.bc !== undefined) money(g.bc, g.ba!, g.bm);
    else if (g.pa !== undefined || g.pb !== undefined) {
      const v = parseAmount((g.pa ?? g.pb)!);
      if (v !== null) out.push({ full: `pct:${v}`, bare: `pct:${v}`, unit: "" });
    } else if (g.iso !== undefined) out.push({ full: `date:${g.iso}`, bare: `date:${g.iso}`, unit: "" });
    else if (g.md !== undefined || g.dm !== undefined) {
      const k = `date:${(g.md ?? g.dm)!.toLowerCase().replace(/[\s,.]/g, "")}`;
      out.push({ full: k, bare: k, unit: "" });
    } else if (g.n !== undefined) {
      const v = parseAmount(g.n);
      if (v !== null) out.push({ full: `num:${v}`, bare: `num:${v}`, unit: "" });
    }
  }
  return out;
}

/** True when `candidate` has a figure that none of `knownTexts` has (units: same unit, or either side without one). */
export function hasUnseenFigure(candidate: string, knownTexts: readonly string[]): boolean {
  const known = knownTexts.flatMap(figuresOf);
  const full = new Set(known.map((f) => f.full));
  const bareAny = new Set(known.map((f) => f.bare));
  const bareUnitless = new Set(known.filter((f) => f.unit === "").map((f) => f.bare));
  const seen = (f: Figure): boolean => full.has(f.full) || (f.unit === "" ? bareAny.has(f.bare) : bareUnitless.has(f.bare));
  return figuresOf(candidate).some((f) => !seen(f));
}

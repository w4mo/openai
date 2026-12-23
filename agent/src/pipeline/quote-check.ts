/**
 * Deterministic quotation check (runs after every writer round, before the verifier, as part
 * of the content gate round; issues go to the writer's single repair round like gate errors):
 *
 *   quotes/not-on-page       every quotation the writer ADDED to a post or hub body (text in
 *                            "...", "..." or „..." of at least 4 words) must appear verbatim
 *                            on a page fetched in this run for a source the file cites
 *                            (frontmatter `sources`). Recorded evidence never substitutes for
 *                            the page itself.
 *   quotes/not-in-evidence   when none of those cited sources was fetched (or captured), the
 *                            quotation must be verbatim in the evidence the writer recorded
 *                            (report.claims[].evidence) for a cited source; the verifier
 *                            re-fetches every source.
 *   quotes/evidence-not-on-page
 *                            every evidence snippet the writer recorded for a URL that the run
 *                            actually fetched (WebFetch results captured by the runtime, or the
 *                            pages the pipeline supplied) must appear in that fetched text. A
 *                            snippet that is on none of them was not copied from the page.
 *                            A reformatted snippet (table row with pipes, fragments joined
 *                            with " / ") is a warning only if its figures sit at places with
 *                            the same labels and its negations match (see evidenceOnPage).
 *   A query string on either URL does not hide a fetched page (tracking parameters).
 *
 * "Verbatim" ignores only typography: whitespace, curly vs straight quotes and apostrophes,
 * dash variants, Markdown emphasis and table pipes, the case of the first letter, and the
 * punctuation at either end. URLs that were not fetched (or fetched without the runtime
 * capturing the text) are left to the verifier, which re-fetches every source.
 */
import type { GateIssue } from "./content-check.js";
import type { WriterReport } from "./writer-report.js";

export interface QuoteFile {
  path: string;
  before: string | null;
  after: string | null;
}

export interface FetchedText {
  url: string;
  text: string;
}

/** Typography-insensitive form used only to compare quotes and snippets. */
export function norm(s: string): string {
  return s
    .replace(/`/g, "")
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″«»]/g, '"')
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\*\*|__|(?<![\w])[*_](?=\S)|(?<=\S)[*_](?![\w])/g, "")
    .replace(/\s*\|\s*/g, " ")
    .replace(/\\([\\{}<>[\]()*_#|-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strips end punctuation and lower-cases the first letter (a quote may start mid-sentence or end before the period). */
function core(s: string): string {
  const t = norm(s)
    .replace(/^[\s"'([{.,;:!?-]+/, "")
    .replace(/[\s"')\]}.,;:!?-]+$/, "");
  return t.charAt(0).toLowerCase() + t.slice(1);
}

export function normUrl(u: string): string {
  try {
    const x = new URL(u.trim());
    x.hash = "";
    return `${x.hostname.replace(/^www\./, "").toLowerCase()}${x.pathname.replace(/\/+$/, "")}${x.search}`;
  } catch {
    return u.trim().toLowerCase();
  }
}

/** normUrl without the query string. */
function baseUrl(u: string): string {
  return normUrl(u).replace(/\?.*$/, "");
}

function split(text: string): { fm: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  return m ? { fm: m[1]!, body: text.slice(m[0].length) } : { fm: "", body: text };
}

function sourceUrls(fm: string): string[] {
  return [...fm.matchAll(/^\s*(?:-\s+)?url:\s*["']?([^"'\s]+)["']?\s*$/gm)].map((m) => m[1]!);
}

const QUOTE_RE = /"([^"\n]{8,600})"|“([^”\n]{8,600})”|„([^“”\n]{8,600})[“”]/g;

/** Quotations in a Markdown body: skips code spans and link targets; at least 4 words. */
export function quotationsIn(body: string): string[] {
  const clean = body
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "]")
    .replace(/<[^>\n]*>/g, " ");
  const out: string[] = [];
  let prevEnd = -1;
  for (const m of clean.matchAll(QUOTE_RE)) {
    const q = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    const start = m.index!;
    const between = prevEnd >= 0 ? clean.slice(prevEnd, start) : "";
    prevEnd = start + m[0].length;
    // The Turkish rendering of a quotation, if the writer put it in quotation marks too
    // ("English sentence." (site çevirisi: "Türkçe karşılığı")), is the site's own text, not a quote.
    if (GLOSS_LEAD.test(between) && looksTurkish(q)) continue;
    if (q.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= 4) out.push(q);
  }
  return out;
}

/** What may stand between a quotation and the quoted Turkish rendering that follows it: a bracket or dash and a short lead-in. */
const GLOSS_LEAD = /^[\s.,;:]*[([—–-]\s*[^"“”„()[\]]{0,60}$/u;
const TR_WORDS = new Set(["ve", "bir", "bu", "için", "ile", "olan", "değil", "veya", "ama", "kadar", "daha", "her", "gibi", "de", "da", "ise", "çok"]);
function looksTurkish(s: string): boolean {
  return /[çğıöşüÇĞİÖŞÜ]/u.test(s) || (s.toLowerCase().match(/[\p{L}]+/gu) ?? []).some((w) => TR_WORDS.has(w));
}

const ELLIPSIS = /\s*(?:\.\.\.|…|\[\.\.\.\]|\[…\])\s*/;

/** A quote or snippet is contained in a text when every fragment between ellipses is. */
function containedIn(fragmentSource: string, haystack: string): boolean {
  const h = norm(haystack);
  const parts = fragmentSource.split(ELLIPSIS).map(core).filter((p) => p.length > 0);
  if (parts.length === 0) return true;
  return parts.every((p) => {
    if (h.includes(p)) return true;
    // Tolerate a capitalised first letter on either side.
    const up = p.charAt(0).toUpperCase() + p.slice(1);
    return h.includes(up);
  });
}

const addedLines = (before: string | null, after: string): string => {
  if (before === null) return after;
  const old = new Set(before.split("\n"));
  return after
    .split("\n")
    .filter((l) => !old.has(l))
    .join("\n");
};

/* ------------------------------ evidence figures ----------------------------- */

/**
 * A figure in evidence or page text: the number with its unit ("$", "%", "€", "£", a K/M/B/T
 * scale, written as a letter or a word: "$13B" = "$13 billion" = "$13bn", or none) and its
 * separator convention. "$2.00", "$2" and "2 USD" are the same
 * amount; "1,000" and "1.000", or "$2.50" and "2,50 $", are written in different conventions,
 * which counts as a difference (a copied snippet has the page's own format). A digit inside a
 * word or after a hyphen, dot or slash ("gpt-6.2", "v1", the "12" of "2026-12-01") is not a figure.
 */
export interface Figure {
  raw: string;
  value: number;
  unit: string;
  /** Decimal separator used ("." or ","), or null. */
  decimal: string | null;
  /** Thousands separator used, or null. */
  group: string | null;
  index: number;
  end: number;
}

// A scale letter or word: "$13b", "$13 billion", "$6.6bn", "13 milyar" are all the B scale, so an
// investment figure ("$13 billion") is never the same figure as a per-token price ("$13").
// Not before "token(s)": "$2.50 milyon token" is a per-million-token price, not 2.5 million dollars.
const SCALE_SRC = "k|m|b|bn|mn|tn|thousand|million|billion|trillion|milyon\\p{L}*|milyar\\p{L}*|trilyon\\p{L}*";
const SCALE_END = "(?![\\p{L}\\p{N}])(?!\\s*(?:tokens?|token\\p{L}*|tok)(?![\\p{L}]))";
const FIG_RE = new RegExp(
  `([$€£])\\s?(\\d[\\d.,]*\\d|\\d)(?:[\\s-]?(${SCALE_SRC})${SCALE_END})?|(?<![\\p{L}\\p{N}_.,\\-/$€£])(\\d[\\d.,]*\\d|\\d)(?:[\\s-]?(${SCALE_SRC})${SCALE_END})?(?:\\s?(%|\\$|€|£|usd(?!\\p{L})|eur(?!\\p{L})|dolar(?!\\p{L})|percent(?!\\p{L})|per cent(?!\\p{L})))?(?![\\p{L}\\p{N}])`,
  "gu",
);
const UNIT: Record<string, string> = { usd: "$", dolar: "$", eur: "€", percent: "%", "per cent": "%" };
const SCALE_LETTER = (s: string): string => {
  const w = s.toLowerCase();
  if (/^(?:k|thousand)$/.test(w)) return "K";
  if (/^(?:m|mn|million|milyon\p{L}*)$/u.test(w)) return "M";
  if (/^(?:b|bn|billion|milyar\p{L}*)$/u.test(w)) return "B";
  return "T";
};

function parseNumber(raw: string): { value: number; decimal: string | null; group: string | null } | null {
  const dots = (raw.match(/\./g) ?? []).length;
  const commas = (raw.match(/,/g) ?? []).length;
  let decimal: string | null = null;
  let group: string | null = null;
  if (dots && commas) {
    decimal = raw.lastIndexOf(".") > raw.lastIndexOf(",") ? "." : ",";
    group = decimal === "." ? "," : ".";
  } else if (dots + commas > 1) {
    group = dots ? "." : ",";
  } else if (dots + commas === 1) {
    const sep = dots ? "." : ",";
    const [int, frac] = raw.split(sep) as [string, string];
    if (frac.length === 3 && int !== "0") group = sep;
    else decimal = sep;
  }
  let digits = raw;
  if (group) digits = digits.split(group).join("");
  if (decimal) digits = digits.replace(decimal, ".");
  const value = Number(digits);
  return Number.isFinite(value) ? { value, decimal, group } : null;
}

/** Figures in a normalised, lower-cased text. */
export function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(FIG_RE)) {
    const n = parseNumber(m[2] ?? m[4]!);
    if (!n) continue;
    const word = m[3] ?? m[5];
    const scale = word ? SCALE_LETTER(word) : "";
    const cur = m[1] ?? (m[6] ? (UNIT[m[6]] ?? m[6]) : "");
    out.push({ raw: m[0].trim(), value: n.value, unit: `${cur}${scale}`, decimal: n.decimal, group: n.group, index: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** Same amount, same unit, and no conflicting separator convention. */
function sameFigure(a: Figure, b: Figure): boolean {
  if (a.unit !== b.unit || Math.abs(a.value - b.value) > 1e-9) return false;
  if (a.decimal && b.decimal && a.decimal !== b.decimal) return false;
  if (a.group && b.group && a.group !== b.group) return false;
  if ((a.decimal && b.group === a.decimal) || (b.decimal && a.group === b.decimal)) return false;
  return true;
}

const WORD_RE = /[\p{L}][\p{L}\p{N}'-]{2,}/gu;
const STOP = new Set(["the", "and", "for", "are", "with", "from", "that", "this", "its", "ile", "için", "başına", "olan", "veya"]);
const labelWords = (s: string): string[] => (s.match(WORD_RE) ?? []).filter((w) => !STOP.has(w));

/** A page figure with its label: the words since the previous figure, within its line and sentence. */
interface PageFigure extends Figure {
  label: Set<string>;
  /** The figure right before it in the same line and sentence. */
  prev: Figure | null;
}

function pageFigures(page: string): PageFigure[] {
  const out: PageFigure[] = [];
  for (const line of page.split("\n")) {
    let prev: Figure | null = null;
    for (const f of figuresIn(line)) {
      const seg = line.slice(prev ? prev.end : 0, f.index);
      const br = Math.max(seg.lastIndexOf(". "), seg.lastIndexOf("! "), seg.lastIndexOf("? "));
      out.push({ ...f, label: new Set(labelWords(br >= 0 ? seg.slice(br + 2) : seg)), prev: br >= 0 ? null : prev });
      prev = f;
    }
  }
  return out;
}

/* --------------------------------- negation -------------------------------- */

const NEG_WORDS = new Set(["not", "no", "never", "none", "nor", "neither", "without", "cannot", "değil", "yok", "hiçbir", "asla", "olmadan"]);
function negations(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/[\p{L}]+(?:['’][\p{L}]+)?/gu)) {
    const w = m[0];
    if (NEG_WORDS.has(w)) out.push(w === "cannot" ? "not" : w);
    else if (/n['’]t$/.test(w)) out.push("not");
  }
  return out.sort();
}
const sentencesOf = (s: string): string[] =>
  s
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * A negation the fragment drops or adds relative to the page: each sentence of the fragment is
 * compared with the page sentences that share the most words with it; one of them must carry
 * the same negations. Null when they agree (or the fragment has no counterpart, which the
 * word check reports).
 */
function negationMismatch(fragment: string, pageSentences: readonly string[]): string | null {
  for (const s of sentencesOf(fragment)) {
    const words = new Set(labelWords(s).filter((w) => !NEG_WORDS.has(w)));
    if (words.size === 0) continue;
    let best = 0;
    let bestSentences: string[] = [];
    for (const ps of pageSentences) {
      const pw = new Set(labelWords(ps));
      let score = 0;
      for (const w of words) if (pw.has(w)) score++;
      if (score > best) {
        best = score;
        bestSentences = [ps];
      } else if (score === best && score > 0) bestSentences.push(ps);
    }
    if (best === 0 || best < words.size / 2) continue;
    const mine = negations(s);
    if (bestSentences.some((ps) => negations(ps).join(" ") === mine.join(" "))) continue;
    const theirs = negations(bestSentences[0]!);
    const dropped = theirs.filter((n) => !mine.includes(n));
    return dropped.length ? `negation "${dropped[0]}" dropped` : `negation "${mine.find((n) => !theirs.includes(n)) ?? mine[0]}" added`;
  }
  return null;
}

/**
 * Whether an evidence snippet is on one of the page texts:
 *
 *   "verbatim"     every fragment (split at ellipses, " / " and line breaks) is contained in a
 *                  page after typographic normalisation;
 *   "reformatted"  every fragment that is not verbatim still says what the page says:
 *                  - each figure is on the page with the same amount, unit and separator
 *                    convention, AT A PLACE WITH THE SAME LABEL: the fragment's words between
 *                    the previous figure (or the fragment's start) and this figure must all be
 *                    among the words before that page figure since the page's previous figure,
 *                    in the same line and sentence; a figure with no label words of its own
 *                    ("| $40.00 | $200.00") must follow, on the page, the same figure it
 *                    follows in the fragment;
 *                  - at least 80% of its words are on the page;
 *                  - its negations equal those of the page sentence it matches best;
 *   else           what is missing (figures, words, or the negation dropped or added).
 */
export function evidenceOnPage(evidence: string, texts: readonly string[]): "verbatim" | "reformatted" | { missing: string[] } {
  const fragments = evidence
    .split(/\s*(?:\.\.\.|…|\[\.\.\.\]|\[…\])\s*|\s+\/\s+|\n+/)
    .map((f) => f.trim())
    .filter((f) => core(f).length > 0);
  if (fragments.length === 0) return "verbatim";
  if (fragments.every((f) => texts.some((t) => containedIn(f, t)))) return "verbatim";
  // Line by line, so table rows and list items keep their own labels.
  const pageLines = texts.map((t) =>
    t
      .split("\n")
      .map((l) => norm(l).toLowerCase())
      .join("\n"),
  );
  const figs = pageLines.flatMap(pageFigures);
  const pageWords = new Set(pageLines.join("\n").match(WORD_RE) ?? []);
  const sentences = pageLines.flatMap(sentencesOf);
  const missing: string[] = [];
  for (const f of fragments) {
    if (texts.some((t) => containedIn(f, t))) continue;
    const n = norm(f).toLowerCase();
    let prev: Figure | null = null;
    let prevFound = true;
    for (const fig of figuresIn(n)) {
      // The label is the words since the previous figure WITHIN the sentence, as on the page side
      // (pageFigures): words of an earlier sentence are not this figure's label (live run
      // 2026-12-22: "... charged separately. (under September, 2026, Sep 10)" lost "2026").
      const seg = n.slice(prev ? prev.end : 0, fig.index);
      const br = Math.max(seg.lastIndexOf(". "), seg.lastIndexOf("! "), seg.lastIndexOf("? "), seg.lastIndexOf("; "), seg.lastIndexOf("("));
      const label = labelWords(br >= 0 ? seg.slice(br + 1) : seg);
      const chained = prev !== null && br < 0;
      const found = figs.some(
        (p) => sameFigure(p, fig) && (label.length > 0 ? label.every((w) => p.label.has(w)) : !chained || !prevFound || (p.prev !== null && sameFigure(p.prev, prev!))),
      );
      if (!found) missing.push(fig.raw);
      prev = fig;
      prevFound = found;
    }
    const words = n.match(WORD_RE) ?? [];
    const absent = words.filter((w) => !pageWords.has(w));
    if (words.length > 0 && absent.length / words.length > 0.2) missing.push(...absent.slice(0, 3).map((w) => `"${w}"`));
    const neg = negationMismatch(n, sentences);
    if (neg) missing.push(neg);
  }
  return missing.length === 0 ? "reformatted" : { missing: [...new Set(missing)] };
}

const isTextFile = (p: string) => /^content\/(?:posts|hubs)\/(?:en|tr)\/[^/]+\.mdx$/.test(p);

export function checkQuotes(files: readonly QuoteFile[], report: WriterReport | null, fetched: readonly FetchedText[]): GateIssue[] {
  const issues: GateIssue[] = [];
  const claims = report?.claims ?? [];
  const fetchedBy = new Map<string, string[]>();
  const fetchedByBase = new Map<string, string[]>();
  for (const f of fetched) {
    const k = normUrl(f.url);
    fetchedBy.set(k, [...(fetchedBy.get(k) ?? []), f.text]);
    const b = baseUrl(f.url);
    fetchedByBase.set(b, [...(fetchedByBase.get(b) ?? []), f.text]);
  }
  /** Fetched text of a URL; a query string (tracking parameters) does not hide a fetched page. */
  const textsFor = (u: string): string[] | undefined => fetchedBy.get(normUrl(u)) ?? fetchedByBase.get(baseUrl(u));

  // 1. Every added quotation is verbatim on a page fetched in this run for one of the file's
  // sources; for a cited source that was not fetched (or not captured), in the evidence
  // recorded for it (the verifier re-fetches every source). Evidence recorded for a fetched
  // page does not count: what is quoted must be on the page itself.
  for (const f of files) {
    if (f.after === null || !isTextFile(f.path)) continue;
    const { fm, body } = split(f.after);
    const citedUrls = sourceUrls(fm);
    const cited = new Set(citedUrls.map(normUrl));
    const pages = citedUrls.flatMap((u) => textsFor(u) ?? []);
    const evidence = claims.filter((c) => cited.has(normUrl(c.sourceUrl)) && !textsFor(c.sourceUrl) && c.evidence.trim()).map((c) => c.evidence);
    const added = addedLines(f.before === null ? null : split(f.before).body, body);
    for (const q of quotationsIn(added)) {
      if (pages.some((t) => containedIn(q, t)) || evidence.some((e) => containedIn(q, e))) continue;
      if (pages.length > 0) {
        issues.push({
          ruleId: "quotes/not-on-page",
          severity: "error",
          file: f.path,
          line: null,
          field: "body",
          message: `the quotation "${q.slice(0, 160)}" is not verbatim on the page(s) fetched in this run for the sources this file cites`,
          hint: "A quotation must be copied character for character from the fetched page. Copy the exact sentence from the page, or paraphrase without quotation marks, or remove it.",
        });
        continue;
      }
      issues.push({
        ruleId: "quotes/not-in-evidence",
        severity: "error",
        file: f.path,
        line: null,
        field: "body",
        message: `the quotation "${q.slice(0, 160)}" does not appear verbatim in the evidence you recorded for any source this file cites`,
        hint: "Quote only words you copied from a fetched page, character for character, and record that exact snippet as the claim's evidence with the page's URL (a source of this file). Otherwise paraphrase without quotation marks, or remove the sentence.",
      });
    }
  }

  // 2. Every evidence snippet for a fetched URL is on that page as fetched. Writers often
  // record table rows or several sentences in one snippet ("a | b | $40.00 / c ... d"), so a
  // fragment that is not verbatim still passes when every figure in it is on the page and
  // most of its words are (a warning: reformatted); a figure that is not on the page is an
  // error (live integration run, 2026-12-22: correct table evidence was rejected verbatim).
  const seen = new Set<string>();
  for (const c of claims) {
    const texts = textsFor(c.sourceUrl);
    if (!texts || !c.evidence.trim()) continue;
    const key = `${normUrl(c.sourceUrl)}\n${c.evidence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const verdict = evidenceOnPage(c.evidence, texts);
    if (verdict === "verbatim") continue;
    const file = (c.files[0] && isTextFile(c.files[0]) ? c.files[0] : files.find((f) => isTextFile(f.path))?.path) ?? "";
    if (verdict === "reformatted") {
      issues.push({
        ruleId: "quotes/evidence-reformatted",
        severity: "warning",
        file,
        line: null,
        field: null,
        message: `the evidence recorded for ${c.sourceUrl.slice(0, 200)} ("${c.evidence.slice(0, 160)}") has the page's figures but not its exact wording`,
        hint: "Record evidence as an exact copy of the page text; quote in the post only what is verbatim.",
      });
      continue;
    }
    issues.push({
      ruleId: "quotes/evidence-not-on-page",
      severity: "error",
      file,
      line: null,
      field: null,
      message: `the evidence recorded for ${c.sourceUrl.slice(0, 200)} ("${c.evidence.slice(0, 160)}") is not in the text fetched from that page in this run (${verdict.missing.slice(0, 5).join(", ")} not found)`,
      hint: "Re-fetch the page (with a prompt that asks for the exact sentence or table row) and copy the snippet exactly as it appears; if the page does not state it, remove the claim.",
    });
  }
  return issues;
}

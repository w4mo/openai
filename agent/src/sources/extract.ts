/**
 * Main-text extraction and normalisation for watched pages. Deliberately simple and
 * dependency-free: strip everything that is not content (scripts, styles, navigation,
 * headers, footers, forms, hidden blocks), turn block structure into lines, decode
 * entities, then normalise the lines so that things which change on every load do not
 * look like changes (relative times, copyright years, tokens, tracking parameters).
 * Real price and date changes are content and are kept.
 */
import { createHash } from "node:crypto";
import type { Diff, FailureKind } from "./types.js";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  copy: "©",
  middot: "·",
  times: "x",
  euro: "€",
  pound: "£",
  trade: "™",
  reg: "®",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const DROP_BLOCKS = ["script", "style", "noscript", "template", "svg", "iframe", "head", "nav", "header", "footer", "aside", "button", "select", "dialog", "canvas", "object", "embed"];
const BLOCK_TAGS = "address|article|blockquote|body|br|dd|details|div|dl|dt|fieldset|figcaption|figure|h1|h2|h3|h4|h5|h6|hr|li|main|ol|p|pre|section|summary|table|tbody|thead|tfoot|tr|ul";

const RAW_TEXT = new Set(["script", "style"]);

/**
 * Removes whole `<name ...>...</name>` blocks for the given tag names in one linear pass
 * (nesting of the same name is counted; script/style bodies are skipped as raw text).
 */
function dropBlocks(html: string, names: readonly string[]): string {
  const drop = new Set(names);
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  const out: string[] = [];
  let last = 0;
  let active: string | null = null;
  let depth = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    const selfClosing = m[0].endsWith("/>");
    if (active === null) {
      if (closing || !drop.has(name)) continue;
      out.push(html.slice(last, m.index), "\n");
      if (selfClosing) {
        last = tag.lastIndex;
        continue;
      }
      if (RAW_TEXT.has(name)) {
        const closer = new RegExp(`</${name}\\b`, "gi");
        closer.lastIndex = tag.lastIndex;
        const found = closer.exec(html);
        const gt = found ? html.indexOf(">", found.index) : -1;
        tag.lastIndex = last = gt < 0 ? html.length : gt + 1;
        continue;
      }
      active = name;
      depth = 1;
      continue;
    }
    if (name !== active || selfClosing) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) {
      active = null;
      last = tag.lastIndex;
    }
  }
  if (active === null) out.push(html.slice(last));
  return out.join("");
}

/** Hidden by attribute (hidden, aria-hidden, display:none); content is not shown to readers. */
function dropHidden(html: string): string {
  return html.replace(/<([a-z][a-z0-9]*)\b[^>]*(?:\shidden(?=[\s=>/])|aria-hidden="true"|style="[^"]*display:\s*none)[^>]*>[\s\S]*?<\/\1\s*>/gi, "\n");
}

function pickMain(html: string): string {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(html);
  if (main && main[1] && main[1].length > 400) return main[1];
  const articles = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi)].map((m) => m[1] ?? "");
  const joined = articles.join("\n");
  if (joined.length > 800) return joined;
  const body = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(html);
  return body?.[1] ?? html;
}

export function titleOf(html: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  return m ? decodeEntities(m[1]!.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
}

/** Raw readable text of an HTML document, one block per line, before normalisation. */
export function htmlToLines(html: string): string[] {
  let h = html.replace(/<!--[\s\S]*?-->/g, "");
  const title = titleOf(h);
  h = dropBlocks(h, ["script", "style", "noscript", "template", "svg"]);
  h = pickMain(h);
  h = dropBlocks(h, DROP_BLOCKS);
  h = dropHidden(h);
  h = h
    .replace(/<\/t[dh]\s*>/gi, " | ")
    .replace(new RegExp(`<\\/?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, "");
  const lines = decodeEntities(h)
    .split(/\n+/)
    .map((l) => l.replace(/[ \t\u00a0\u200b]+/g, " ").replace(/\s*\|\s*(\|\s*)+/g, " | ").replace(/^[\s|]+|[\s|]+$/g, "").trim())
    .filter((l) => l.length > 0);
  return title ? [`# ${title}`, ...lines] : lines;
}

const TRACKING_PARAM = /^(utm_[a-z_]+|fbclid|gclid|dclid|msclkid|mc_[a-z]+|ref|ref_src|source|_hsenc|_hsmi|igshid|yclid|sessionid|sid|nonce|cb|ts|_ga|_gl)$/i;

/** Removes tracking parameters and the fragment; collapses `//` in paths. Returns the input if it is not a URL. */
export function stripTracking(raw: string): string {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
    u.hash = "";
    u.pathname = u.pathname.replace(/\/{2,}/g, "/");
    return u.toString();
  } catch {
    return raw;
  }
}

const AGO = /\b\d+\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|y|yrs?|years?)\s+ago\b/gi;
const VOLATILE_LINE = /^(?:last\s+(?:updated|modified|reviewed)|updated(?:\s+on)?|page\s+last\s+updated|generated(?:\s+at)?|as\s+of\s+(?:now|today)|current\s+time)\b/i;
const COPYRIGHT = /(?:©|\(c\)|copyright)\s*(?:19|20)\d{2}(?:\s*[-–]\s*(?:19|20)\d{2})?/gi;
const LONG_TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{28,}\b/g;
const BOILERPLATE = /^(?:skip to (?:main )?content|cookie(?:s)? (?:settings|preferences|policy)|accept (?:all )?cookies|manage cookies|reject all|we use cookies|search\.{0,3}|toggle (?:theme|menu)|open menu|close menu|share|copy link|on this page|was this page helpful\??|yes|no|thanks for your feedback.*)$/i;

/** Normalises extracted lines so per-load noise does not read as change. */
export function normalizeLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    let l = raw
      .replace(/https?:\/\/[^\s)>\]"']+/g, (u) => stripTracking(u))
      .replace(AGO, "<ago>")
      .replace(COPYRIGHT, "©")
      .replace(LONG_TOKEN, "<token>")
      .replace(/\s+/g, " ")
      .trim();
    // Nothing to read: empty, or only brackets, braces and punctuation (code samples).
    if (!l || !/[\p{L}\p{N}]/u.test(l) || VOLATILE_LINE.test(l) || BOILERPLATE.test(l)) continue;
    if (l.length > 2000) l = `${l.slice(0, 2000)} ...`;
    if (out[out.length - 1] === l) continue;
    out.push(l);
  }
  return out;
}

export interface ExtractedPage {
  title: string;
  lines: string[];
  text: string;
  hash: string;
  rawTextLength: number;
}

export function extractPage(html: string): ExtractedPage {
  const lines = normalizeLines(htmlToLines(html));
  const text = lines.join("\n");
  return { title: titleOf(html), lines, text, hash: sha256(text), rawTextLength: text.length };
}

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Plain text (text/plain, markdown, JSON) is normalised the same way, line by line. */
export function extractPlain(text: string): ExtractedPage {
  const lines = normalizeLines(text.split(/\r?\n/));
  const t = lines.join("\n");
  return { title: "", lines, text: t, hash: sha256(t), rawTextLength: t.length };
}

// ---- gates: a failed fetch must never be mistaken for changed content ----

const CHALLENGE_TITLE = /^(?:attention required!?|just a moment\.{0,3}|access denied|one more step|checking your browser|please wait|security check|verify you are human|are you a robot\??|pardon our interruption|request blocked|you have been blocked|ddos protection)\b/i;
const CHALLENGE_TEXT = /(?:enable javascript and cookies to continue|checking (?:if the site connection is secure|your browser before accessing)|verify (?:that )?you are (?:a )?human|complete the (?:security )?check to continue|needs to review the security of your connection|_incapsula_|px-captcha|cf-chl|cf_chl_opt|challenge-platform|please complete the captcha|unusual traffic from your (?:computer )?network|sorry, you have been blocked)/i;

export function detectBlockPage(html: string, text: string): FailureKind | null {
  const title = titleOf(html);
  const short = text.length < 4000;
  if (short && (CHALLENGE_TITLE.test(title) || CHALLENGE_TEXT.test(html.slice(0, 200_000)))) return "bot_challenge";
  const hasPassword = /<input\b[^>]*type=["']?password/i.test(html);
  const loginish = /\b(?:sign in|log in|login|sign up to continue|authenticate)\b/i.test(title + " " + text.slice(0, 600));
  if (short && hasPassword && loginish) return "login_wall";
  if (short && /\b(?:please (?:sign|log) in to (?:continue|view)|you must be (?:signed|logged) in)\b/i.test(text)) return "login_wall";
  return null;
}

export const MIN_PAGE_TEXT_CHARS = 200;

/** True when new text is implausibly smaller than the last accepted version of the same page. */
export function collapsedComparedTo(prevLen: number, newLen: number): boolean {
  return prevLen >= 1500 && newLen < prevLen * 0.15;
}

// ---- diff ----

export interface DiffLimits {
  maxLines: number;
  maxLineChars: number;
  maxTotalChars: number;
}
export const DEFAULT_DIFF_LIMITS: DiffLimits = { maxLines: 60, maxLineChars: 400, maxTotalChars: 12_000 };

/**
 * Multiset line diff: which lines appear now that did not before, and the reverse. Reordering
 * alone is not a change. Output keeps document order and is capped.
 */
export function diffLines(prev: readonly string[], next: readonly string[], limits: DiffLimits = DEFAULT_DIFF_LIMITS): Diff & { bulk: boolean } {
  const count = (xs: readonly string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const pc = count(prev);
  const nc = count(next);
  const take = (xs: readonly string[], other: Map<string, number>) => {
    const budget = new Map(other);
    const res: string[] = [];
    for (const x of xs) {
      const left = budget.get(x) ?? 0;
      if (left > 0) budget.set(x, left - 1);
      else res.push(x);
    }
    return res;
  };
  const added = take(next, pc);
  const removed = take(prev, nc);
  const cap = (xs: string[]) => {
    const out: string[] = [];
    let total = 0;
    for (const x of xs) {
      const l = x.length > limits.maxLineChars ? `${x.slice(0, limits.maxLineChars)} ...` : x;
      if (out.length >= limits.maxLines || total + l.length > limits.maxTotalChars) break;
      out.push(l);
      total += l.length;
    }
    return out;
  };
  const a = cap(added);
  const r = cap(removed);
  const bulk = prev.length >= 40 && added.length + removed.length > Math.max(prev.length, next.length) * 0.7;
  return { added: a, removed: r, addedTotal: added.length, removedTotal: removed.length, truncated: a.length < added.length || r.length < removed.length, bulk };
}

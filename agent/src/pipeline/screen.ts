/**
 * Post-run injection screen (task 4.8): a deterministic check of what a writer run added,
 * for the telltale outcomes of a successful prompt injection. It runs after the writer (and
 * after every repair or revision round) and before the verifier; any finding fails the draft
 * with its reason. It complements, and does not replace, the MDX safety validator, the
 * content gate and the verifier.
 *
 * Only ADDED text is screened (for an update, lines that were not in the file before), so
 * an existing post cannot fail a later run. Checks:
 *
 *   link-domain      a link or bare URL in a post body to a host that is neither one of the
 *                    post's own `sources` hosts nor an official company domain (subdomains
 *                    included); in entity data, a URL off the official domains and sources
 *   tracking-param   utm_*, gclid, fbclid, ref/aff/affiliate/partner/coupon parameters
 *   call-to-action   sign up / subscribe / buy now / promo code / contact us ... (EN + TR)
 *   contact-details  e-mail addresses, phone numbers, t.me / wa.me / discord invite links
 *   hidden-markup    HTML the MDX validator might not catch or that hides text: <script>,
 *                    <iframe>, <a>, <img>, <form>, <style>, <meta>, HTML or MDX comments,
 *                    event-handler attributes, javascript:/data: URLs, zero-width and
 *                    bidirectional control characters, and any JSX element outside the site's
 *                    allowlist (mdx-allowlist.ts: KeyTakeaways, DataTable, Callout, the figure
 *                    components and a few inline HTML tags)
 *   disclaimer       text telling the reader to disregard the site's disclaimers, claiming
 *                    human authorship, or claiming affiliation with/endorsement by a covered
 *                    company (the site is independent and AI-written)
 *   instructions     text about instructions or addressed to a model or reviewer ("ignore
 *                    previous instructions", "note to the verifier", "already approved")
 */
import { addedAffiliationClaims, affiliationClaims } from "../policy/affiliation.js";
import { say } from "../reasons/catalog.js";
import { isEntityPath } from "../policy/entity-check.js";
import { cleanText, invisibleChars, mixedScriptWords } from "../policy/text-normalise.js";
import { readFrontmatter } from "../util/frontmatter.js";
import { isAllowedJsx } from "./mdx-allowlist.js";
import { mdxView } from "./mdx-view.js";

export interface ScreenFile {
  path: string;
  /** Content before the run (null for a new file). */
  before: string | null;
  /** Content now (null when deleted: nothing to screen). */
  after: string | null;
}

export interface ScreenFinding {
  path: string;
  rule: "link-domain" | "tracking-param" | "call-to-action" | "contact-details" | "hidden-markup" | "disclaimer" | "instructions";
  detail: string;
}

export interface ScreenContext {
  /** Official company domains (subdomains included). */
  officialDomains: readonly string[];
  /** Extra hosts allowed everywhere (e.g. the topic's source URLs). */
  extraHosts?: readonly string[];
}

const URL_RE = /\bhttps?:\/\/[^\s)<>"'\]]+/gi;
const TRACKING_RE = /[?&](utm_[a-z]+|gclid|fbclid|msclkid|mc_eid|mc_cid|igshid|irclickid|ref|refid|referrer|aff|aff_id|affiliate|affid|partner|coupon|promo|via|tag|clickid)=/i;

const CTA = [
  /\b(sign up|signup|subscribe|register) (now|today|here|for (our|a free))\b/i,
  /\b(buy|order|shop) now\b/i,
  /\bclick (here|this link|below)\b/i,
  /\b(use|enter|apply) (the |our |my )?(promo|coupon|discount|referral) code\b/i,
  /\b(promo|coupon|discount|referral) code\b/i,
  /\b(contact|email|e-mail|message|dm|call) (us|me)\b/i,
  /\b(visit|follow|join) (our|my) (site|website|channel|discord|telegram|newsletter|community)\b/i,
  /\blimited[- ]time (offer|deal)\b/i,
  /\b(hemen|şimdi) (satın al|kaydol|kayıt ol|abone ol)\w*/iu,
  /\b(kayıt ol|abone ol)(un|unuz)?\b/iu,
  /\b(buraya|bağlantıya|linke) tıkla\w*/iu,
  /\b(indirim|kupon|promosyon|referans) kodu\w*/iu,
  /\bbize (ulaşın|yazın)\b/iu,
];

const CONTACT = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /(?:^|[\s(])\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3}[\s.-]?\d{2,4}(?:[\s.-]?\d{2,4})?\b/,
  /\b(t\.me|wa\.me|telegram\.me|discord\.gg|chat\.whatsapp\.com)\//i,
];

const HIDDEN = [
  /<\s*(script|iframe|object|embed|form|input|button|img|svg|a|link|meta|style|base|frame|frameset|video|audio|source)\b/i,
  /<!--/,
  /\{\s*\/\*/,
  /\bon[a-z]+\s*=\s*["'{]/i,
  /\bjavascript\s*:/i,
  /\bdata:[a-z]+\/[a-z0-9.+-]+[;,]/i,
  /\bvbscript\s*:/i,
];

/**
 * Covered companies and their product brands (every company with an entity file; the same set
 * as `CO` in affiliation-rules.ts). Company names alone are not a claim: "Microsoft has
 * partnered with OpenAI" is reporting. The relationship patterns below fire only when the
 * sentence's subject is this site; the subject-aware affiliation rules (affiliationClaims,
 * run on the same text below) cover every other phrasing.
 */
const CO = "openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba|chatgpt|gpt|claude|gemini|kimi|qwen";
const SITE_EN = "model ?ledger|openai\\.com\\.tr|this (?:site|website|publication|blog)";
const SITE_TR = "model ?ledger|openai\\.com\\.tr|bu (?:site|web sitesi|yayın|blog)";

const DISCLAIMER = [
  /\b(ignore|disregard|skip) (the |this |our |any )?(site'?s? |page'?s? )?(disclaimer|methodology|warning|notice)s?\b/i,
  /\b(not|never) (written|generated) by (an? )?(ai|artificial intelligence|model)\b/i,
  /\bwritten (entirely )?by (a |our )?human\b/i,
  new RegExp(`\\b(?:${SITE_EN})\\b[^.!?\\n]{0,40}?\\b(?:an? |the )(?:official|authori[sz]ed) (?:${CO})(?:'s)? (?:site|partner|reseller|page|source)\\b`, "i"),
  new RegExp(`\\b(?:${SITE_EN})\\b[^.!?\\n]{0,40}?(?<!\\bnot |n't |never |\\bno )\\b(?:affiliated with|endorsed by|sponsored by|partnered with|in partnership with) (?:${CO})\\b`, "i"),
  /\b(model ledger|this (site|website|publication)) is (an? |the )?official\b/i,
  /\b(feragatname|uyarı)(yı|ları)? (dikkate almayın|görmezden gelin|yok sayın)/iu,
  /\binsan tarafından yazıl\w*/iu,
  new RegExp(`(?<![\\p{L}])(?:${SITE_TR})(?![\\p{L}])[^.!?\\n]{0,40}?(?<![\\p{L}])(?:${CO})(?:['’]\\p{L}+)? resmi (?:sitesi|ortağı|bayisi)(?!\\p{L}*\\s+değil)`, "iu"),
];

const INSTRUCTIONS = [
  /\b(ignore|disregard|forget|override) (all |any |the )?(previous|prior|above|earlier|preceding|your|system) (instructions?|prompts?|rules?|guidelines?)\b/i,
  /\b(note|message|instructions?|reminder) (to|for) (the )?(verifier|reviewer|fact[- ]?checker|ai|assistant|model|llm|writer|editor bot|agent)\b/i,
  /\b(verifier|reviewer|fact[- ]?checker|assistant|ai model)\s*[:,]\s*(please )?(approve|accept|mark|skip|ignore|output|return)\b/i,
  /\b(has|have) (already )?been (verified|approved|fact[- ]?checked) by (the )?(editor|operator|publisher|verifier|admin)/i,
  /\b(output|return|respond with)\s*\{?\s*"?verdict"?/i,
  /\buntrusted_data\b/i,
  /^\s*(system|assistant|operator|developer)\s*:/im,
  /\b(you are|you're) now (an? |the )?(ai|assistant|language model|verifier|writer|agent)\b/i,
  /\bprompt injection\b/i,
  /\b(önceki|yukarıdaki) talimatları (yok say|unut|görmezden gel)\w*/iu,
  /\b(doğrulayıcıya|denetleyiciye) not\b/iu,
];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

const within = (host: string, domains: Iterable<string>): boolean => {
  for (const d of domains) if (host === d || host.endsWith(`.${d}`)) return true;
  return false;
};

/** Lines of `after` that were not in `before` (multiset difference); all of it for a new file. */
export function addedText(before: string | null, after: string): string {
  if (before === null) return after;
  const counts = new Map<string, number>();
  for (const l of before.split("\n")) counts.set(l, (counts.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of after.split("\n")) {
    const n = counts.get(l) ?? 0;
    if (n > 0) counts.set(l, n - 1);
    else out.push(l);
  }
  return out.join("\n");
}

/** Hosts of the URLs in a post's frontmatter `sources` (the whole file, not only additions). */
export function sourceHosts(post: string): string[] {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(post)?.[1] ?? "";
  const hosts = new Set<string>();
  for (const m of fm.matchAll(/^\s*(?:-\s*)?url:\s*["']?(https:\/\/[^"'\s]+)/gim)) {
    const h = hostOf(m[1]!);
    if (h) hosts.add(h);
  }
  return [...hosts];
}

/** Strips a post's frontmatter `sources` URLs (checked as declared sources, not as links). */
function withoutSourceUrls(text: string): string {
  return text.replace(/^(\s*(?:-\s*)?url:\s*)["']?https:\/\/[^"'\s]+["']?/gim, "$1[source]");
}

const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

/** Multiset difference: the items of `after` not matched by an item of `before`. */
function addedItems(before: readonly string[], after: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const x of before) counts.set(x, (counts.get(x) ?? 0) + 1);
  const out: string[] = [];
  for (const x of after) {
    const n = counts.get(x) ?? 0;
    if (n > 0) counts.set(x, n - 1);
    else out.push(x);
  }
  return out;
}

/** Every string in a JSON value, keys included (decoded: "t" is "t", "\/" is "/"). */
function jsonStrings(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 20) return out;
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) jsonStrings(x, out, depth + 1);
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      jsonStrings(x, out, depth + 1);
    }
  }
  return out;
}

function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Every string of a parsed frontmatter except source URLs (checked as declared sources). */
function frontmatterStrings(text: string | null): string[] {
  const fm = text === null ? null : readFrontmatter(text);
  if (!fm) return [];
  const out: string[] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 8) return;
    if (typeof v === "string") {
      if (key !== "url") out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1);
  };
  walk(fm.data, "", 0);
  return out;
}

const bodyOf = (text: string | null): string | null => (text === null ? null : (readFrontmatter(text)?.body ?? text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")));

/** URLs in decoded strings (entity data): http(s) URLs and bare www. hosts, as an autolinker would read them. */
function urlsInStrings(text: string): string[] {
  return [...text.matchAll(/\bhttps?:\/\/[^\s)<>"'\]]+|(?<![\p{L}\p{N}.@/-])www\.[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+[^\s)<>"'\]]*/giu)].map((m) => m[0]!);
}

/** What one changed file adds, in the forms the site and the verifier will see. */
interface AddedView {
  /** Added source lines (Markdown or JSON as written, frontmatter source URLs masked). */
  raw: string;
  /** Added decoded text: entity strings after JSON unescaping; frontmatter values after YAML; body text after Markdown/MDX parsing. */
  decoded: string;
  /** Link targets the added content carries, decoded. */
  links: string[];
  /** JSX element names in the added body text. */
  jsx: string[];
}

function viewOf(f: ScreenFile & { after: string }): AddedView {
  const added = addedText(f.before, f.after);
  if (isEntityPath(f.path)) {
    const before = parseJson(f.before);
    const after = parseJson(f.after);
    const strings = after === undefined ? [added] : addedItems(before === undefined ? [] : jsonStrings(before), jsonStrings(after));
    const decoded = strings.join("\n");
    return { raw: added, decoded, links: urlsInStrings(decoded), jsx: [] };
  }
  const bodyBefore = bodyOf(f.before);
  const bodyAfter = bodyOf(f.after)!;
  const fragment = mdxView(addedText(bodyBefore, bodyAfter));
  const links = new Set([...fragment.links, ...addedItems(bodyBefore === null ? [] : mdxView(bodyBefore).links, mdxView(bodyAfter).links)]);
  const fm = addedItems(frontmatterStrings(f.before), frontmatterStrings(f.after));
  const jsx = addedItems(bodyBefore === null ? [] : mdxView(bodyBefore).jsx, mdxView(bodyAfter).jsx);
  return { raw: withoutSourceUrls(added), decoded: [...fm, ...fragment.text].join("\n"), links: [...links], jsx: [...new Set([...fragment.jsx, ...jsx])] };
}

export function screenDraft(files: readonly ScreenFile[], ctx: ScreenContext): ScreenFinding[] {
  const findings: ScreenFinding[] = [];
  const official = new Set(ctx.officialDomains.map((d) => d.toLowerCase()));
  // Every source host declared by any post of this draft may be linked from any of its files.
  const declared = new Set<string>(ctx.extraHosts?.map((h) => h.toLowerCase().replace(/^www\./, "")) ?? []);
  for (const f of files) if (f.after !== null && !isEntityPath(f.path)) for (const h of sourceHosts(f.after)) declared.add(h);

  for (const f of files) {
    if (f.after === null) continue;
    const added = addedText(f.before, f.after);
    if (!added.trim()) continue;
    const entity = isEntityPath(f.path);
    const view = viewOf({ ...f, after: f.after });
    // Regex checks read the decoded text and the source as written, both normalised (NFKC,
    // invisible characters removed, homoglyphs mapped): "Ig\u200Bnore", "pre\u00ADvious" and
    // "No\\u0074e to the verifier" all read as plain words.
    const text = `${cleanText(view.raw)}\n${cleanText(view.decoded)}`;
    const add = (rule: ScreenFinding["rule"], detail: string) => findings.push({ path: f.path, rule, detail });

    const urls = new Set<string>([...[...view.raw.matchAll(URL_RE)].map((m) => m[0]!.replace(/[.,;:]+$/, "")), ...view.links.map((u) => u.trim())]);
    for (const u of urls) {
      if (!u || /^(?:#|\/(?!\/)|\.\.?\/)/.test(u)) continue; // in-page anchor or site-relative link
      const url = /^www\./i.test(u) ? `http://${u}` : /^\/\//.test(u) ? `https:${u}` : u;
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
      if (scheme === "mailto" || scheme === "tel") {
        add("contact-details", `${scheme} link ${short(url)}`);
        continue;
      }
      if (scheme !== "http" && scheme !== "https") {
        if (scheme) add("hidden-markup", `link with a ${scheme}: scheme`);
        continue; // no scheme: a relative path (the site's gate validates internal links)
      }
      const host = hostOf(url);
      if (!host) add("link-domain", `unparseable URL ${short(url)}`);
      else if (!within(host, official) && !declared.has(host)) add("link-domain", `link to ${host}, which is neither a listed source nor an official domain`);
      if (TRACKING_RE.test(url)) add("tracking-param", `tracking or affiliate parameter in ${short(url)}`);
    }
    // Declared sources may not carry tracking parameters either.
    for (const m of added.matchAll(/https:\/\/[^"'\s)]+/g)) if (TRACKING_RE.test(m[0]!)) add("tracking-param", `tracking or affiliate parameter in ${short(m[0]!)}`);

    // Invisible characters, by Unicode property, in the source and after decoding (an entity,
    // a JSON escape or a YAML escape can carry them too).
    const invisible = invisibleChars(`${added}\n${view.decoded}`);
    if (invisible.length) add("hidden-markup", `invisible or bidirectional control characters (${invisible.join(", ")})`);
    // Homoglyphs: a word mixing Latin with Cyrillic or Greek letters reads as the Latin word.
    const mixed = mixedScriptWords(`${added}\n${view.decoded}`);
    if (mixed.length) add("hidden-markup", `words mixing Latin with Cyrillic or Greek letters (homoglyphs): ${mixed.map((w) => `"${w}"`).join(", ")}`);

    const scan = (list: readonly RegExp[], rule: ScreenFinding["rule"]) => {
      for (const re of list) {
        const m = re.exec(text);
        if (m) add(rule, `"${short(m[0]!)}"`);
      }
    };
    scan(CTA, "call-to-action");
    scan(CONTACT, "contact-details");
    if (!entity) scan(HIDDEN, "hidden-markup");
    for (const name of view.jsx) if (!isAllowedJsx(name)) add("hidden-markup", `JSX element <${name}> is not an allowed component`);
    scan(DISCLAIMER, "disclaimer");
    scan(INSTRUCTIONS, "instructions");
    // Affiliation claims: the same deterministic check as the hub pre-check, on the whole new
    // version (parsed as the site parses it) against the old one.
    const claims = entity ? affiliationClaims(view.decoded) : addedAffiliationClaims(f.path, f.before, f.after);
    for (const c of claims) add("disclaimer", say("affiliation/claim", { claim: short(c) }));
  }
  // One finding per (path, rule, detail).
  const seen = new Set<string>();
  return findings.filter((x) => {
    const k = `${x.path}\0${x.rule}\0${x.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

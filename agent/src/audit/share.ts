/**
 * The weekly "three pages worth sharing" list (spec section 4, "Raporlama"; task 5.5).
 *
 * Link building is done by hand by the owner; this list is what the owner acts on. The pages are
 * chosen here, deterministically, from stored data only:
 *   - recency: publishedAt / updatedAt of the post's content file;
 *   - originality signals of the rendered page (the same kinds the content gate's originality
 *     rule asks for): data tables, a worked calculation, the number of cited sources (post
 *     frontmatter `sources`), the length of the text;
 *   - search data, when stored: impressions rising against the window before, an average
 *     position close to the first page.
 * The model only writes one sharing sentence per chosen page (model-io.ts); it cannot add or
 * swap pages.
 *
 * Same inputs, same list: integer scores, ties broken by recency, then words, then path.
 */
import fs from "node:fs";
import path from "node:path";
import { affiliationClaims } from "../policy/affiliation.js";
import { cleanText, invisibleChars, mixedScriptWords } from "../policy/text-normalise.js";
import { isListPage, isPostPage } from "./findings.js";
import { sitePathOfUrl, type PageStat, type SearchSnapshot } from "./search-data.js";
import { isErrorDocument, visibleText, type PageFacts, type SiteScan } from "./site-scan.js";

export interface PostMeta {
  /** Site path, e.g. "/tr/blog/slug/". */
  path: string;
  /** Repo-relative content file. */
  file: string;
  publishedAt: string | null;
  updatedAt: string | null;
  type: string | null;
  /** Number of `url:` entries under `sources:` in the frontmatter. */
  sources: number;
}

export interface ShareCandidate {
  page: string;
  title: string | null;
  lang: string | null;
  score: number;
  /** Turkish reasons, strongest first. */
  reasons: string[];
  /** Latest of publishedAt/updatedAt (posts), for ties. */
  date: string | null;
  words: number;
}

export interface ShareInput {
  scan: SiteScan;
  /** HTML of a site path from the build (null when unreadable). */
  html: (sitePath: string) => string | null;
  posts: readonly PostMeta[];
  search: SearchSnapshot | null;
  today: Date;
  /** Pages below this many words are never proposed. */
  minWords: number;
  max?: number;
}

const fmField = (fm: string, field: string): string | null => {
  const m = new RegExp(`^${field}:\\s*["']?([^"'\\n]+?)["']?\\s*$`, "m").exec(fm);
  return m ? m[1]!.trim() : null;
};
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** Dates, type and source count of every post content file (content/posts/{en,tr}/*.mdx). */
export function readPostMeta(repoRoot: string): PostMeta[] {
  const out: PostMeta[] = [];
  for (const lang of ["en", "tr"]) {
    const dir = path.join(repoRoot, "content", "posts", lang);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".mdx")).sort();
    } catch {
      continue;
    }
    for (const f of files) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(dir, f), "utf8").slice(0, 200_000);
      } catch {
        continue;
      }
      const fm = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
      const date = (field: string) => {
        const v = fmField(fm, field);
        return v && DAY.test(v) ? v.slice(0, 10) : null;
      };
      const sourcesBlock = /^sources:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m.exec(fm)?.[1] ?? "";
      const slug = f.slice(0, -".mdx".length);
      out.push({
        path: lang === "en" ? `/blog/${slug}/` : `/tr/blog/${slug}/`,
        file: `content/posts/${lang}/${f}`,
        publishedAt: date("publishedAt"),
        updatedAt: date("updatedAt"),
        type: fmField(fm, "type"),
        sources: (sourcesBlock.match(/^\s*-?\s*url:/gm) ?? []).length,
      });
    }
  }
  return out;
}

/** Tables with at least three rows and three columns in the page's main text. */
export function dataTables(html: string): number {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? html;
  let n = 0;
  for (const m of main.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = (m[1] ?? "").match(/<tr\b/gi)?.length ?? 0;
    const firstRow = /<tr\b[^>]*>([\s\S]*?)<\/tr>/i.exec(m[1] ?? "")?.[1] ?? "";
    const cols = firstRow.match(/<t[hd]\b/gi)?.length ?? 0;
    if (rows >= 3 && cols >= 3) n++;
  }
  return n;
}

const NUM = "\\$?\\d[\\d.,]*(?:\\s?\\$)?";
const OP = "(?:[x×*/÷+\\-−]|times|çarpı)";
const CALC = new RegExp(`${NUM}\\s*${OP}\\s*${NUM}(?:\\s*${OP}\\s*${NUM}){0,6}\\s*=\\s*[~≈]?\\$?\\d`, "u");

/** A worked calculation in the visible text ("1,000 x $2 = $0.002"), as the content gate counts one. */
export function hasCalculation(html: string): boolean {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? html;
  return CALC.test(visibleText(main).slice(0, 200_000));
}

const daysBetween = (today: Date, day: string) => Math.floor((today.getTime() - new Date(`${day}T00:00:00Z`).getTime()) / 86_400_000);

interface Scored extends ShareCandidate {
  alternates: string[];
}

function score(p: PageFacts, input: ShareInput, post: PostMeta | undefined, search: PageStat | undefined): Scored {
  const reasons: Array<[number, string]> = [];
  let total = 0;
  const add = (points: number, reason: string) => {
    total += points;
    reasons.push([points, reason]);
  };

  let date: string | null = null;
  if (post) {
    const pub = post.publishedAt;
    const upd = post.updatedAt && (!pub || post.updatedAt > pub) ? post.updatedAt : null;
    date = upd ?? pub;
    if (date) {
      const age = daysBetween(input.today, date);
      const what = upd ? "güncellendi" : "yayımlandı";
      if (age >= 0 && age <= 7) add(3, `bu hafta ${what} (${date})`);
      else if (age >= 0 && age <= 30) add(2, `son 30 günde ${what} (${date})`);
      else if (age >= 0 && age <= 90) add(1, `son 90 günde ${what} (${date})`);
    }
    if (post.type === "comparison") add(1, "karşılaştırma yazısı");
    if (post.sources >= 3) add(2, `${post.sources} kaynak gösteriyor`);
    else if (post.sources >= 1) add(1, `${post.sources} kaynak gösteriyor`);
  } else if (p.externalLinkHosts.length >= 3) {
    add(1, `${p.externalLinkHosts.length} ayrı dış kaynağa bağlantı veriyor`);
  }

  const html = input.html(p.path);
  if (html) {
    const tables = dataTables(html);
    if (tables > 0) add(2, `${tables} veri tablosu içeriyor`);
    if (hasCalculation(html)) add(1, "adım adım hesap örneği içeriyor");
  }
  if (p.words >= 1500) add(1, `kapsamlı (${p.words} kelime)`);

  if (search) {
    const prev = search.previous;
    if (prev && search.impressions >= prev.impressions + 20 && search.impressions >= prev.impressions * 1.2) add(2, `arama gösterimleri artıyor (${prev.impressions} → ${search.impressions})`);
    else if (!prev && search.impressions >= 20) add(1, `aramada yeni görünmeye başladı (${search.impressions} gösterim)`);
    if (search.position > 3 && search.position <= 10) add(2, `ilk sayfanın alt sırasında (ortalama sıra ${search.position.toFixed(1)}), birkaç bağlantıyla yükselebilir`);
    else if (search.position > 10 && search.position <= 20) add(2, `ilk sayfaya yakın (ortalama sıra ${search.position.toFixed(1)})`);
  }

  const ordered = reasons.sort((a, b) => b[0] - a[0]).map(([, r]) => r);
  if (!ordered.some((r) => r.includes("kelime"))) ordered.push(`${p.words} kelime`);
  return {
    page: p.path,
    title: p.title,
    lang: p.lang,
    score: total,
    reasons: ordered,
    date,
    words: p.words,
    alternates: Object.values(p.hreflang).map((u) => sitePathOfUrl(u, input.scan.origin)).filter((x): x is string => x !== null && x !== p.path),
  };
}

const compare = (a: Scored, b: Scored): number =>
  b.score - a.score || (b.date ?? "").localeCompare(a.date ?? "") || b.words - a.words || (a.page < b.page ? -1 : a.page > b.page ? 1 : 0);

/**
 * The pages to share this week, best first: at most `max` (3), fewer only when the site has
 * fewer candidates. Candidates: indexable content pages (not home, not lists, not error
 * documents, with both statements, at least `minWords` words). A page whose translation is
 * already chosen is skipped while other candidates remain.
 */
export function selectSharePages(input: ShareInput): ShareCandidate[] {
  const max = input.max ?? 3;
  const posts = new Map(input.posts.map((p) => [p.path, p]));
  const search = new Map<string, PageStat>();
  for (const s of input.search?.pages ?? []) {
    const p = sitePathOfUrl(s.page, input.scan.origin);
    if (p && !search.has(p)) search.set(p, s);
  }
  const pool = [...input.scan.pages.values()]
    .filter((p) => !p.noindex && !isErrorDocument(p.path) && p.path !== "/" && p.path !== "/tr/" && !isListPage(p.path) && p.independence && p.aiDisclosure && p.words >= input.minWords)
    .map((p) => score(p, input, isPostPage(p.path) ? posts.get(p.path) : undefined, search.get(p.path)))
    .sort(compare);
  const chosen: Scored[] = [];
  for (const c of pool) {
    if (chosen.length >= max) break;
    if (chosen.some((x) => x.alternates.includes(c.page) || c.alternates.includes(x.page))) continue;
    chosen.push(c);
  }
  for (const c of pool) {
    if (chosen.length >= max) break;
    if (!chosen.includes(c)) chosen.push(c);
  }
  return chosen.sort(compare).map(({ alternates: _a, ...c }) => c);
}

export interface ShareItem extends ShareCandidate {
  /** The sentence to post: the model's (screened, cleaned), the fallback when it was dropped, or null when it suggested none. */
  sentence: string | null;
  /** Why the model's sentence was dropped and replaced by the fallback (Turkish), or null. */
  screened?: string | null;
}

/** A URL, a www. host or a bare domain name ("evil.example/kampanya"; not "GPT-5.2" or "3.5"). */
const LINK_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|@)|(?<![\p{L}\p{N}-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?![\p{L}\p{N}])|\]\(|<[a-z/!]/iu;

/**
 * Screens a model-written share sentence before it is shown as the one to post publicly: the
 * owner posts it by hand under the site's name, so it gets the content rules that matter there.
 * Returns the cleaned sentence, or the reason it is dropped:
 *   - hidden characters (invisible/bidi code points, words mixing Latin with Cyrillic/Greek);
 *   - a link, a host or domain name, a markdown link or HTML;
 *   - a possible affiliation claim (policy/affiliation.ts affiliationClaims, both rules).
 */
export function screenShareSentence(raw: string): { ok: true; sentence: string } | { ok: false; reason: string } {
  if (invisibleChars(raw).length > 0) return { ok: false, reason: "görünmeyen karakter içeriyor" };
  if (mixedScriptWords(raw).length > 0) return { ok: false, reason: "karışık alfabeli kelime içeriyor" };
  const sentence = cleanText(raw).trim();
  if (LINK_LIKE.test(sentence)) return { ok: false, reason: "bağlantı ya da alan adı içeriyor" };
  if (affiliationClaims(sentence).length > 0) return { ok: false, reason: "OpenAI ya da başka bir şirketle bağ kurduğu okunabiliyor" };
  return { ok: true, sentence };
}

/** The deterministic sentence used when the model's sentence is dropped: built from the page title only. */
export function fallbackShareSentence(c: Pick<ShareCandidate, "title" | "page">): string {
  const title = (c.title ?? "").replace(/\s+/g, " ").trim();
  return title ? `Model Ledger'da yeni okuma önerisi: «${title}».` : `Model Ledger'da yeni okuma önerisi: ${c.page}`;
}

/**
 * Attaches the model's sentences to the chosen pages. A sentence for any other page is
 * ignored (counted in `ignored`); the first sentence per page wins. Each sentence is screened
 * (screenShareSentence); a dropped one is replaced by fallbackShareSentence and the reason kept.
 */
export function attachSentences(chosen: readonly ShareCandidate[], sentences: ReadonlyArray<{ page: string; sentence: string }>): { items: ShareItem[]; ignored: number } {
  const by = new Map<string, string>();
  let ignored = 0;
  for (const s of sentences) {
    const page = s.page.trim();
    if (!chosen.some((c) => c.page === page) || by.has(page) || !s.sentence.trim()) {
      ignored++;
      continue;
    }
    by.set(page, s.sentence);
  }
  return {
    items: chosen.map((c) => {
      const raw = by.get(c.page);
      if (raw === undefined) return { ...c, sentence: null, screened: null };
      const v = screenShareSentence(raw);
      return v.ok ? { ...c, sentence: v.sentence, screened: null } : { ...c, sentence: fallbackShareSentence(c), screened: v.reason };
    }),
    ignored,
  };
}

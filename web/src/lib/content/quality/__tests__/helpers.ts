import type { ContentSnapshot, Post } from "../../repository";
import type { Company, Model } from "../../schemas";
import { buildSiteIndex } from "../../site-index";
import { countWords } from "../text";
import { runQualityGate, type QualityOptions } from "..";
import type { QualityIssue } from "../types";

export const NOW = Date.parse("2026-12-22T12:00:00Z");

export const acme: Company = {
  id: "acme",
  slug: "acme",
  name: "Acme",
  aliases: [],
  tagline: { en: "Acme builds language models for developers.", tr: "Acme geliştiriciler için dil modelleri üretir." },
  description: { en: "Acme is a fixture company that sells API access to models.", tr: "Acme, modellere API erişimi satan bir test şirketidir." },
  website: "https://www.acme.test",
};
export const beta: Company = {
  id: "beta",
  slug: "beta",
  name: "Beta Labs",
  aliases: [],
  tagline: { en: "Beta Labs builds small models.", tr: "Beta Labs küçük modeller üretir." },
  description: { en: "Beta Labs is a second fixture company in the registry.", tr: "Beta Labs, kayıt defterindeki ikinci test şirketidir." },
  website: "https://beta.test",
  officialDomains: ["beta.test", "beta-docs.test"],
} as Company;

export const acmeOne: Model = {
  id: "acme-one",
  slug: "acme-one",
  name: "Acme One",
  aliases: [],
  companyId: "acme",
  status: "current",
  modalities: ["text"],
  pricing: { inputPerMTok: 2, outputPerMTok: 8, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://acme.test/pricing" },
  priceHistory: [],
  summary: { en: "Acme's main model.", tr: "Acme'nin ana modeli." },
};
export const betaMini: Model = {
  id: "beta-mini",
  slug: "beta-mini",
  name: "Beta Mini",
  aliases: [],
  companyId: "beta",
  status: "current",
  modalities: ["text"],
  pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://beta.test/pricing" },
  priceHistory: [],
  summary: { en: "Beta's small model.", tr: "Beta'nın küçük modeli." },
};

export const EN_BODY = `Acme One costs $2 per million input tokens and $8 per million output tokens, and Beta Mini is far cheaper at $0.10 / $0.50, according to each vendor's pricing page.

## What the pages list

The table puts both vendors' published rates side by side with the context window each page states.

| Model | Input / output per 1M tokens | Context window |
| --- | --- | --- |
| Acme One | $2 / $8 | 400K |
| Beta Mini | $0.10 / $0.50 | 128K |
| Acme One cached | n/a | 400K |

## A worked example

A request with 3,000 input tokens and 800 output tokens costs 3,000 / 1,000,000 × $2 = $0.006 for input and 800 / 1,000,000 × $8 = $0.0064 for output on Acme One.

## What this does not establish

The pages used here contain no benchmark results, so nothing is claimed about quality.
`;

export const TR_BODY = `Acme One, milyon girdi tokeni için 2 $ ve milyon çıktı tokeni için 8 $ tutuyor; Beta Mini ise her iki sağlayıcının fiyat sayfasına göre 0,10 $ / 0,50 $ ile çok daha ucuz.

## Sayfaların listelediği bilgiler

Tablo, iki sağlayıcının yayımladığı fiyatları ve her sayfanın belirttiği bağlam penceresini yan yana koyuyor.

| Model | Milyon token başına girdi / çıktı | Bağlam penceresi |
| --- | --- | --- |
| Acme One | 2 $ / 8 $ | 400 bin |
| Beta Mini | 0,10 $ / 0,50 $ | 128 bin |
| Acme One önbellekli | yok | 400 bin |

## Çalışılmış örnek

3.000 girdi ve 800 çıktı tokenlik bir istek, Acme One üzerinde girdi için 3.000 / 1.000.000 × 2 $ = 0,006 $ ve çıktı için 800 / 1.000.000 × 8 $ = 0,0064 $ tutuyor.

## Bu yazının kanıtlamadığı şeyler

Burada kullanılan sayfalar kıyaslama sonucu içermiyor; bu yüzden kalite hakkında hiçbir iddia ileri sürülmüyor.
`;

export interface PostOverrides extends Partial<Omit<Post, "body">> {
  body?: string;
}

const DEFAULTS_EN = {
  title: "Acme One and Beta Mini API prices compared",
  description: "A sourced side-by-side of Acme One and Beta Mini API prices, context windows and the worked cost of one request, as of December 2026.",
  summary: ["Acme One lists $2 input and $8 output per million tokens.", "Beta Mini is priced at $0.10 input and $0.50 output per million tokens."],
};
const DEFAULTS_TR = {
  title: "Acme One ve Beta Mini API fiyatları karşılaştırması",
  description: "Acme One ile Beta Mini API fiyatlarının, bağlam pencerelerinin ve tek bir isteğin maliyetinin kaynaklı karşılaştırması; Aralık 2026 itibarıyla.",
  summary: ["Acme One milyon token başına 2 $ girdi ve 8 $ çıktı fiyatı listeliyor.", "Beta Mini milyon token başına 0,10 $ girdi ve 0,50 $ çıktı fiyatıyla satılıyor."],
};

export function makePost(o: PostOverrides = {}): Post {
  const lang = o.lang ?? "en";
  const d = lang === "en" ? DEFAULTS_EN : DEFAULTS_TR;
  const body = o.body ?? (lang === "en" ? EN_BODY : TR_BODY);
  const slug = o.slug ?? (lang === "en" ? "acme-one-beta-mini-api-prices" : "acme-one-beta-mini-api-fiyatlari");
  return {
    title: d.title,
    description: d.description,
    lang,
    translationKey: "acme-beta-prices",
    type: "analysis",
    publishedAt: "2026-12-20",
    updatedAt: "2026-12-21",
    companies: ["acme", "beta"],
    models: ["acme-one", "beta-mini"],
    topics: ["pricing"],
    summary: d.summary,
    sources: [
      { title: "Acme pricing", url: "https://acme.test/pricing", retrievedAt: "2026-12-21" },
      { title: "Beta models", url: "https://beta-docs.test/models", retrievedAt: "2026-12-21" },
    ],
    draft: false,
    ...o,
    slug,
    body,
    filePath: `/virtual/content/posts/${lang}/${slug}.mdx`,
    wordCount: o.wordCount ?? countWords(body),
    readingTimeMinutes: 1,
    componentsUsed: [],
  } as Post;
}

export function makeSnapshot(posts: Post[], extra: Partial<ContentSnapshot> = {}): ContentSnapshot {
  const data = {
    root: "/virtual/content",
    posts,
    companies: [acme, beta],
    models: [acmeOne, betaMini],
    topics: [{ slug: "pricing", name: { en: "Pricing", tr: "Fiyatlandırma" } }],
    comparisons: [],
    hubs: [],
    issues: [],
    ...extra,
  };
  return { ...data, siteIndex: extra.siteIndex ?? buildSiteIndex({ ...data, posts: data.posts.filter((p) => !p.draft) }) };
}

/** Short bodies are fine in unit tests, so the minimum length is lowered unless a test sets it. */
export const TEST_OPTIONS: QualityOptions = { now: () => NOW, config: { words: { min: { analysis: 20, comparison: 20, explainer: 20, guide: 20, benchmark: 20, timeline: 20 } } } };

export function run(posts: Post[], options: QualityOptions = {}, extra: Partial<ContentSnapshot> = {}): QualityIssue[] {
  return runQualityGate(makeSnapshot(posts, extra), { ...TEST_OPTIONS, ...options, config: { ...TEST_OPTIONS.config, ...options.config } }).issues;
}

export const ids = (issues: QualityIssue[]) => issues.map((i) => i.ruleId);
export const errorIds = (issues: QualityIssue[]) => issues.filter((i) => i.severity === "error").map((i) => i.ruleId);
export const only = (issues: QualityIssue[], prefix: string) => issues.filter((i) => i.ruleId.startsWith(prefix));

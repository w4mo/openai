import "server-only";
import { getAllPosts, getModels, type Lang } from "@/lib/content";
import { getDictionary } from "@/lib/i18n";
import { absoluteUrl, compareIndexUrl, modelsUrl, modelUrl, postUrl, pricingUrl, staticPageUrl } from "@/lib/routes";
import { indexablePaths, type SitePage } from "@/lib/site-pages";
import { getOrderedCompanies } from "@/views/shared/companies";
import { comparisonDescription, resolveComparison } from "@/views/shared/comparisons";
import { STATIC_CONTENT } from "@/views/static/content";
import { getComparisons } from "@/lib/content";
import { feedPath } from "./feed";

export const LLMS_ARTICLE_LIMIT = 30;

export function llmsPath(lang: Lang): string {
  return lang === "en" ? "/llms.txt" : `/${lang}/llms.txt`;
}

const UI: Record<Lang, Record<"companies" | "models" | "data" | "about" | "articles" | "optional" | "otherLang" | "feed", string>> = {
  en: {
    companies: "Companies",
    models: "Current models",
    data: "Models, prices and comparisons",
    about: "About and method",
    articles: "Latest articles",
    optional: "Optional",
    otherLang: "Turkish edition (llms.txt)",
    feed: "RSS feed of the latest articles",
  },
  tr: {
    companies: "Şirketler",
    models: "Güncel modeller",
    data: "Modeller, fiyatlar ve karşılaştırmalar",
    about: "Hakkında ve yöntem",
    articles: "Son yazılar",
    optional: "İsteğe bağlı",
    otherLang: "İngilizce sürüm (llms.txt)",
    feed: "Son yazıların RSS beslemesi",
  },
};

/** One-line text: collapses whitespace so a description never breaks the list item. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

const link = (label: string, path: string, note?: string) =>
  `- [${oneLine(label)}](${absoluteUrl(path)})${note ? `: ${oneLine(note)}` : ""}`;

/**
 * llms.txt (https://llmstxt.org): H1, blockquote summary, then H2 sections of
 * links. All wording about the site comes from the dictionary and the About
 * page content, so it cannot claim more than those pages do. Page links point
 * to indexable pages in `pages` only (thin, noindex model pages are left out); the models section lists current models only.
 */
export function buildLlmsTxt(lang: Lang, pages: readonly SitePage[]): string {
  const t = getDictionary(lang);
  const ui = UI[lang];
  const about = STATIC_CONTENT[lang].about;
  const present = indexablePaths(pages);
  const only = (path: string) => present.has(path);

  const companies = getOrderedCompanies().flatMap((c) => {
    const path = `${lang === "en" ? "" : `/${lang}`}/${encodeURIComponent(c.slug)}/`;
    return only(path) ? [link(c.name, path, c.tagline[lang])] : [];
  });

  // Current models only: retired and deprecated ones are reachable from the models index and each company page.
  const order = new Map(getOrderedCompanies().map((c, i) => [c.id, i]));
  const names = new Map(getOrderedCompanies().map((c) => [c.id, c.name]));
  const models = getModels()
    .filter((m) => m.status === "current" && only(modelUrl(lang, m.slug)))
    .sort(
      (a, b) =>
        (order.get(a.companyId) ?? 0) - (order.get(b.companyId) ?? 0) ||
        (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") ||
        a.name.localeCompare(b.name),
    )
    .map((m) => link(m.name, modelUrl(lang, m.slug), names.get(m.companyId)));

  const data = [
    link(t.nav.models, modelsUrl(lang)),
    link(t.nav.pricing, pricingUrl(lang)),
    link(t.nav.compare, compareIndexUrl(lang)),
    ...getComparisons().flatMap((c) => {
      const r = resolveComparison(lang, c);
      // The bounded one-line summary, not the intro (up to 1,200 characters each).
      return only(r.href) ? [link(r.title, r.href, comparisonDescription(lang, r))] : [];
    }),
  ];

  const aboutLinks = (["about", "methodology", "corrections"] as const).map((p) =>
    link(STATIC_CONTENT[lang][p].title, staticPageUrl(lang, p), STATIC_CONTENT[lang][p].description),
  );

  const articles = [...getAllPosts(lang)]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.slug.localeCompare(b.slug))
    .filter((p) => only(postUrl(p)))
    .slice(0, LLMS_ARTICLE_LIMIT)
    .map((p) => link(p.title, postUrl(p), p.description));

  const section = (title: string, lines: string[]) => (lines.length ? `## ${title}\n\n${lines.join("\n")}\n` : "");
  const other: Lang = lang === "en" ? "tr" : "en";

  return [
    `# ${t.siteName}\n`,
    `> ${oneLine(t.siteDescription)} ${oneLine(t.footer.disclaimer)}\n`,
    `${oneLine(about.lede)}\n`,
    section(ui.companies, companies),
    section(ui.models, models),
    section(ui.data, data),
    section(ui.about, aboutLinks),
    section(ui.articles, articles),
    section(ui.optional, [link(ui.feed, feedPath(lang)), link(ui.otherLang, llmsPath(other))]),
  ]
    .filter(Boolean)
    .join("\n");
}

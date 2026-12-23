/**
 * Decides which share images exist and what each one says. Pure data: no
 * rendering here (see render.ts). Used by the generator script (every card is
 * rendered) and by `ogImageFor` (alt text), so both always agree.
 */
import type { Lang } from "@/lib/content/langs";
import type { ContentStore } from "@/lib/content/store";
import { formatDateMedium, formatUsdPerMTok, getDictionary } from "@/lib/i18n";
import { stripUnsupportedOg } from "@/lib/og/glyphs";
import { ogDedicatedPath, ogDefaultPath } from "@/lib/og-paths";
import type { PageRef } from "@/lib/routes";

export type OgCard = {
  /** Root-relative path of the PNG (`/og/en/blog/x.png`). */
  path: string;
  lang: Lang;
  /** "default" shows the large serif wordmark instead of a title. */
  variant: "page" | "default";
  title: string;
  /** Grey line under the title (company pages, default image). */
  subtitle?: string;
  /** Grey line at the bottom ("OpenAI · Analysis · Dec 22, 2026"). */
  meta?: string;
  /** Narrower alternatives to `meta`, tried in order when it is too wide. */
  metaShort?: string[];
  /** Verified price per million tokens (model pages only). */
  prices?: { label: string; value: string }[];
  alt: string;
};

const STR = {
  en: {
    modelsMeta: (m: number, c: number) => `${m} models · ${c} ${c === 1 ? "company" : "companies"}`,
    pricingMeta: "US dollars per 1M tokens",
    compareMeta: "Side by side, with sources",
    blogMeta: (n: number) => `${n} ${n === 1 ? "article" : "articles"} · newest first`,
  },
  tr: {
    modelsMeta: (m: number, c: number) => `${m} model · ${c} şirket`,
    pricingMeta: "1M token başına ABD doları",
    compareMeta: "Yan yana, kaynaklarıyla",
    blogMeta: (n: number) => `${n} yazı · en yeniden eskiye`,
  },
} satisfies Record<Lang, unknown>;

const SEP = " · ";

function cap(lang: Lang, s: string): string {
  return s.charAt(0).toLocaleUpperCase(lang === "tr" ? "tr-TR" : "en-US") + s.slice(1);
}

export function defaultCard(lang: Lang): OgCard {
  const t = getDictionary(lang);
  return {
    path: ogDefaultPath(lang),
    lang,
    variant: "default",
    title: t.siteName,
    subtitle: t.siteDescription,
    alt: `${t.siteName}: ${t.siteDescription}`,
  };
}

function page(lang: Lang, c: Omit<OgCard, "lang" | "variant" | "alt"> & { alt?: string }): OgCard {
  const t = getDictionary(lang);
  // The image fonts lack some characters (emoji, Hebrew, Arabic, ...): they are dropped from the
  // image text only. The alt text and the page itself keep the original title.
  const clean = (s: string | undefined) => (s === undefined ? undefined : stripUnsupportedOg(s));
  const drawn = { ...c, title: clean(c.title) || t.siteName };
  if (c.subtitle !== undefined) drawn.subtitle = clean(c.subtitle);
  if (c.meta !== undefined) drawn.meta = clean(c.meta);
  if (c.metaShort) drawn.metaShort = c.metaShort.map((m) => clean(m) ?? "");
  return { lang, variant: "page", ...drawn, alt: c.alt ?? `${c.title} | ${t.siteName}` };
}

/** The card for `ref` in `lang`, or null when the page uses the default image. */
export function cardFor(store: ContentStore, lang: Lang, ref: PageRef): OgCard | null {
  const path = ogDedicatedPath(lang, ref);
  if (!path) return null;
  const t = getDictionary(lang);
  switch (ref.type) {
    case "post": {
      const slug = [ref.post, ref.translation].find((p) => p?.lang === lang)?.slug;
      const post = slug ? store.getPost(lang, slug) : null;
      if (!post) return null;
      const names = post.companies.map((id) => store.getCompanyById(id)?.name).filter((n): n is string => !!n);
      const rest = [t.postType[post.type], formatDateMedium(lang, post.publishedAt)];
      const metaFor = (n: string[]) => [...(n.length ? [n.join(", ")] : []), ...rest].join(SEP);
      return page(lang, {
        path,
        title: post.title,
        meta: metaFor(names),
        metaShort: [metaFor(names.slice(0, 1)), rest.join(SEP)],
      });
    }
    case "company": {
      const c = store.getCompany(ref.slug);
      if (!c) return null;
      const line = t.company.metaTitle(c.name)[0];
      const sub = line.startsWith(`${c.name}: `) ? cap(lang, line.slice(c.name.length + 2)) : line;
      return page(lang, { path, title: c.name, subtitle: sub, meta: t.siteName });
    }
    case "model": {
      const m = store.getModel(ref.slug);
      if (!m) return null;
      const company = store.getCompanyById(m.companyId)?.name ?? "";
      const p = m.pricing;
      return page(lang, {
        path,
        title: m.name,
        meta: [company, t.modelStatus[m.status]].filter(Boolean).join(SEP),
        ...(p
          ? {
              prices: [
                { label: t.pricingTable.input, value: formatUsdPerMTok(lang, p.inputPerMTok) },
                { label: t.pricingTable.output, value: formatUsdPerMTok(lang, p.outputPerMTok) },
              ],
            }
          : {}),
        alt: `${m.name}${company ? ` (${company})` : ""} | ${t.siteName}`,
      });
    }
    case "compare": {
      const cmp = store.getComparison(ref.slug);
      if (!cmp) return null;
      const name = (id: string) => (cmp.kind === "companies" ? store.getCompanyById(id) : store.getModelById(id))?.name ?? id;
      const title = cmp.title?.[lang] ?? t.pages.compare.title(name(cmp.items[0]), name(cmp.items[1]), cmp.kind);
      return page(lang, { path, title, meta: `${t.postType.comparison}${SEP}${STR[lang].compareMeta}` });
    }
    case "models":
      return page(lang, {
        path,
        title: t.modelsIndex.title,
        meta: STR[lang].modelsMeta(store.getModels().length, store.getCompanies().length),
      });
    case "pricing":
      return page(lang, { path, title: t.pages.pricing.title, meta: STR[lang].pricingMeta });
    case "compareIndex":
      return page(lang, { path, title: t.pages.compareIndex.title, meta: STR[lang].compareMeta });
    case "blog":
      return page(lang, { path, title: t.blog.title, meta: STR[lang].blogMeta(store.getAllPosts(lang).length) });
    default:
      return null;
  }
}

/** Every page ref the site exports a dedicated image for, in a stable order. */
export function dedicatedRefs(store: ContentStore, lang: Lang): PageRef[] {
  const refs: PageRef[] = [];
  for (const post of store.getAllPosts(lang)) {
    refs.push({ type: "post", post: { lang: post.lang, slug: post.slug }, translation: null });
  }
  for (const c of store.getCompanies()) refs.push({ type: "company", slug: c.slug });
  for (const m of store.getModels()) refs.push({ type: "model", slug: m.slug });
  for (const c of store.getComparisons()) refs.push({ type: "compare", slug: c.id });
  refs.push({ type: "models" }, { type: "pricing" }, { type: "compareIndex" }, { type: "blog" });
  return refs;
}

/** All cards of the given languages (default image included), sorted by path. */
export function planOgImages(store: ContentStore, langs: readonly Lang[]): OgCard[] {
  const cards: OgCard[] = [];
  for (const lang of langs) {
    cards.push(defaultCard(lang));
    for (const ref of dedicatedRefs(store, lang)) {
      const c = cardFor(store, lang, ref);
      if (c) cards.push(c);
    }
  }
  return cards.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

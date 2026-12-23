import { afterEach, describe, expect, it, vi } from "vitest";
import type { Lang } from "@/lib/i18n";
import { LANGS } from "@/lib/content/langs";
import { pageUrl, type PageRef } from "@/lib/routes";
import {
  buildMetadata,
  documentTitle,
  hreflangs,
  INDEX_ROBOTS,
  NOINDEX_ROBOTS,
  type PageMeta,
} from "../metadata";

afterEach(() => vi.unstubAllEnvs());

const DESC = "A description that is long enough to be a realistic meta description for a page on the site, about 120 characters.";
const meta = (page: PageRef, extra: Partial<PageMeta> = {}): PageMeta => ({ title: "Some page", description: DESC, page, ...extra });

/** One example of every PageRef kind, including the no-equivalent and paginated cases. */
const REFS: Record<string, PageRef> = {
  home: { type: "home" },
  homePage2: { type: "home", pageNumber: 2 },
  postPair: { type: "post", post: { lang: "en", slug: "a-post" }, translation: { lang: "tr", slug: "bir-yazi" } },
  postPairFromTr: { type: "post", post: { lang: "tr", slug: "bir-yazi" }, translation: { lang: "en", slug: "a-post" } },
  postEnOnly: { type: "post", post: { lang: "en", slug: "en-only" }, translation: null },
  postTrOnly: { type: "post", post: { lang: "tr", slug: "tr-only" }, translation: null },
  company: { type: "company", slug: "openai" },
  companyPage3: { type: "company", slug: "openai", pageNumber: 3 },
  models: { type: "models" },
  model: { type: "model", slug: "gpt-x" },
  modelThinEverywhere: { type: "model", slug: "thin", thinLangs: ["en", "tr"] },
  modelThinInTr: { type: "model", slug: "half", thinLangs: ["tr"] },
  compareIndex: { type: "compareIndex" },
  compare: { type: "compare", slug: "anthropic-vs-openai" },
  pricing: { type: "pricing" },
  topicBoth: { type: "topic", slug: "api-pricing", langs: ["en", "tr"] },
  topicEnOnly: { type: "topic", slug: "en-topic", langs: ["en"] },
  topicTrOnly: { type: "topic", slug: "tr-topic", langs: ["tr"] },
  topicPage2: { type: "topic", slug: "api-pricing", langs: ["en", "tr"], pageNumber: 2 },
  static: { type: "static", page: "about" },
  notFound: { type: "notFound" },
};

/** Every (lang, ref) for which the page exists. */
const existing = Object.entries(REFS).flatMap(([name, ref]) =>
  LANGS.filter((l) => pageUrl(l, ref) !== null).map((lang) => ({ name, ref, lang })),
);

function canonical(lang: Lang, page: PageRef, extra?: Partial<PageMeta>) {
  return buildMetadata(lang, meta(page, extra)).alternates?.canonical as string | undefined;
}

describe("canonical", () => {
  it("is absolute, ends with a slash and points at the page itself", () => {
    for (const { lang, ref } of existing) {
      expect(canonical(lang, ref)).toBe(`https://openai.com.tr${pageUrl(lang, ref)}`);
      expect(canonical(lang, ref)).toMatch(/^https:\/\/[^/]+\/.*\/$|^https:\/\/[^/]+\/$/);
    }
    expect(canonical("en", REFS.home)).toBe("https://openai.com.tr/");
    expect(canonical("tr", REFS.postPairFromTr)).toBe("https://openai.com.tr/tr/blog/bir-yazi/");
  });

  it("follows NEXT_PUBLIC_SITE_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://staging.example.com/");
    expect(canonical("tr", REFS.pricing)).toBe("https://staging.example.com/tr/pricing/");
  });

  it("is self-referencing on every page of a paginated list", () => {
    expect(canonical("en", REFS.homePage2)).toBe("https://openai.com.tr/page/2/");
    expect(canonical("tr", REFS.companyPage3)).toBe("https://openai.com.tr/tr/openai/page/3/");
    expect(canonical("tr", REFS.topicPage2)).toBe("https://openai.com.tr/tr/topics/api-pricing/page/2/");
  });

  it("is omitted on the 404 page, which serves many URLs", () => {
    expect(canonical("en", REFS.notFound)).toBeUndefined();
  });
});

describe("hreflang", () => {
  it("is reciprocal for every PageRef kind: if A lists B, B lists A, and both list the same set", () => {
    for (const { name, ref, lang } of existing) {
      const set = hreflangs(lang, meta(ref));
      if (!set) continue;
      const self = `https://openai.com.tr${pageUrl(lang, ref)}`;
      expect(set[lang], `${name} ${lang} lists itself`).toBe(self);
      for (const [code, url] of Object.entries(set)) {
        if (code === "x-default") continue;
        const other = code as Lang;
        // The other version is built from the same ref (a post's ref seen from its translation is equivalent).
        const otherSet = hreflangs(other, meta(ref));
        expect(otherSet, `${name}: ${other} version has hreflang`).not.toBeNull();
        expect(otherSet![lang], `${name}: ${other} lists ${lang} back`).toBe(self);
        expect(otherSet, `${name}: same set from both sides`).toEqual(set);
        expect(url).toBe(`https://openai.com.tr${pageUrl(other, ref)}`);
      }
    }
  });

  it("lists en, tr and x-default (English) when both versions exist", () => {
    expect(hreflangs("tr", meta(REFS.company))).toEqual({
      en: "https://openai.com.tr/openai/",
      tr: "https://openai.com.tr/tr/openai/",
      "x-default": "https://openai.com.tr/openai/",
    });
    expect(hreflangs("en", meta(REFS.postPair))).toEqual(hreflangs("tr", meta(REFS.postPairFromTr)));
    expect(hreflangs("en", meta(REFS.postPair))).toEqual({
      en: "https://openai.com.tr/blog/a-post/",
      tr: "https://openai.com.tr/tr/blog/bir-yazi/",
      "x-default": "https://openai.com.tr/blog/a-post/",
    });
  });

  it("lists only the page itself when it has no equivalent (x-default only for English)", () => {
    expect(hreflangs("en", meta(REFS.postEnOnly))).toEqual({
      en: "https://openai.com.tr/blog/en-only/",
      "x-default": "https://openai.com.tr/blog/en-only/",
    });
    expect(hreflangs("tr", meta(REFS.postTrOnly))).toEqual({ tr: "https://openai.com.tr/tr/blog/tr-only/" });
    expect(hreflangs("en", meta(REFS.topicEnOnly))).toEqual({
      en: "https://openai.com.tr/topics/en-topic/",
      "x-default": "https://openai.com.tr/topics/en-topic/",
    });
    expect(hreflangs("tr", meta(REFS.topicTrOnly))).toEqual({ tr: "https://openai.com.tr/tr/topics/tr-topic/" });
  });

  it("leaves thin (noindex) versions out of the set, and gives noindex pages none", () => {
    expect(hreflangs("en", meta(REFS.modelThinEverywhere))).toBeNull();
    expect(hreflangs("tr", meta(REFS.modelThinEverywhere))).toBeNull();
    expect(hreflangs("en", meta(REFS.modelThinInTr))).toEqual({
      en: "https://openai.com.tr/models/half/",
      "x-default": "https://openai.com.tr/models/half/",
    });
    expect(hreflangs("tr", meta(REFS.modelThinInTr))).toBeNull();
    expect(hreflangs("en", meta(REFS.notFound, { noindex: true }))).toBeNull();
  });

  it("gives paginated pages past the first only themselves", () => {
    expect(hreflangs("tr", meta(REFS.topicPage2))).toEqual({ tr: "https://openai.com.tr/tr/topics/api-pricing/page/2/" });
    expect(hreflangs("en", meta(REFS.homePage2))).toEqual({
      en: "https://openai.com.tr/page/2/",
      "x-default": "https://openai.com.tr/page/2/",
    });
  });

  it("matches og:locale:alternate", () => {
    const md = buildMetadata("tr", meta(REFS.company));
    expect(md.openGraph?.locale).toBe("tr_TR");
    expect(md.openGraph?.alternateLocale).toEqual(["en_US"]);
    expect(buildMetadata("en", meta(REFS.postEnOnly)).openGraph?.alternateLocale).toBeUndefined();
  });
});

describe("titles", () => {
  it("adds the brand suffix when the whole fits 60 characters", () => {
    expect(documentTitle("en", meta(REFS.pricing, { title: "AI API pricing" }))).toBe("AI API pricing | Model Ledger");
    const t45 = "x".repeat(45);
    expect(documentTitle("en", meta(REFS.pricing, { title: t45 }))).toBe(`${t45} | Model Ledger`);
  });

  it("drops the suffix rather than exceed 60 characters", () => {
    const t46 = "x".repeat(46);
    expect(documentTitle("en", meta(REFS.pricing, { title: t46 }))).toBe(t46);
    const long = "A very long article title that goes well past the sixty character budget of a title tag";
    expect(documentTitle("en", meta(REFS.postEnOnly, { title: long }))).toBe(long);
  });

  it("prefers seoTitle for <title> and og:title", () => {
    const long = "A very long article title that goes well past the sixty character budget of a title tag";
    const md = buildMetadata("en", meta(REFS.postEnOnly, { title: long, seoTitle: "Short SEO title" }));
    expect(md.title).toEqual({ absolute: "Short SEO title | Model Ledger" });
    expect(md.openGraph?.title).toBe("Short SEO title");
    expect(documentTitle("en", meta(REFS.postEnOnly, { title: long, seoTitle: "y".repeat(50) }))).toBe("y".repeat(50));
  });

  it("uses an absolute title as written (home)", () => {
    const md = buildMetadata("en", meta(REFS.home, { title: "Home title | Model Ledger", absoluteTitle: true }));
    expect(md.title).toEqual({ absolute: "Home title | Model Ledger" });
    expect(md.openGraph?.title).toBe("Home title | Model Ledger");
  });

  it("marks paginated pages in title and description so they stay unique", () => {
    expect(documentTitle("en", meta(REFS.homePage2, { title: "Home", absoluteTitle: true }))).toBe("Home (page 2)");
    expect(documentTitle("tr", meta(REFS.topicPage2, { title: "API fiyatları" }))).toBe("API fiyatları (sayfa 2) | Model Ledger");
    expect(buildMetadata("tr", meta(REFS.topicPage2)).description).toMatch(/^Sayfa 2\. /);
  });
});

describe("descriptions", () => {
  it("are used whole (validated, not cut) in meta, og and twitter descriptions", () => {
    const long = `${"x".repeat(165)}.`;
    const md = buildMetadata("en", meta(REFS.postEnOnly, { description: ` ${long} ` }));
    expect(md.description).toBe(long);
    expect(md.openGraph?.description).toBe(long);
    expect(md.twitter?.description).toBe(long);
  });
});

describe("robots", () => {
  it("indexes with large image previews and full snippets by default", () => {
    for (const { ref, lang } of existing.filter((e) => !e.name.startsWith("modelThin"))) {
      if (ref.type === "model" && ref.thinLangs?.includes(lang)) continue;
      expect(buildMetadata(lang, meta(ref)).robots).toEqual(INDEX_ROBOTS);
    }
    expect(INDEX_ROBOTS).toMatchObject({ index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 });
  });

  it("leaves the 404 robots tag to Next (it emits noindex on not-found output itself)", () => {
    expect(buildMetadata("en", meta(REFS.notFound, { noindex: true })).robots).toBeUndefined();
  });

  it("is noindex, follow for thin model pages, per language, and when forced", () => {
    expect(buildMetadata("en", meta(REFS.pricing, { noindex: true })).robots).toEqual(NOINDEX_ROBOTS);
    expect(buildMetadata("en", meta(REFS.modelThinEverywhere)).robots).toEqual(NOINDEX_ROBOTS);
    expect(buildMetadata("tr", meta(REFS.modelThinInTr)).robots).toEqual(NOINDEX_ROBOTS);
    expect(buildMetadata("en", meta(REFS.modelThinInTr)).robots).toEqual(INDEX_ROBOTS);
    expect(NOINDEX_ROBOTS).toEqual({ index: false, follow: true });
  });

  it("keeps a self canonical on thin pages (the URL is right, the page is just not indexed yet)", () => {
    expect(canonical("en", REFS.modelThinEverywhere)).toBe("https://openai.com.tr/models/thin/");
  });
});

describe("Open Graph, Twitter and provenance", () => {
  it("emits website tags with url, site name and locale", () => {
    const md = buildMetadata("en", meta(REFS.pricing, { title: "AI API pricing" }));
    expect(md.openGraph).toMatchObject({
      type: "website",
      url: "https://openai.com.tr/pricing/",
      siteName: "Model Ledger",
      locale: "en_US",
      alternateLocale: ["tr_TR"],
      title: "AI API pricing",
      description: DESC,
    });
    expect(md.twitter).toMatchObject({ card: "summary", title: "AI API pricing" });
    expect(md.openGraph?.images).toBeUndefined();
    expect(md.twitter?.images).toBeUndefined();
    expect(md.publisher).toBe("Model Ledger");
    expect(md.authors).toBeUndefined();
  });

  it("emits article tags for posts, with the publication (not an invented person) as author", () => {
    const md = buildMetadata("tr", meta(REFS.postPairFromTr, {
      article: { publishedTime: "2026-12-20", modifiedTime: "2026-12-22", section: "API fiyatları", tags: ["API fiyatları", "Karşılaştırmalar"] },
    }));
    expect(md.openGraph).toMatchObject({
      type: "article",
      publishedTime: "2026-12-20",
      modifiedTime: "2026-12-22",
      section: "API fiyatları",
      tags: ["API fiyatları", "Karşılaştırmalar"],
    });
    expect(md.authors).toEqual([{ name: "Model Ledger", url: "https://openai.com.tr/tr/about/" }]);
  });

  it("emits og:image and a large Twitter card only when an image is given", () => {
    const image = { url: "https://openai.com.tr/og/x.png", width: 1200, height: 630, alt: "Alt text" };
    const md = buildMetadata("en", meta(REFS.company, { image }));
    expect(md.openGraph?.images).toEqual([image]);
    expect(md.twitter).toMatchObject({ card: "summary_large_image", images: [image] });
  });
});

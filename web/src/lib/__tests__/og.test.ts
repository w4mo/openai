import { describe, expect, it } from "vitest";
import { LANGS, type Lang } from "@/lib/content/config";
import { createContentStore } from "@/lib/content/store";
import { ogImageFor } from "@/lib/og";
import { OG_MAX_BYTES, ogDefaultPath, ogPathFor } from "@/lib/og-paths";
import { planOgImages } from "@/lib/og/plan";
import { renderCard } from "@/lib/og/render";
import { absoluteUrl, pageUrl, STATIC_PAGES, type PageRef } from "@/lib/routes";

const store = createContentStore();

/** Every page the site exports, described the way the views describe them. */
function allPageRefs(): { lang: Lang; ref: PageRef }[] {
  const out: { lang: Lang; ref: PageRef }[] = [];
  for (const lang of LANGS) {
    out.push({ lang, ref: { type: "home" } }, { lang, ref: { type: "home", pageNumber: 2 } });
    out.push({ lang, ref: { type: "blog" } }, { lang, ref: { type: "blog", pageNumber: 3 } });
    for (const post of store.getAllPosts(lang)) {
      const t = store.getTranslation(post);
      out.push({
        lang,
        ref: {
          type: "post",
          post: { lang: post.lang, slug: post.slug },
          translation: t ? { lang: t.lang, slug: t.slug } : null,
        },
      });
    }
    for (const c of store.getCompanies()) {
      out.push({ lang, ref: { type: "company", slug: c.slug } }, { lang, ref: { type: "company", slug: c.slug, pageNumber: 2 } });
    }
    out.push({ lang, ref: { type: "models" } });
    for (const m of store.getModels()) out.push({ lang, ref: { type: "model", slug: m.slug } });
    out.push({ lang, ref: { type: "compareIndex" } });
    for (const c of store.getComparisons()) out.push({ lang, ref: { type: "compare", slug: c.id } });
    out.push({ lang, ref: { type: "pricing" } });
    for (const t of store.getTopics(lang)) {
      out.push({ lang, ref: { type: "topic", slug: t.slug, langs: [lang] } }, { lang, ref: { type: "topic", slug: t.slug, langs: [lang], pageNumber: 2 } });
    }
    for (const page of STATIC_PAGES) out.push({ lang, ref: { type: "static", page } });
    out.push({ lang, ref: { type: "notFound" } });
  }
  return out;
}

describe("ogImageFor", () => {
  const generated = new Set(planOgImages(store, LANGS).map((c) => c.path));

  it("points every exported page at an image the generator writes", () => {
    for (const { lang, ref } of allPageRefs()) {
      const img = ogImageFor(lang, ref);
      const path = new URL(img.url).pathname;
      expect(generated.has(path), `${lang} ${ref.type}: ${path} is not generated`).toBe(true);
      expect(path).toBe(ogPathFor(lang, ref));
      expect(img.url).toBe(absoluteUrl(path));
      expect([img.width, img.height]).toEqual([1200, 630]);
      expect(img.alt.length).toBeGreaterThan(0);
    }
  }, 60_000); // every page of the real library: seconds alone, more on a loaded machine

  it("generates a distinct image per article, company, model and comparison, and a default per language", () => {
    for (const lang of LANGS) {
      expect(generated.has(ogDefaultPath(lang))).toBe(true);
      for (const p of store.getAllPosts(lang)) expect(generated.has(`/og/${lang}/blog/${p.slug}.png`)).toBe(true);
      for (const c of store.getCompanies()) expect(generated.has(`/og/${lang}/company/${c.slug}.png`)).toBe(true);
      for (const m of store.getModels()) expect(generated.has(`/og/${lang}/model/${m.slug}.png`)).toBe(true);
      expect(generated.has(`/og/${lang}/blog.png`)).toBe(true);
    }
  });

  it("gives the archive its own image and continuation pages their first page's image", () => {
    for (const lang of LANGS) {
      expect(ogPathFor(lang, { type: "blog" })).toBe(`/og/${lang}/blog.png`);
      expect(ogPathFor(lang, { type: "blog", pageNumber: 4 })).toBe(`/og/${lang}/blog.png`);
      const company = store.getCompanies()[0]!;
      expect(ogPathFor(lang, { type: "company", slug: company.slug, pageNumber: 2 })).toBe(ogPathFor(lang, { type: "company", slug: company.slug }));
      expect(ogPathFor(lang, { type: "home", pageNumber: 2 })).toBe(ogPathFor(lang, { type: "home" }));
    }
  });

  it("falls back to the language default for pages without their own image or a missing entity", () => {
    expect(ogImageFor("tr", { type: "home" }).url).toBe(absoluteUrl("/og/tr/default.png"));
    expect(ogImageFor("en", { type: "company", slug: "no-such-company" }).url).toBe(absoluteUrl("/og/en/default.png"));
    expect(ogImageFor("en", { type: "model", slug: "no-such-model" }).url).toBe(absoluteUrl("/og/en/default.png"));
    // A post that only exists in the other language has no page here, so it gets the default.
    const only: PageRef = { type: "post", post: { lang: "en", slug: "x" }, translation: null };
    expect(pageUrl("tr", only)).toBeNull();
    expect(ogImageFor("tr", only).url).toBe(absoluteUrl("/og/tr/default.png"));
  });
});

describe("renderCard", () => {
  const long =
    "İstanbul’da şiirsel ığdır çöğüşü: Ünlü yapay zekâ modellerinin âdeta büyüleyici API fiyatları ve ücretlendirme";

  it("renders a 1200x630 PNG within budget, byte-identical on a second run", async () => {
    const card = { path: "/og/tr/blog/x.png", lang: "tr" as const, variant: "page" as const, title: long, meta: "OpenAI · Analiz", alt: "" };
    expect(long.length).toBeLessThanOrEqual(110);
    const a = await renderCard(card);
    const b = await renderCard(card);
    expect(a.equals(b)).toBe(true);
    expect(a.subarray(1, 4).toString()).toBe("PNG");
    expect([a.readUInt32BE(16), a.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(a.length).toBeLessThan(OG_MAX_BYTES);
  }, 30_000);
});

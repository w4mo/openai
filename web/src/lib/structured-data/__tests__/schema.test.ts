import { describe, expect, it } from "vitest";
import {
  buildPageGraph,
  ids,
  toDateTime,
  translationRelation,
  type JsonLdNode,
  type PageGraphInput,
} from "../schema";
import { serializeJsonLd } from "../serialize";

const O = "https://openai.com.tr";
const HOSTILE = `</script><script>alert("x")</script> <!-- & \u2028\u2029 'q' İş ğ`;

const byType = (g: { "@graph": JsonLdNode[] }, t: string) => g["@graph"].filter((n) => n["@type"] === t);
const node = (g: { "@graph": JsonLdNode[] }, id: string) => g["@graph"].find((n) => n["@id"] === id);

const acme = { href: "/acme/", name: "Acme AI", website: "https://acme.example.com" };

function articleInput(overrides: Partial<PageGraphInput> = {}): PageGraphInput {
  return {
    lang: "en",
    path: "/blog/hello/",
    type: "WebPage",
    name: "Hello",
    description: "Standfirst.",
    crumbs: [{ label: "Home", href: "/" }, { label: "Acme AI", href: "/acme/" }, { label: "Pricing" }],
    article: {
      headline: "Hello",
      description: "Standfirst.",
      image: { url: `${O}/og/en/blog/hello.png`, width: 1200, height: 630 },
      datePublished: "2026-12-01",
      dateModified: "2026-12-02",
      wordCount: 812,
      topics: ["API pricing", "Models"],
      about: [{ kind: "company", ...acme }, { kind: "model", href: "/models/rocket-1/", name: "Rocket 1", company: acme }],
      sources: [{ title: "Docs", url: "https://acme.example.com/docs", publisher: "Acme AI" }],
      translation: { href: "/tr/blog/merhaba/", relation: "workTranslation" },
    },
    ...overrides,
  };
}

describe("serializeJsonLd", () => {
  it("escapes everything that could end the script element, and round-trips", () => {
    const value = { name: HOSTILE, nested: [{ headline: "a</SCRIPT>b" }] };
    const out = serializeJsonLd(value);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(out.toLowerCase()).not.toContain("</script");
    expect(out).toContain("\\u003c/script\\u003e");
    expect(out).toContain("\\u0026");
    expect(out).toContain("\\u2028");
    expect(JSON.parse(out)).toEqual(value);
  });

  it("keeps Turkish characters as-is", () => {
    expect(serializeJsonLd({ n: "Ağ İşçi ş ı" })).toBe('{"n":"Ağ İşçi ş ı"}');
  });

  it("rejects non-JSON values", () => {
    expect(() => serializeJsonLd(undefined)).toThrow();
  });
});

describe("buildPageGraph: every page", () => {
  it("is one graph with unique ids, the publisher, the site and the page", () => {
    const g = buildPageGraph({ lang: "en", path: "/models/", type: "CollectionPage", name: "Models" });
    expect(Object.keys(g)).toEqual(["@context", "@graph"]);
    expect(g["@context"]).toBe("https://schema.org");
    const idsInGraph = g["@graph"].map((n) => n["@id"]);
    expect(new Set(idsInGraph).size).toBe(idsInGraph.length);
    const pub = node(g, `${O}/#organization`)!;
    expect(pub).toMatchObject({ "@type": "Organization", name: "Model Ledger", url: `${O}/` });
    expect(pub).not.toHaveProperty("sameAs");
    expect(pub.logo).toMatchObject({ url: `${O}/logo.png`, width: 600, height: 600 });
    expect(node(g, `${O}/#website`)).toMatchObject({ "@type": "WebSite", inLanguage: "en", publisher: { "@id": `${O}/#organization` } });
    expect(node(g, `${O}/models/#webpage`)).toMatchObject({
      "@type": "CollectionPage",
      url: `${O}/models/`,
      inLanguage: "en",
      isPartOf: { "@id": `${O}/#website` },
    });
  });

  it("marks the Turkish tree as its own WebSite in Turkish, part of the root site, same publisher", () => {
    const g = buildPageGraph({ lang: "tr", path: "/tr/models/", type: "CollectionPage", name: "Modeller" });
    expect(node(g, `${O}/tr/#website`)).toMatchObject({
      "@type": "WebSite",
      url: `${O}/tr/`,
      inLanguage: "tr",
      publisher: { "@id": `${O}/#organization` },
      isPartOf: { "@id": `${O}/#website` },
    });
    expect(node(g, `${O}/tr/models/#webpage`)).toMatchObject({ isPartOf: { "@id": `${O}/tr/#website` }, inLanguage: "tr" });
    expect(byType(g, "Organization")).toHaveLength(1);
  });

  it("builds breadcrumbs from exactly the visible crumbs; only linked crumbs get an item", () => {
    const g = buildPageGraph(articleInput());
    const [trail] = byType(g, "BreadcrumbList");
    expect(trail.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: `${O}/` },
      { "@type": "ListItem", position: 2, name: "Acme AI", item: `${O}/acme/` },
      { "@type": "ListItem", position: 3, name: "Pricing" },
    ]);
    expect(node(g, `${O}/blog/hello/#webpage`)!.breadcrumb).toEqual({ "@id": trail["@id"] });
  });

  it("omits the breadcrumb and list nodes when there are none", () => {
    const g = buildPageGraph({ lang: "en", path: "/", type: "CollectionPage", name: "Model Ledger", crumbs: [], list: [] });
    expect(byType(g, "BreadcrumbList")).toHaveLength(0);
    expect(byType(g, "ItemList")).toHaveLength(0);
    expect(node(g, `${O}/#webpage`)).not.toHaveProperty("mainEntity");
  });

  it("lists a list page's items in order as its mainEntity", () => {
    const g = buildPageGraph({
      lang: "en",
      path: "/",
      type: "CollectionPage",
      name: "Model Ledger",
      list: [{ name: "A", href: "/blog/a/" }, { name: "B", href: "/blog/b/" }],
    });
    const [l] = byType(g, "ItemList");
    expect(l).toMatchObject({ numberOfItems: 2, itemListElement: [{ position: 1, url: `${O}/blog/a/`, name: "A" }, { position: 2, url: `${O}/blog/b/` }] });
    expect(node(g, `${O}/#webpage`)!.mainEntity).toEqual({ "@id": l["@id"] });
  });
});

describe("buildPageGraph: articles", () => {
  const g = buildPageGraph(articleInput());
  const [a] = byType(g, "Article");

  it("carries the article's own facts", () => {
    expect(a).toMatchObject({
      "@id": `${O}/blog/hello/#article`,
      url: `${O}/blog/hello/`,
      headline: "Hello",
      datePublished: "2026-12-01T00:00:00+03:00",
      dateModified: "2026-12-02T00:00:00+03:00",
      inLanguage: "en",
      wordCount: 812,
      mainEntityOfPage: { "@id": `${O}/blog/hello/#webpage` },
      articleSection: "API pricing",
      keywords: ["API pricing", "Models"],
      publishingPrinciples: `${O}/methodology/`,
    });
    expect(a.image).toEqual([{ "@type": "ImageObject", url: `${O}/og/en/blog/hello.png`, contentUrl: `${O}/og/en/blog/hello.png`, width: 1200, height: 630 }]);
  });

  it("is authored and published by the organisation, never a person", () => {
    expect(a.author).toEqual([{ "@id": `${O}/#organization` }]);
    expect(a.publisher).toEqual({ "@id": `${O}/#organization` });
    expect(JSON.stringify(g)).not.toContain('"Person"');
  });

  it("links covered companies and models as distinct entities, never the publisher", () => {
    expect(a.about).toEqual([{ "@id": `${O}/acme/#company` }, { "@id": `${O}/models/rocket-1/#model` }]);
    expect(node(g, `${O}/acme/#company`)).toEqual({
      "@type": "Organization",
      "@id": `${O}/acme/#company`,
      name: "Acme AI",
      url: "https://acme.example.com",
      sameAs: ["https://acme.example.com"],
    });
    expect(node(g, `${O}/models/rocket-1/#model`)).toMatchObject({ "@type": "CreativeWork", creator: { "@id": `${O}/acme/#company` } });
    expect(ids.company("/acme/")).not.toBe(ids.publisher());
  });

  it("cites the listed sources and links the translation", () => {
    expect(a.citation).toEqual([
      { "@type": "CreativeWork", name: "Docs", url: "https://acme.example.com/docs", publisher: { "@type": "Organization", name: "Acme AI" } },
    ]);
    expect(a.workTranslation).toEqual({ "@id": `${O}/tr/blog/merhaba/#article` });
    expect(a).not.toHaveProperty("translationOfWork");
  });

  it("emits no rating, review, offer, product or FAQ markup", () => {
    expect(JSON.stringify(g)).not.toMatch(/aggregateRating|"review"|"offers"|"Product"|FAQPage|SoftwareApplication/);
  });

  it("serialises hostile titles safely", () => {
    const hostile = buildPageGraph(articleInput({ name: HOSTILE, article: { ...articleInput().article!, headline: HOSTILE } }));
    const out = serializeJsonLd(hostile);
    expect(out.toLowerCase()).not.toContain("</script");
    expect(byType(JSON.parse(out), "Article")[0].headline).toBe(HOSTILE);
  });
});

describe("buildPageGraph: entity pages", () => {
  it("company page: ItemPage whose mainEntity is the covered company", () => {
    const g = buildPageGraph({
      lang: "tr",
      path: "/tr/acme/",
      type: "ItemPage",
      name: "Acme AI",
      about: [{ kind: "company", href: "/tr/acme/", name: "Acme AI", website: "https://acme.example.com" }],
      mainEntity: "about",
    });
    const page = node(g, `${O}/tr/acme/#webpage`)!;
    expect(page.mainEntity).toEqual({ "@id": `${O}/tr/acme/#company` });
    expect(node(g, `${O}/#organization`)!.name).toBe("Model Ledger");
  });

  it("keeps a covered company to name, url and sameAs, so Google does not read it as the site's own Organization", () => {
    const g = buildPageGraph({ lang: "en", path: "/acme/", type: "ItemPage", name: "Acme AI", about: [{ kind: "company", ...acme }], mainEntity: "about" });
    expect(Object.keys(node(g, `${O}/acme/#company`)!).sort()).toEqual(["@id", "@type", "name", "sameAs", "url"]);
  });

  it("about page: AboutPage about the publisher", () => {
    const g = buildPageGraph({ lang: "en", path: "/about/", type: "AboutPage", name: "About Model Ledger", mainEntity: "publisher" });
    expect(node(g, `${O}/about/#webpage`)).toMatchObject({ "@type": "AboutPage", mainEntity: { "@id": `${O}/#organization` }, about: { "@id": `${O}/#organization` } });
  });
});

describe("toDateTime", () => {
  it("gives bare dates the start of the day in Europe/Istanbul and keeps full datetimes", () => {
    expect(toDateTime("2026-12-01")).toBe("2026-12-01T00:00:00+03:00");
    expect(toDateTime("2026-12-01T09:30:00+03:00")).toBe("2026-12-01T09:30:00+03:00");
  });

  it("never emits a date after the build instant (fixed clocks on both sides of midnight UTC)", () => {
    // 00:30 on the 23rd in Istanbul, 21:30Z on the 22nd: today's date is already in the past.
    expect(toDateTime("2026-12-23", Date.parse("2026-12-22T21:30:00Z"))).toBe("2026-12-23T00:00:00+03:00");
    // 23:30 on the 22nd in Istanbul: the 23rd is tomorrow, clamped to now.
    expect(toDateTime("2026-12-23", Date.parse("2026-12-22T20:30:00Z"))).toBe("2026-12-22T23:30:00+03:00");
    expect(toDateTime("2026-12-23", Date.parse("2026-12-23T00:30:00Z"))).toBe("2026-12-23T00:00:00+03:00");
  });
});

describe("translationRelation", () => {
  it("makes the earlier version the original, English on a tie, and is reciprocal", () => {
    const en = { lang: "en" as const, publishedAt: "2026-12-02" };
    const tr = { lang: "tr" as const, publishedAt: "2026-12-01" };
    expect(translationRelation(tr, en)).toBe("workTranslation");
    expect(translationRelation(en, tr)).toBe("translationOfWork");
    const trSame = { lang: "tr" as const, publishedAt: "2026-12-02" };
    expect(translationRelation(en, trSame)).toBe("workTranslation");
    expect(translationRelation(trSame, en)).toBe("translationOfWork");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  absoluteUrl,
  alternateLangUrl,
  companyUrl,
  compareIndexUrl,
  compareSlugUrl,
  compareUrl,
  homeUrl,
  indexableLangs,
  modelUrl,
  modelsUrl,
  pageNumberOf,
  pageUrl,
  postUrl,
  pricingUrl,
  siteUrl,
  staticPageUrl,
  topicUrl,
  type PageRef,
} from "../routes";

afterEach(() => vi.unstubAllEnvs());

describe("URL builders", () => {
  it("build English URLs at the root and Turkish under /tr, always with a trailing slash", () => {
    expect(homeUrl("en")).toBe("/");
    expect(homeUrl("tr")).toBe("/tr/");
    expect(postUrl({ lang: "en", slug: "some-post" })).toBe("/blog/some-post/");
    expect(postUrl({ lang: "tr", slug: "bir-yazi" })).toBe("/tr/blog/bir-yazi/");
    expect(companyUrl("en", "acme")).toBe("/acme/");
    expect(companyUrl("tr", "acme")).toBe("/tr/acme/");
    expect(modelsUrl("en")).toBe("/models/");
    expect(modelsUrl("tr")).toBe("/tr/models/");
    expect(modelUrl("en", "acme-one")).toBe("/models/acme-one/");
    expect(modelUrl("tr", "acme-one")).toBe("/tr/models/acme-one/");
    expect(compareIndexUrl("en")).toBe("/compare/");
    expect(compareIndexUrl("tr")).toBe("/tr/compare/");
    expect(pricingUrl("en")).toBe("/pricing/");
    expect(pricingUrl("tr")).toBe("/tr/pricing/");
    expect(topicUrl("en", "api-pricing")).toBe("/topics/api-pricing/");
    expect(topicUrl("tr", "api-pricing")).toBe("/tr/topics/api-pricing/");
    expect(staticPageUrl("en", "about")).toBe("/about/");
    expect(staticPageUrl("tr", "methodology")).toBe("/tr/methodology/");
    expect(staticPageUrl("tr", "corrections")).toBe("/tr/corrections/");
  });

  it("orders compare pairs canonically", () => {
    expect(compareUrl("en", "beta", "acme")).toBe("/compare/acme-vs-beta/");
    expect(compareUrl("en", "acme", "beta")).toBe("/compare/acme-vs-beta/");
    expect(compareUrl("tr", "beta", "acme")).toBe("/tr/compare/acme-vs-beta/");
    expect(compareSlugUrl("tr", "acme-vs-beta")).toBe("/tr/compare/acme-vs-beta/");
  });

  it("rejects empty or slash-containing segments", () => {
    expect(() => companyUrl("en", "")).toThrow();
    expect(() => modelUrl("en", "a/b")).toThrow();
  });
});

describe("absoluteUrl", () => {
  it("defaults to https://openai.com.tr", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect(siteUrl()).toBe("https://openai.com.tr");
    expect(absoluteUrl("/tr/blog/x/")).toBe("https://openai.com.tr/tr/blog/x/");
  });

  it("uses NEXT_PUBLIC_SITE_URL without doubling slashes", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000/");
    expect(absoluteUrl("/")).toBe("http://localhost:3000/");
  });

  it("requires a root-relative path", () => {
    expect(() => absoluteUrl("blog/x/")).toThrow();
  });
});

describe("alternateLangUrl / pageUrl", () => {
  const en = { lang: "en" as const, slug: "english-slug" };
  const tr = { lang: "tr" as const, slug: "turkce-slug" };

  it("maps a post to its translation, or null without one", () => {
    expect(alternateLangUrl("en", { type: "post", post: en, translation: tr })).toBe("/tr/blog/turkce-slug/");
    expect(alternateLangUrl("tr", { type: "post", post: tr, translation: en })).toBe("/blog/english-slug/");
    expect(alternateLangUrl("en", { type: "post", post: en, translation: null })).toBeNull();
    expect(pageUrl("en", { type: "post", post: en, translation: tr })).toBe("/blog/english-slug/");
  });

  it("maps entity and section pages to the same path in the other language", () => {
    const cases: [PageRef, string, string][] = [
      [{ type: "home" }, "/", "/tr/"],
      [{ type: "company", slug: "acme" }, "/acme/", "/tr/acme/"],
      [{ type: "models" }, "/models/", "/tr/models/"],
      [{ type: "model", slug: "m" }, "/models/m/", "/tr/models/m/"],
      [{ type: "compareIndex" }, "/compare/", "/tr/compare/"],
      [{ type: "compare", slug: "a-vs-b" }, "/compare/a-vs-b/", "/tr/compare/a-vs-b/"],
      [{ type: "pricing" }, "/pricing/", "/tr/pricing/"],
      [{ type: "topic", slug: "t", langs: ["en", "tr"] }, "/topics/t/", "/tr/topics/t/"],
      [{ type: "static", page: "about" }, "/about/", "/tr/about/"],
    ];
    for (const [page, enUrl, trUrl] of cases) {
      expect(alternateLangUrl("tr", page)).toBe(enUrl);
      expect(alternateLangUrl("en", page)).toBe(trUrl);
    }
  });

  it("maps a topic to the other language only when the topic page exists there", () => {
    const enOnly: PageRef = { type: "topic", slug: "t", langs: ["en"] };
    const trOnly: PageRef = { type: "topic", slug: "t", langs: ["tr"] };
    expect(alternateLangUrl("en", enOnly)).toBeNull();
    expect(alternateLangUrl("tr", trOnly)).toBeNull();
    expect(alternateLangUrl("tr", enOnly)).toBe("/topics/t/");
    expect(alternateLangUrl("en", trOnly)).toBe("/tr/topics/t/");
    expect(pageUrl("en", enOnly)).toBe("/topics/t/");
    expect(pageUrl("tr", enOnly)).toBeNull();
  });

  it("has no alternate for the 404 page", () => {
    expect(alternateLangUrl("en", { type: "notFound" })).toBeNull();
  });
});

describe("pagination and indexable languages", () => {
  it("builds /page/N/ URLs past the first page and plain URLs for page 1", () => {
    expect(pageUrl("en", { type: "home", pageNumber: 1 })).toBe("/");
    expect(pageUrl("en", { type: "home", pageNumber: 2 })).toBe("/page/2/");
    expect(pageUrl("tr", { type: "company", slug: "acme", pageNumber: 3 })).toBe("/tr/acme/page/3/");
    expect(pageUrl("tr", { type: "topic", slug: "t", langs: ["en"], pageNumber: 2 })).toBeNull();
    expect(pageNumberOf({ type: "models", pageNumber: 4 })).toBe(4);
    expect(pageNumberOf({ type: "pricing" })).toBe(1);
    expect(() => pageUrl("en", { type: "home", pageNumber: 0 })).toThrow();
    expect(() => pageUrl("en", { type: "home", pageNumber: 1.5 })).toThrow();
  });

  it("switches language to the first page of the list", () => {
    expect(alternateLangUrl("en", { type: "topic", slug: "t", langs: ["en", "tr"], pageNumber: 2 })).toBe("/tr/topics/t/");
  });

  it("lists the languages where a page exists and is not thin", () => {
    expect(indexableLangs({ type: "home" })).toEqual(["en", "tr"]);
    expect(indexableLangs({ type: "notFound" })).toEqual([]);
    expect(indexableLangs({ type: "topic", slug: "t", langs: ["tr"] })).toEqual(["tr"]);
    expect(indexableLangs({ type: "model", slug: "m", thinLangs: ["en"] })).toEqual(["tr"]);
    expect(indexableLangs({ type: "post", post: { lang: "en", slug: "a" }, translation: null })).toEqual(["en"]);
  });
});

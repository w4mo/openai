import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listInternalLinks } from "../internal-links";
import { readContent, validateContent, type ContentIssue } from "../repository";
import { buildSiteIndex } from "../site-index";
import { company, createFixture, mdx, model, now, validFrontmatter, type Fixture } from "./fixtures";

let fx: Fixture;
beforeEach(() => {
  fx = createFixture();
});
afterEach(() => fx.cleanup());

const read = () => readContent({ root: fx.root, now, includeDrafts: false });
// Link validation only: the fixture posts are not meant to pass the content quality gate.
const errors = () => validateContent({ root: fx.root, now, includeDrafts: false, quality: false }).filter((i) => i.severity === "error");
const bodyErrors = (file: RegExp) => errors().filter((i: ContentIssue) => file.test(i.file) && i.field === "body");

/** An en post (and a tr one with the same key unless `tr: false`). */
function post(slug: string, body: string, fm: Record<string, unknown> = {}, lang: "en" | "tr" = "en") {
  fx.write(`posts/${lang}/${slug}.mdx`, mdx(validFrontmatter({ translationKey: slug, lang, ...fm }), body));
}

describe("internal link validation (validateContent)", () => {
  it("accepts root-relative links to indexable pages of the same language, fragments and external links", () => {
    post("other", "Other post.");
    post(
      "links",
      [
        "See [pricing](/pricing/), [the other post](/blog/other/), [ACME](/acme/), [models](/models/),",
        "[the archive](/blog/), [a topic](/topics/pricing/), [a section](#section) and [an outside page](https://example.org/x).",
      ].join("\n"),
    );
    expect(errors()).toEqual([]);
  });

  it("a broken internal link is an error naming file and line", () => {
    post("broken", "First line.\n\nSee [this](/blog/no-such-post/).");
    const errs = bodyErrors(/posts\/en\/broken\.mdx$/);
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toMatch(/broken internal link `\/blog\/no-such-post\/`/);
    // Frontmatter (validFrontmatter, stringified) + blank line + 2 body lines.
    const file = mdx(validFrontmatter({ translationKey: "broken" }), "First line.\n\nSee [this](/blog/no-such-post/).");
    expect(errs[0].line).toBe(file.split("\n").findIndex((l) => l.includes("/blog/no-such-post/")) + 1);
  });

  it("malformed internal links: missing slash, relative, absolute on the site origin, query", () => {
    post("bad", "[a](/pricing) [b](blog/x/) [c](https://openai.com.tr/pricing/) [d](/pricing/?x=1)");
    const messages = bodyErrors(/bad\.mdx$/).map((i) => i.message);
    expect(messages).toEqual([
      expect.stringMatching(/must end with a slash/),
      expect.stringMatching(/relative internal link/),
      expect.stringMatching(/absolute URL/),
      expect.stringMatching(/query string/),
    ]);
  });

  it("cross-language links are errors", () => {
    post("en-post", "See [Turkish](/tr/pricing/).");
    expect(bodyErrors(/en-post\.mdx$/)[0].message).toMatch(/points to the Turkish site/);
  });

  it("links to a noindex (thin) model page are errors; the thin page is not auto-linked either", () => {
    // beta-one: no price, dates or context, and no post lists it -> thin in both languages.
    post("thin", "See [beta one](/models/beta-one/). Also beta-one in prose.", { companies: ["acme"], models: ["acme-one"] });
    const errs = bodyErrors(/thin\.mdx$/);
    expect(errs.map((e) => e.message)).toEqual([expect.stringMatching(/noindex page/)]);
  });

  it("a draft is not a link target in production", () => {
    post("draft-target", "Draft.", { draft: true });
    post("linker", "See [draft](/blog/draft-target/).");
    expect(bodyErrors(/linker\.mdx$/)[0].message).toMatch(/broken internal link/);
  });

  it("reserved post slug `page` is rejected", () => {
    post("page", "x");
    expect(errors().some((i) => /posts\/en\/page\.mdx$/.test(i.file) && i.field === "slug")).toBe(true);
  });
});

describe("aliases validation", () => {
  it("an alias repeating its own name, or clashing with another entity, is an error", () => {
    fx.write("entities/companies/acme.json", company("acme", { aliases: ["ACME"] }));
    fx.write("entities/models/beta-one.json", model("beta-one", "beta", { aliases: ["acme-one"] }));
    const errs = errors();
    expect(errs.some((i) => /acme\.json$/.test(i.file) && i.field === "aliases.0" && /repeats the name/.test(i.message))).toBe(true);
    expect(errs.some((i) => /beta-one\.json$/.test(i.file) && i.field === "aliases" && /also used by/.test(i.message))).toBe(true);
  });

  it("valid aliases pass", () => {
    fx.write("entities/models/acme-one.json", model("acme-one", "acme", { aliases: ["Acme 1"] }));
    expect(errors()).toEqual([]);
  });
});

describe("listInternalLinks", () => {
  it("returns distinct resolved targets, manual and automatic, without the post itself", () => {
    post("other", "Other.");
    post("self", "ACME makes acme-one. [Other](/blog/other/), [again](/blog/other/), [me](/blog/self/), [out](https://x.test/).");
    const snap = read();
    const p = snap.posts.find((q) => q.slug === "self")!;
    const links = listInternalLinks(p, snap);
    expect(links.map((l) => [l.path, l.auto])).toEqual([
      ["/acme/", true],
      ["/models/acme-one/", true],
      ["/blog/other/", false],
    ]);
    expect(links[2].line).toBeGreaterThan(1);
  });

  it("works on a snapshot without a prebuilt index (drafts excluded)", () => {
    post("plain", "ACME only.");
    const snap = read();
    const { siteIndex: _ignored, ...withoutIndex } = snap;
    void _ignored;
    expect(listInternalLinks(snap.posts[0], withoutIndex).map((l) => l.path)).toEqual(["/acme/"]);
  });
});

describe("site index", () => {
  it("lists continuation pages for long lists and marks thin model pages noindex", () => {
    for (let i = 0; i < 21; i++) post(`p-${String(i).padStart(2, "0")}`, "Text.", { publishedAt: `2026-11-${String(i + 1).padStart(2, "0")}`, updatedAt: "2026-12-01" });
    const snap = read();
    const index = buildSiteIndex({ ...snap, posts: snap.posts });
    expect(index.get("en", "/page/2/")?.indexable).toBe(true);
    expect(index.get("en", "/page/3/")).toBeUndefined();
    expect(index.get("en", "/acme/page/2/")?.indexable).toBe(true);
    expect(index.get("en", "/topics/pricing/page/2/")?.indexable).toBe(true);
    expect(index.get("en", "/blog/page/2/")).toBeUndefined(); // archive pages hold 50
    expect(index.get("en", "/models/beta-one/")?.indexable).toBe(false);
    expect(index.get("en", "/models/acme-one/")?.indexable).toBe(true);
    expect(index.get("tr", "/page/2/")).toBeUndefined();
  });
});

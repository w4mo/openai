import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getContentRoot } from "../config";
import { ContentValidationError, validateContent, type ContentIssue } from "../repository";
import { createContentStore } from "../store";
import { company, createFixture, mdx, model, now, validFrontmatter, writePair, type Fixture } from "./fixtures";

let fx: Fixture;
beforeEach(() => {
  fx = createFixture();
});
afterEach(() => fx.cleanup());

const validate = () => validateContent({ root: fx.root, now, quality: false });
const errors = () => validate().filter((i) => i.severity === "error");
const warnings = () => validate().filter((i) => i.severity === "warning");
const has = (list: ContentIssue[], file: RegExp, field: string | undefined, message: RegExp) =>
  list.some((i) => file.test(i.file) && i.field === field && message.test(i.message));

describe("validateContent", () => {
  it("passes a valid translated pair with no issues", () => {
    writePair(fx, "good-post", "iyi-yazi");
    expect(validate()).toEqual([]);
  });

  it("reports schema errors with file and field", () => {
    fx.write("posts/en/bad.mdx", mdx(validFrontmatter({ description: "short" })));
    expect(has(errors(), /posts\/en\/bad\.mdx$/, "description", /at least 50/)).toBe(true);
  });

  it("reports unknown company, model and topic references", () => {
    writePair(fx, "refs", "refs-tr", { companies: ["nope"], models: ["ghost"], topics: ["pricing", "unregistered"] });
    const errs = errors();
    expect(has(errs, /refs\.mdx$/, "companies.0", /unknown company `nope`/)).toBe(true);
    expect(has(errs, /refs\.mdx$/, "models.0", /unknown model `ghost`/)).toBe(true);
    expect(has(errs, /refs\.mdx$/, "topics.1", /unknown topic `unregistered`/)).toBe(true);
  });

  describe("replacedBy", () => {
    const rb = (modelId: string, sourceUrl = "https://acme.test/deprecations") => ({ status: "retired", replacedBy:{ modelId, sourceUrl } });
    const setup = () => {
      fx.write("entities/models/old.json", model("old", "acme", rb("acme-one")));
    };

    it("accepts a replacement that exists and is sourced on the company's official domain", () => {
      setup();
      expect(errors()).toEqual([]);
    });

    it("accepts a subdomain of the official domain", () => {
      fx.write("entities/models/old.json", model("old", "acme", rb("acme-one", "https://docs.acme.test/deprecations")));
      expect(errors()).toEqual([]);
    });

    it("only allows replacedBy on deprecated or retired models", () => {
      fx.write("entities/models/old.json", model("old", "acme", { ...rb("acme-one"), status: "current" }));
      expect(has(errors(), /old\.json$/, "replacedBy", /deprecated or retired/)).toBe(true);
    });

    it("reports an unknown replacement model", () => {
      fx.write("entities/models/old.json", model("old", "acme", rb("ghost")));
      expect(has(errors(), /old\.json$/, "replacedBy.modelId", /unknown model `ghost`/)).toBe(true);
    });

    it("reports a model that replaces itself", () => {
      fx.write("entities/models/old.json", model("old", "acme", rb("old")));
      expect(has(errors(), /old\.json$/, "replacedBy.modelId", /itself/)).toBe(true);
    });

    it("reports cycles, however long", () => {
      fx.write("entities/models/a.json", model("a", "acme", rb("b")));
      fx.write("entities/models/b.json", model("b", "acme", rb("c")));
      fx.write("entities/models/c.json", model("c", "acme", rb("a")));
      const errs = errors();
      for (const f of ["a", "b", "c"]) expect(has(errs, new RegExp(`${f}\\.json$`), "replacedBy.modelId", /cycle/)).toBe(true);
    });

    it("allows a chain that does not loop", () => {
      fx.write("entities/models/a.json", model("a", "acme", rb("b")));
      fx.write("entities/models/b.json", model("b", "acme", rb("acme-one")));
      expect(errors()).toEqual([]);
    });

    it("rejects a source that is not on the company's official domain", () => {
      fx.write("entities/models/old.json", model("old", "acme", rb("acme-one", "https://blog.example.org/post")));
      expect(has(errors(), /old\.json$/, "replacedBy.sourceUrl", /official domain/)).toBe(true);
    });

    it("honours officialDomains of the company", () => {
      fx.write("entities/companies/acme.json", company("acme", { officialDomains: ["acme-docs.test"] }));
      fx.write("entities/models/old.json", model("old", "acme", rb("acme-one", "https://acme-docs.test/x")));
      expect(errors()).toEqual([]);
    });
  });

  it("reports a model whose company does not exist", () => {
    fx.write("entities/models/orphan.json", model("orphan", "nobody"));
    expect(has(errors(), /orphan\.json$/, "companyId", /unknown company/)).toBe(true);
  });

  it("reports entity id/file name mismatch and duplicate slugs", () => {
    fx.write("entities/models/wrong-name.json", model("acme-two", "acme"));
    fx.write("entities/models/acme-dup.json", model("acme-dup", "acme", { slug: "acme-one" }));
    const errs = errors();
    expect(has(errs, /wrong-name\.json$/, "id", /must equal the file name/)).toBe(true);
    expect(has(errs, /acme-(dup|one)\.json$/, "slug", /duplicate slug `acme-one`/)).toBe(true);
  });

  it("reports invalid JSON and unexpected files", () => {
    fx.write("entities/topics/broken.json", "{ nope");
    fx.write("entities/topics/notes.yaml", "a: 1");
    fx.write("posts/en/draft.md", "x");
    fx.write("posts/de/x.mdx", "x");
    const errs = errors();
    expect(has(errs, /broken\.json$/, undefined, /invalid JSON/)).toBe(true);
    expect(has(errs, /notes\.yaml$/, undefined, /unexpected entry/)).toBe(true);
    expect(has(errs, /draft\.md$/, undefined, /unexpected entry/)).toBe(true);
    expect(has(errs, /posts\/de$/, undefined, /unexpected entry/)).toBe(true);
  });

  it("validates the slug from the file name", () => {
    fx.write("posts/en/Bad_Name.mdx", mdx(validFrontmatter()));
    expect(has(errors(), /Bad_Name\.mdx$/, "slug", /kebab-case/)).toBe(true);
  });

  it("reports lang/folder mismatch", () => {
    fx.write("posts/tr/yanlis-klasor.mdx", mdx(validFrontmatter({ lang: "en" })));
    expect(has(errors(), /yanlis-klasor\.mdx$/, "lang", /posts\/tr/)).toBe(true);
  });

  it("reports duplicate translationKey within a language", () => {
    writePair(fx, "first", "birinci", { translationKey: "same-key" });
    fx.write("posts/en/second.mdx", mdx(validFrontmatter({ translationKey: "same-key" })));
    expect(has(errors(), /second\.mdx$/, "translationKey", /duplicate translationKey `same-key` in en/)).toBe(true);
  });

  it("warns (not errors) when a translation is missing", () => {
    writePair(fx, "english-only", null);
    expect(errors()).toEqual([]);
    expect(has(warnings(), /english-only\.mdx$/, "translationKey", /no tr version/)).toBe(true);
  });

  it("warns on long titles and placeholder URLs", () => {
    const fm = validFrontmatter({ title: "x".repeat(80) });
    (fm.sources as { url: string }[])[0].url = "https://example.com/x";
    writePair(fx, "warned", null);
    fx.write("posts/en/warned.mdx", mdx(fm));
    expect(has(warnings(), /warned\.mdx$/, "title", /under 70/)).toBe(true);
    expect(has(warnings(), /warned\.mdx$/, "sources.0.url", /placeholder/)).toBe(true);
  });

  it("warns when a title over 60 characters has no seoTitle, and on descriptions over 160", () => {
    writePair(fx, "long", null);
    fx.write("posts/en/long.mdx", mdx(validFrontmatter({ title: "x".repeat(61), description: "d".repeat(161) })));
    expect(errors()).toEqual([]);
    expect(has(warnings(), /long\.mdx$/, "seoTitle", /add a seoTitle/)).toBe(true);
    expect(has(warnings(), /long\.mdx$/, "description", /161 characters/)).toBe(true);

    fx.write("posts/en/long.mdx", mdx(validFrontmatter({ title: "x".repeat(61), seoTitle: "Short title" })));
    expect(warnings().some((i) => i.field === "seoTitle")).toBe(false);
  });

  it("reports disallowed MDX constructs with file line numbers", () => {
    const fm = validFrontmatter();
    fx.write("posts/en/imp.mdx", mdx(fm, 'import x from "y"\n\ntext\n'));
    fx.write("posts/en/exp.mdx", mdx({ ...fm, translationKey: "exp" }, "export const a = 1\n"));
    fx.write("posts/en/expr.mdx", mdx({ ...fm, translationKey: "expr" }, "ok\n\n{process.env.X}\n"));
    const errs = errors();
    expect(has(errs, /imp\.mdx$/, "body", /import/)).toBe(true);
    expect(has(errs, /exp\.mdx$/, "body", /export/)).toBe(true);
    const expr = errs.find((i) => /expr\.mdx$/.test(i.file))!;
    expect(expr.message).toMatch(/expressions are not allowed/);
    // frontmatter has 24 lines + 2 fences + blank line, then "ok", blank, expression
    expect(expr.line).toBeGreaterThan(20);
  });

  it("reports a missing content root", () => {
    expect(validateContent({ root: `${fx.root}/missing` })[0].message).toMatch(/does not exist/);
  });
});

describe("content store", () => {
  const store = (includeDrafts = false) => createContentStore({ root: fx.root, now, includeDrafts });

  it("throws ContentValidationError on invalid content", () => {
    fx.write("posts/en/bad.mdx", mdx(validFrontmatter({ companies: ["nope"] })));
    expect(() => store()).toThrow(ContentValidationError);
    expect(() => store()).toThrow(/unknown company `nope`/);
  });

  it("lists posts newest first and hides drafts unless enabled", () => {
    writePair(fx, "old", "eski", { publishedAt: "2026-10-01", updatedAt: "2026-10-01" });
    writePair(fx, "new", "yeni", { publishedAt: "2026-12-10", updatedAt: "2026-12-10" });
    writePair(fx, "wip", "taslak", { draft: true });
    expect(store().getAllPosts("en").map((p) => p.slug)).toEqual(["new", "old"]);
    expect(store().getPost("en", "wip")).toBeNull();
    expect(store(true).getAllPosts("en").map((p) => p.slug)).toEqual(["new", "wip", "old"]);
    expect(store().getAllPosts("tr").map((p) => p.slug)).toEqual(["yeni", "eski"]);
  });

  it("computes word count and reading time", () => {
    writePair(fx, "words", null);
    const post = store().getPost("en", "words")!;
    expect(post.wordCount).toBe(9);
    expect(post.readingTimeMinutes).toBe(1);
    expect(post.lang).toBe("en");
    expect(post.slug).toBe("words");
  });

  it("pairs translations by translationKey across different slugs", () => {
    writePair(fx, "pricing-explained", "fiyatlandirma-aciklamasi", { translationKey: "pricing-explained" });
    writePair(fx, "lonely", null);
    const s = store();
    const en = s.getPost("en", "pricing-explained")!;
    const tr = s.getTranslation(en)!;
    expect(tr.slug).toBe("fiyatlandirma-aciklamasi");
    expect(tr.lang).toBe("tr");
    expect(s.getTranslation(tr)!.slug).toBe("pricing-explained");
    expect(s.getTranslation(s.getPost("en", "lonely")!)).toBeNull();
  });

  it("does not pair with a hidden draft translation", () => {
    fx.write("posts/en/pub.mdx", mdx(validFrontmatter({ translationKey: "k" })));
    fx.write("posts/tr/tas.mdx", mdx(validFrontmatter({ translationKey: "k", lang: "tr", draft: true })));
    expect(store().getTranslation(store().getPost("en", "pub")!)).toBeNull();
  });

  it("filters by company, model and topic; counts topics; looks up entities", () => {
    writePair(fx, "a", null, { companies: ["acme"], models: ["acme-one"], topics: ["pricing"] });
    writePair(fx, "b", null, { companies: ["beta"], models: ["beta-one"], topics: ["pricing", "safety"] });
    const s = store();
    expect(s.getPostsByCompany("en", "acme").map((p) => p.slug)).toEqual(["a"]);
    expect(s.getPostsByModel("en", "beta-one").map((p) => p.slug)).toEqual(["b"]);
    expect(s.getPostsByTopic("en", "pricing").map((p) => p.slug).sort()).toEqual(["a", "b"]);
    expect(s.getTopics("en")).toEqual([
      { slug: "pricing", name: "EN pricing", description: undefined, count: 2 },
      { slug: "safety", name: "EN safety", description: undefined, count: 1 },
    ]);
    expect(s.getTopics("tr")).toEqual([]);
    expect(s.getCompanies().map((c) => c.id)).toEqual(["acme", "beta"]);
    expect(s.getCompany("beta")!.name).toBe("BETA");
    expect(s.getCompany("nope")).toBeNull();
    expect(s.getModels().map((m) => m.id)).toEqual(["acme-one", "beta-one"]);
    expect(s.getModel("acme-one")!.companyId).toBe("acme");
    expect(s.getModelsByCompany("beta").map((m) => m.id)).toEqual(["beta-one"]);
  });

  it("returns related posts deterministically", () => {
    const d = (day: number) => ({ publishedAt: `2026-11-${String(day).padStart(2, "0")}`, updatedAt: `2026-11-${String(day).padStart(2, "0")}` });
    writePair(fx, "target", null, { companies: ["acme"], models: ["acme-one"], topics: ["pricing"], ...d(1) });
    writePair(fx, "same-company-model", null, { companies: ["acme"], models: ["acme-one"], topics: ["safety"], ...d(2) });
    writePair(fx, "same-topic-new", null, { companies: ["beta"], models: [], topics: ["pricing"], ...d(5) });
    writePair(fx, "same-topic-old", null, { companies: ["beta"], models: [], topics: ["pricing"], ...d(3) });
    writePair(fx, "unrelated", null, { companies: ["beta"], models: [], topics: ["benchmarks"], ...d(9) });
    const s = store();
    const target = s.getPost("en", "target")!;
    const related = s.getRelatedPosts(target, 5).map((p) => p.slug);
    expect(related).toEqual(["same-company-model", "same-topic-new", "same-topic-old"]);
    expect(s.getRelatedPosts(target, 2).map((p) => p.slug)).toEqual(["same-company-model", "same-topic-new"]);
    // stable across fresh loads
    expect(store().getRelatedPosts(target, 5).map((p) => p.slug)).toEqual(related);
  });
});

describe("repository content", () => {
  it("the real content/ folder has no errors", () => {
    const issues = validateContent({ root: getContentRoot() });
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
    // The library is large now (130+ models, dozens of posts); the full gate takes several seconds.
  }, 120_000);
});

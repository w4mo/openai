import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";

export const NOW = Date.parse("2026-12-22T12:00:00Z");
export const now = () => NOW;

export function validFrontmatter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "A sample title for testing",
    description: "A description that is long enough to pass the fifty character minimum rule.",
    lang: "en",
    translationKey: "test-article",
    type: "analysis",
    publishedAt: "2026-12-01",
    updatedAt: "2026-12-02",
    companies: ["acme"],
    models: ["acme-one"],
    topics: ["pricing"],
    summary: ["First point.", "Second point."],
    sources: [
      { title: "Source one", url: "https://one.test/a", retrievedAt: "2026-12-01" },
      { title: "Source two", url: "https://two.test/b", publisher: "Two", retrievedAt: "2026-12-01" },
    ],
    ...overrides,
  };
}

export const DEFAULT_BODY = "Intro paragraph with some words.\n\n## Section\n\nMore text here.\n";

export function mdx(frontmatter: Record<string, unknown>, body = DEFAULT_BODY): string {
  return `---\n${stringify(frontmatter)}---\n\n${body}`;
}

export function company(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    slug: id,
    name: id.toUpperCase(),
    tagline: { en: "Tagline", tr: "Slogan" },
    description: { en: "Description", tr: "Açıklama" },
    website: `https://${id}.test`,
    ...overrides,
  };
}

export function model(id: string, companyId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    slug: id,
    name: id,
    companyId,
    status: "current",
    modalities: ["text"],
    summary: { en: "Summary", tr: "Özet" },
    ...overrides,
  };
}

export function topic(slug: string) {
  return { slug, name: { en: `EN ${slug}`, tr: `TR ${slug}` } };
}

export interface Fixture {
  root: string;
  write(rel: string, content: string | object): void;
  remove(rel: string): void;
  cleanup(): void;
}

/** Temp content root with acme/beta companies, two models and three topics. */
export function createFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-"));
  const fixture: Fixture = {
    root,
    write(rel, content) {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2));
    },
    remove(rel) {
      fs.rmSync(path.join(root, rel), { force: true, recursive: true });
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
  fixture.write("entities/companies/acme.json", company("acme"));
  fixture.write("entities/companies/beta.json", company("beta"));
  fixture.write("entities/models/acme-one.json", model("acme-one", "acme"));
  fixture.write("entities/models/beta-one.json", model("beta-one", "beta"));
  for (const t of ["pricing", "benchmarks", "safety"]) fixture.write(`entities/topics/${t}.json`, topic(t));
  fs.mkdirSync(path.join(root, "posts", "en"), { recursive: true });
  fs.mkdirSync(path.join(root, "posts", "tr"), { recursive: true });
  return fixture;
}

/** Writes an en post and (optionally) its tr translation. */
export function writePair(
  fx: Fixture,
  enSlug: string,
  trSlug: string | null,
  overrides: Record<string, unknown> = {},
) {
  const key = (overrides.translationKey as string) ?? enSlug;
  fx.write(`posts/en/${enSlug}.mdx`, mdx(validFrontmatter({ translationKey: key, ...overrides })));
  if (trSlug) {
    fx.write(
      `posts/tr/${trSlug}.mdx`,
      mdx(validFrontmatter({ translationKey: key, lang: "tr", ...overrides })),
    );
  }
}

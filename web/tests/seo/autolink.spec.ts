/**
 * C: automatic entity links and internal-link validation at the export level
 * (beyond the unit tests in src/lib/content/__tests__/entity-links.test.ts and
 * the edge-cases fixture test in tests/edge/cases.spec.ts).
 *
 * seo-autolink: names that are substrings of other words ("Nova" in
 * "Supernova") and of each other ("Nova"/"Nova Pro", "Orbit 2"/"Orbit 2.5"),
 * names with dots and dashes ("Orbit 2.5", "Orbit-X", "Dot.Co"), names inside
 * quotes, parentheses and *emphasis*, Turkish suffixes after ' and ’, an
 * entity mentioned only in a table cell (linked) or only in a table header or
 * heading (never linked), and a thin model page (never linked).
 *
 * seo-link-failures: one post per broken internal link class plus an alias
 * clash; the build must fail and name every file with its line.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { companyUrl, modelUrl, postUrl } from "@/lib/routes";
import { ALIAS_CLASH, AUTOLINK_EXPECTED, LINK_FAILURES } from "../fixtures/generators/seo.mjs";
import { loadContent } from "../support/content";
import { fixtureSite, manifest } from "./site";

const site = fixtureSite("seo-autolink");

for (const lang of ["en", "tr"] as const) {
  test(`[${lang}] auto-links: exact names only, longest match, dots/dashes/quotes/emphasis/table cells, suffix outside the link, never headings, table headers or thin pages`, async ({ page }) => {
    expect(site.build!.exitCode, `build failed, see ${site.build!.log}`).toBe(0);
    const c = loadContent(site.contentDir);
    const post = c.posts.find((p) => p.lang === lang && p.translationKey === "autolink-boundaries")!;
    await page.goto(site.base + postUrl(post));
    const links = await page.locator("[data-post-body] a[data-entity-link]").evaluateAll((as) =>
      as.map((a) => ({ text: a.textContent, key: a.getAttribute("data-entity-link"), href: a.getAttribute("href"), after: (a.nextSibling?.textContent ?? "").slice(0, 4) })),
    );
    expect(links.map((l) => [l.text, l.key])).toEqual(AUTOLINK_EXPECTED[lang]);
    const hrefOf = (key: string) => {
      const [kind, id] = key.split(":");
      return kind === "company" ? companyUrl(lang, c.companies.find((x) => x.id === id)!.slug) : modelUrl(lang, c.models.find((x) => x.id === id)!.slug);
    };
    for (const l of links) expect(l.href, `${l.text} links its own page`).toBe(hrefOf(l.key!));
    // The emphasised mention is linked inside the <em>.
    if (lang === "en") expect(await page.locator("[data-post-body] em a[data-entity-link]").textContent()).toBe("Nova");
    // Turkish suffixes after both apostrophe characters stay outside the link.
    if (lang === "tr") {
      const after = Object.fromEntries(links.map((l) => [l.text, l.after]));
      expect(after["OpenAI"]).toMatch(/^'ın/);
      expect(after["Orbit 2.5"]).toMatch(/^’in/);
      expect(after["Nova Pro"]).toMatch(/^’nun/);
      expect(after["Dot.Co"]).toMatch(/^’nun/);
    }
    const body = page.locator("[data-post-body]");
    expect(await body.locator(":is(h2,h3,th) a").count(), "links in headings or table headers").toBe(0);
    expect(await body.locator(`a[href="${modelUrl(lang, "lumen")}"]`).count(), "heading-only entity is not linked").toBe(0);
    expect(await body.locator(`a[href="${companyUrl(lang, "tablehead")}"]`).count(), "table-header-only entity is not linked").toBe(0);
    expect(await body.locator(`a[href="${modelUrl(lang, "ghost")}"]`).count(), "thin model page is not linked").toBe(0);
    expect(await body.locator("td a[data-entity-link]").textContent(), "entity mentioned only in a table cell is linked there").toBe("Acme AI");
    // The thin model page really is noindex (so the rule above is meaningful).
    const ghost = fs.readFileSync(path.join(site.outDir, modelUrl(lang, "ghost"), "index.html"), "utf8");
    expect(ghost).toMatch(/<meta name="robots" content="noindex/);
  });
}

test.describe("fixture seo-link-failures: every broken internal link class fails the build with file and line", () => {
  const r = manifest.failures.find((f) => f.name === "seo-link-failures")!;

  test("the build fails", () => {
    expect(r, "failure case in the manifest").toBeTruthy();
    expect(r.exitCode, `build must fail; log ${r.log}`).not.toBe(0);
  });

  for (const f of LINK_FAILURES) {
    test(`${f.message}: \`${f.href}\` is an ERROR naming ${f.file}:<line>`, () => {
      const line = fs.readFileSync(path.join(r.contentDir, f.file), "utf8").split("\n").findIndex((l) => l.includes(`](${f.href})`)) + 1;
      const want = `ERROR ${path.relative(path.resolve(r.contentDir, "../../../.."), path.join(r.contentDir, f.file))}:${line} [body]:`;
      const hit = r.output.split("\n").find((l) => l.includes(`${f.file}:${line} [body]:`) && l.includes(f.message) && l.includes(f.href));
      expect(hit, `expected a line like "${want} ... ${f.message} ... ${f.href}"`).toBeTruthy();
    });
  }

  test("an alias shared by two entities is an ERROR naming the entity file", () => {
    expect(r.output.split("\n").some((l) => l.includes("ERROR") && l.includes(ALIAS_CLASH.file) && l.includes(ALIAS_CLASH.message))).toBe(true);
  });
});

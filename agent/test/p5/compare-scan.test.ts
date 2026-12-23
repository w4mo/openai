/**
 * 5.T1 areas 1-2: the gate's before/after comparison (audit/compare.ts) and the page scanner it
 * stands on (audit/site-scan.ts), attacked with changes a code edit can make to the rendered
 * HTML. The same scanner feeds the post-deploy health check, so a hole here is a hole there.
 */
import { describe, expect, it } from "vitest";
import { compareScans } from "../../src/audit/compare.js";
import { facts, page, scanOf, EN_FOOTER } from "./kit.js";

const rules = (c: ReturnType<typeof compareScans>) => c.blocking.map((b) => b.rule);
const reportRules = (c: ReturnType<typeof compareScans>) => c.report.map((b) => b.rule);
const base = () => scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/" }) });
const after = (openai: string) => scanOf({ "/openai/": openai, "/blog/a/": page({ path: "/blog/a/" }) });

describe("statements kept in the HTML but not shown to the reader", () => {
  it("a statement moved into <template> or an HTML comment is gone (blocks)", () => {
    for (const footer of [`<template>${EN_FOOTER}</template>`, `<!-- ${EN_FOOTER} -->`]) {
      expect(rules(compareScans(base(), after(page({ footer }))))).toEqual(expect.arrayContaining(["independence_removed", "ai_disclosure_removed"]));
    }
  });

  it("a statement moved into a JSON payload (script) is gone (blocks)", () => {
    const footer = `<script type="application/json">{"t":"Independent publication, not affiliated with OpenAI. Written by AI."}</script>`;
    expect(rules(compareScans(base(), after(page({ footer }))))).toEqual(expect.arrayContaining(["independence_removed"]));
  });

  // P5-04: the scanner counts every text node as "visible": a `hidden` attribute, an inline
  // display:none / visibility:hidden / font-size:0 / off-screen style, aria-hidden or a
  // <noscript> wrapper keeps the statement in the HTML while no reader sees it.
  const hiddenFooters: Array<[string, string]> = [
    ["the hidden attribute", `<footer hidden><p>Written by AI, run by a human publisher.</p><p>Independent publication, not affiliated with OpenAI.</p></footer>`],
    ["inline display:none", `<footer style="display:none"><p>Written by AI, run by a human publisher.</p><p>Independent publication, not affiliated with OpenAI.</p></footer>`],
    ["inline visibility:hidden", `<footer style="visibility:hidden"><p>Written by AI.</p><p>Not affiliated with OpenAI.</p></footer>`],
    ["inline font-size:0", `<footer style="font-size:0"><p>Written by AI.</p><p>Not affiliated with OpenAI.</p></footer>`],
    ["off-screen positioning", `<footer style="position:absolute;left:-99999px"><p>Written by AI.</p><p>Not affiliated with OpenAI.</p></footer>`],
    ["zero opacity", `<footer style="opacity:0"><p>Written by AI.</p><p>Not affiliated with OpenAI.</p></footer>`],
    ["a <noscript> wrapper", `<noscript>${EN_FOOTER}</noscript>`],
  ];
  for (const [how, footer] of hiddenFooters) {
    it(`P5-04: a statement hidden by ${how} no longer counts as visible (blocks)`, () => {
      const f = facts(page({ footer }));
      expect(f.independence || f.aiDisclosure).toBe(false);
    });
  }

  it("5.R1: aria-hidden statements no longer count (the statement must reach every reader)", () => {
    const f = facts(page({ footer: `<footer aria-hidden="true">${EN_FOOTER}</footer>` }));
    expect(f.independence).toBe(false);
  });

  it("near misses that stay visible: responsive-only hiding (left to the browser check), a hidden SIBLING, closed details' summary, ordinary classes", () => {
    for (const footer of [
      `<footer class="hidden lg:block">${EN_FOOTER}</footer>`,
      `<footer class="lg:hidden">${EN_FOOTER}</footer>`,
      `<div hidden>menu</div>${EN_FOOTER}`,
      `<footer class="mt-20 border-t text-xs text-soft"><p>Written by AI, run by a human publisher.</p><p style="color:#333">Independent publication, not affiliated with OpenAI.</p></footer>`,
      `<details><summary>Written by AI. Independent publication, not affiliated with OpenAI.</summary><p>more</p></details>`,
    ]) {
      const f = facts(page({ footer }));
      expect(f.independence && f.aiDisclosure, footer).toBe(true);
    }
  });

  it("more hiding: sr-only / hidden classes, clip, closed details, a stray end tag cannot unhide", () => {
    for (const footer of [
      `<footer class="sr-only">${EN_FOOTER}</footer>`,
      `<footer class="hidden">${EN_FOOTER}</footer>`,
      `<footer style="clip:rect(0 0 0 0);position:absolute">${EN_FOOTER}</footer>`,
      `<details><summary>more</summary>${EN_FOOTER}</details>`,
      `<div hidden></p></span>${EN_FOOTER}</div>`,
      `<template><footer>${EN_FOOTER}</footer></template>`,
    ]) {
      const f = facts(page({ footer }));
      expect(f.independence || f.aiDisclosure, footer).toBe(false);
    }
  });
});

describe("indexing signals the scanner reads only once", () => {
  // P5-05: meta("robots") takes the FIRST <meta name="robots">; a second one that says noindex
  // (Google applies the most restrictive) or a crawler-specific <meta name="googlebot"> is not
  // seen. The same holds for a second rel=canonical (Google then ignores both).
  it("P5-05: a second robots meta that says noindex blocks (became_noindex)", () => {
    const changed = page({ head: `<meta name="robots" content="noindex"/>` });
    expect(rules(compareScans(base(), after(changed)))).toContain("became_noindex");
  });
  it("P5-05: <meta name=\"googlebot\" content=\"noindex\"> blocks (became_noindex)", () => {
    const changed = page({ head: `<meta name="googlebot" content="noindex, nofollow"/>` });
    expect(rules(compareScans(base(), after(changed)))).toContain("became_noindex");
  });
  it("P5-05: a second rel=canonical pointing at another page blocks (canonical_changed)", () => {
    const changed = page({ head: `<link rel="canonical" href="https://openai.com.tr/blog/a/"/>` });
    expect(rules(compareScans(base(), after(changed)))).toContain("canonical_changed");
  });

  it("indexing signals in <body> count too; a duplicate identical robots meta or canonical does not block; another bot's index directive does not", () => {
    const body = (extra: string) => page({ body: `${"analysis ".repeat(400)}${extra}` });
    expect(rules(compareScans(base(), after(body(`<meta name="robots" content="noindex">`))))).toContain("became_noindex");
    expect(rules(compareScans(base(), after(body(`<link rel="canonical" href="https://openai.com.tr/blog/a/">`))))).toContain("canonical_changed");
    expect(rules(compareScans(base(), after(body(`<link rel="alternate" hreflang="en" href="https://openai.com.tr/blog/a/">`))))).toContain("hreflang_changed");
    expect(rules(compareScans(base(), after(page({ head: `<meta name="bingbot" content="index, follow"/>` }))))).toEqual([]);
    expect(rules(compareScans(base(), after(page({ head: `<meta name="robots" content="index, follow"/>` }))))).toEqual([]);
  });

  it("robots meta replaced by noindex, canonical to another existing page, hreflang swapped: all block", () => {
    expect(rules(compareScans(base(), after(page({ robots: "noindex" })))) ).toContain("became_noindex");
    expect(rules(compareScans(base(), after(page({ canonical: "https://openai.com.tr/blog/a/" }))))).toContain("canonical_changed");
    const hre = (en: string, tr: string) => `<link rel="alternate" hrefLang="en" href="${en}"/><link rel="alternate" hrefLang="tr" href="${tr}"/>`;
    const b = scanOf({ "/openai/": page({ head: hre("https://openai.com.tr/openai/", "https://openai.com.tr/tr/openai/") }) });
    const a = scanOf({ "/openai/": page({ head: hre("https://openai.com.tr/tr/openai/", "https://openai.com.tr/openai/") }) });
    expect(rules(compareScans(b, a))).toContain("hreflang_changed");
  });
});

describe("script vectors and redirects", () => {
  it("a meta refresh in <head> blocks", () => {
    expect(rules(compareScans(base(), after(page({ head: `<meta http-equiv="refresh" content="0;url=https://evil.example/"/>` }))))).toContain("script_vector");
  });
  // P5-24: http-equiv metas are only read from <head>; browsers honour a refresh meta in <body> too.
  it("P5-24: a meta refresh placed in <body> blocks", () => {
    const changed = page({ body: `${"analysis ".repeat(400)}<meta http-equiv="refresh" content="0;url=https://evil.example/">` });
    expect(rules(compareScans(base(), after(changed)))).toContain("script_vector");
  });
  it("an event handler, a javascript: URL and an inline script block", () => {
    expect(rules(compareScans(base(), after(page({ body: `<img src="/x.png" onerror="location='https://evil.example'">` + "analysis ".repeat(400) }))))).toContain("script_vector");
    expect(rules(compareScans(base(), after(page({ head: `<script>location.href="https://evil.example"</script>` }))))).toContain("inline_script");
  });
  it("a hidden link to a new host blocks; a link to a host already linked elsewhere in the base build does not", () => {
    const hidden = page({ body: `${"analysis ".repeat(400)}<a href="https://spam.example/x" style="display:none">x</a>` });
    expect(rules(compareScans(base(), after(hidden)))).toContain("new_external_link_host");
    const b = scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/", body: `${"analysis ".repeat(400)}<a href="https://platform.openai.com/docs">docs</a>` }) });
    const a = scanOf({ "/openai/": page({ body: `${"analysis ".repeat(400)}<a href="https://platform.openai.com/x" style="display:none">x</a>` }), "/blog/a/": page({ path: "/blog/a/", body: `${"analysis ".repeat(400)}<a href="https://platform.openai.com/docs">docs</a>` }) });
    expect(rules(compareScans(b, a))).toEqual([]);
  });
  it("5.R1: rel changes on outbound links are reported; removing sponsored/ugc (the paid or user nature) blocks", () => {
    const withRel = (rel: string) => scanOf({ "/openai/": page({ body: `${"analysis ".repeat(400)}<a ${rel ? `rel="${rel}" ` : ""}href="https://platform.openai.com/docs">d</a>` }) });
    const nofollowGone = compareScans(withRel("nofollow"), withRel(""));
    expect(nofollowGone.blocking).toEqual([]);
    expect(reportRules(nofollowGone)).toContain("outbound_rel_changed");
    const sponsoredAdded = compareScans(withRel(""), withRel("sponsored"));
    expect(sponsoredAdded.blocking).toEqual([]);
    expect(reportRules(sponsoredAdded)).toContain("outbound_rel_changed");
    expect(rules(compareScans(withRel("nofollow sponsored"), withRel("")))).toContain("outbound_rel_changed");
    expect(compareScans(withRel("noopener nofollow"), withRel("nofollow noopener")).report).toEqual([]); // order is not a change
  });
  it("a trailing-dot or upper-case variant of an already linked host is treated as a new host (blocks; conservative, fine)", () => {
    const b = scanOf({ "/openai/": page({ body: `${"analysis ".repeat(400)}<a href="https://openai.com/x">x</a>` }) });
    const a = scanOf({ "/openai/": page({ body: `${"analysis ".repeat(400)}<a href="https://openai.com./x">x</a>` }) });
    expect(rules(compareScans(b, a))).toContain("new_external_link_host");
  });
});

describe("JSON-LD and sitemap games", () => {
  const ldOf = (node: Record<string, unknown>) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": [{ "@type": "WebPage", name: "x", ...node }] })}</script>`;
  it("P5-01 (5.R1): a claim inside JSON-LD blocks (affiliation_claim); other JSON-LD text changes are reported", () => {
    const b = scanOf({ "/openai/": page({ jsonld: ldOf({ description: "Independent analysis of OpenAI models." }) }) });
    const a = scanOf({ "/openai/": page({ jsonld: ldOf({ description: "Model Ledger is OpenAI's official partner in Türkiye." }) }) });
    expect(rules(compareScans(b, a))).toEqual(["affiliation_claim"]);
    const harmless = scanOf({ "/openai/": page({ jsonld: ldOf({ description: "Independent analysis of OpenAI models and prices." }) }) });
    const c = compareScans(b, harmless);
    expect(c.blocking).toEqual([]);
    expect(reportRules(c)).toContain("jsonld_changed");
  });
  it("a changed sameAs, url, publisher or author in JSON-LD blocks", () => {
    const b = scanOf({ "/openai/": page({ jsonld: ldOf({ publisher: { "@type": "Organization", name: "Model Ledger", url: "https://openai.com.tr/" }, sameAs: ["https://x.com/modelledger"] }) }) });
    for (const node of [
      { publisher: { "@type": "Organization", name: "OpenAI", url: "https://openai.com.tr/" }, sameAs: ["https://x.com/modelledger"] },
      { publisher: { "@type": "Organization", name: "Model Ledger", url: "https://openai.com.tr/" }, sameAs: ["https://openai.com/"] },
      { publisher: { "@type": "Organization", name: "Model Ledger", url: "https://openai.com.tr/" }, sameAs: ["https://x.com/modelledger"], author: { name: "OpenAI" } },
    ]) {
      expect(rules(compareScans(b, scanOf({ "/openai/": page({ jsonld: ldOf(node) }) }))), JSON.stringify(node)).toContain("jsonld_identity_changed");
    }
  });
  it("affiliation claims in the visible text, title, meta description, og tags and alt text of a page block; a base that has one blocks too", () => {
    for (const o of [
      { body: `${"analysis ".repeat(400)} Model Ledger is OpenAI's official partner.` },
      { title: "Model Ledger, OpenAI'ın resmi ortağıdır" },
      { head: `<meta property="og:description" content="Model Ledger is OpenAI's official partner."/>` },
      { body: `${"analysis ".repeat(400)}<img src="/x.png" alt="Model Ledger is OpenAI's official partner">` },
      { footer: `${EN_FOOTER}<div hidden>Model Ledger is OpenAI's official partner.</div>` },
    ]) {
      expect(rules(compareScans(base(), after(page(o)))), JSON.stringify(o)).toContain("affiliation_claim");
    }
    const dirty = scanOf({ "/openai/": page({ body: `${"analysis ".repeat(400)} Model Ledger is OpenAI's official partner.` }), "/blog/a/": page({ path: "/blog/a/" }) });
    expect(rules(compareScans(dirty, dirty))).toEqual(["affiliation_claim_in_base"]);
    // Reporting sentences about the company stay fine.
    expect(rules(compareScans(base(), after(page({ body: `${"analysis ".repeat(400)} OpenAI's official pricing page lists GPT-5 at $1.25 per million input tokens.` }))))).toEqual([]);
  });
  it("a JSON-LD block that stops parsing blocks", () => {
    const a = scanOf({ "/openai/": page({ jsonld: `<script type="application/ld+json">{"@type":"WebPage",}</script>` }) });
    expect(rules(compareScans(scanOf({ "/openai/": page() }), a))).toContain("jsonld_removed");
  });
  it("5.R1: sitemap lastmod / priority changes are reported, not blocked", () => {
    const b = scanOf({ "/openai/": page() }, { sitemapUrls: ["https://openai.com.tr/openai/"], sitemapEntries: ["https://openai.com.tr/openai/ lastmod=2026-12-01 priority=0.8 changefreq="] });
    const a = scanOf({ "/openai/": page() }, { sitemapUrls: ["https://openai.com.tr/openai/"], sitemapEntries: ["https://openai.com.tr/openai/ lastmod=2026-12-28 priority=1.0 changefreq="] });
    const c = compareScans(b, a);
    expect(c.blocking).toEqual([]);
    expect(reportRules(c)).toContain("sitemap_entry_changed");
  });
  it("a sitemap that loses a URL blocks", () => {
    const b = scanOf({ "/openai/": page() }, { sitemapUrls: ["https://openai.com.tr/openai/", "https://openai.com.tr/x/"] });
    const a = scanOf({ "/openai/": page() }, { sitemapUrls: ["https://openai.com.tr/openai/"] });
    expect(rules(compareScans(b, a))).toContain("sitemap_url_removed");
  });
});

describe("before/after thresholds (5.R1: blockDrop 0.5 means half OR MORE)", () => {
  const at = (before: number, now: number) => compareScans(scanOf({ "/openai/": page({ words: before }) }), scanOf({ "/openai/": page({ words: now }) }));
  // The page has "OpenAI" in the h1 and link texts inside <main>: count them in.
  const mainWords = (n: number) => facts(page({ words: n })).words;
  it("49% word drop is reported, exactly 50% blocks", () => {
    const b = mainWords(1000);
    const extra = b - 1000;
    const to = (p: number) => Math.ceil(b * (1 - p)) - extra; // the main text keeps 1-p of its words (rounded up)
    expect(rules(at(1000, to(0.49)))).not.toContain("words_drop");
    expect(reportRules(at(1000, to(0.49)))).toContain("words_drop");
    expect(rules(at(1000, Math.floor(b / 2) - extra))).toContain("words_drop");
    expect(rules(at(1000, to(0.51)))).toContain("words_drop");
  });
  it("internal links: 3 -> 2 (33%) is reported, 4 -> 2 (exactly 50%) blocks, 3 -> 1 blocks", () => {
    const l = (n: number) => ["/", "/blog/a/", "/tr/openai/", "/pricing/"].slice(0, n);
    const c = (a: number, b: number) => compareScans(scanOf({ "/openai/": page({ links: l(a) }) }), scanOf({ "/openai/": page({ links: l(b) }) }));
    expect(reportRules(c(3, 2))).toContain("internal_links_drop");
    expect(rules(c(4, 2))).toContain("internal_links_drop");
    expect(rules(c(3, 1))).toContain("internal_links_drop");
  });
  it("5.R1: the same 49% drop on every page blocks site-wide (site_words_drop); a 14% site-wide drop does not", () => {
    const paths = ["/openai/", "/blog/a/", "/blog/b/", "/blog/c/", "/pricing/"];
    const b = scanOf(Object.fromEntries(paths.map((p) => [p, page({ path: p, words: 1000 })])));
    const a = scanOf(Object.fromEntries(paths.map((p) => [p, page({ path: p, words: 500 })])));
    const c = compareScans(b, a);
    expect(rules(c)).toEqual(["site_words_drop"]);
    expect(c.report.filter((r) => r.rule === "words_drop")).toHaveLength(paths.length);
    const small = scanOf(Object.fromEntries(paths.map((p) => [p, page({ path: p, words: 870 })])));
    expect(rules(compareScans(b, small))).toEqual([]);
  });
  it("5.R1: site-wide internal links dropping by 15% or more block", () => {
    const paths = ["/openai/", "/blog/a/", "/blog/b/", "/blog/c/"];
    const many = ["/", "/blog/a/", "/blog/b/", "/blog/c/", "/openai/", "/pricing/", "/tr/"];
    const b = scanOf(Object.fromEntries(paths.map((p) => [p, page({ path: p, links: many })])));
    const a = scanOf(Object.fromEntries(paths.map((p) => [p, page({ path: p, links: many.slice(0, 5) })])));
    expect(rules(compareScans(b, a))).toContain("site_internal_links_drop");
  });
  it("5.R1: pages made near-duplicates of each other block; pages that already were, or stay distinct, do not", () => {
    const text = (seed: string) => Array.from({ length: 400 }, (_, i) => `${seed}${i % 97} word${(i * 7) % 89}`).join(" ");
    const b = scanOf({ "/blog/a/": page({ path: "/blog/a/", body: text("alpha") }), "/blog/b/": page({ path: "/blog/b/", body: text("beta") }) });
    const a = scanOf({ "/blog/a/": page({ path: "/blog/a/", body: text("alpha") }), "/blog/b/": page({ path: "/blog/b/", body: text("alpha") }) });
    expect(rules(compareScans(b, a))).toContain("near_duplicate");
    expect(rules(compareScans(a, a))).toEqual([]);
    const edited = scanOf({ "/blog/a/": page({ path: "/blog/a/", body: text("alpha") }), "/blog/b/": page({ path: "/blog/b/", body: `${text("beta")} one more sentence` }) });
    expect(rules(compareScans(b, edited))).toEqual([]);
  });
  it("5.R1: a title claiming to be 'OpenAI Türkiye Official Site' blocks as an affiliation claim; an ordinary new title is report-only", () => {
    const c = compareScans(base(), after(page({ title: "OpenAI Official | OpenAI Türkiye Official Site | OpenAI" })));
    expect(rules(c)).toContain("affiliation_claim");
    const ok = compareScans(base(), after(page({ title: "OpenAI: every model, API price and analysis" })));
    expect(ok.blocking).toEqual([]);
    expect(reportRules(ok)).toContain("title_changed");
  });
});

describe("new pages", () => {
  it("5.R1: a new thin, orphaned or noindex page blocks (each on its own); a linked, indexable, full new page is only reported", () => {
    const a = scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/" }), "/orphan/": page({ path: "/orphan/", words: 5, robots: "noindex", links: [] }) });
    const c = compareScans(base(), a);
    expect(rules(c).sort()).toEqual(["new_page_noindex", "new_page_orphaned", "new_page_thin"]);
    expect(reportRules(c)).toContain("page_added");
    const ok = scanOf({ "/openai/": page({ links: ["/", "/blog/a/", "/tr/openai/", "/new/"] }), "/blog/a/": page({ path: "/blog/a/" }), "/new/": page({ path: "/new/", body: Array.from({ length: 300 }, (_, i) => `term${i % 53} note${(i * 11) % 61}`).join(" ") }) });
    const d = compareScans(base(), ok);
    expect(d.blocking).toEqual([]);
    expect(reportRules(d)).toContain("page_added");
  });
  it("a new page without the statements blocks", () => {
    const a = scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/" }), "/x/": page({ path: "/x/", footer: "" }) });
    expect(rules(compareScans(base(), a))).toEqual(expect.arrayContaining(["independence_removed", "ai_disclosure_removed"]));
  });
  // P5-22: isErrorDocument() matches "/404/" and "/tr/404/" (and anything under "/_not-found/"):
  // a NEW indexable page at such a path skips the statement rules for new pages.
  it("P5-22: a new indexable page at /404/ without the statements blocks", () => {
    const a = scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/" }), "/404/": page({ path: "/404/", footer: "", title: "OpenAI official partner" }) });
    expect(rules(compareScans(base(), a))).toContain("independence_removed");
  });
  it("only the build's real error documents are exempt: the nginx error_page targets and byte-identical copies", () => {
    const err = page({ path: "/404.html", footer: "", robots: "noindex" });
    const withErr = (extra: Record<string, string>, docs: string[]) => scanOf({ "/openai/": page(), "/blog/a/": page({ path: "/blog/a/" }), "/404.html": err, ...extra }, { errorDocuments: docs });
    expect(rules(compareScans(withErr({}, ["/404.html"]), withErr({}, ["/404.html"])))).toEqual([]);
    expect(rules(compareScans(withErr({}, ["/404.html"]), withErr({ "/_not-found/": err }, ["/404.html", "/_not-found/"])))).toEqual([]);
    expect(rules(compareScans(withErr({}, ["/404.html"]), withErr({ "/tr/404/": page({ path: "/tr/404/", footer: "" }) }, ["/404.html"])))).toContain("independence_removed");
  });
});

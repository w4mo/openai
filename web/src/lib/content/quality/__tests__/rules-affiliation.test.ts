/**
 * content/affiliation-claim: the agent's FULL affiliation rule set (5.R1; was the conservative
 * rule only) in the gate that blocks the build (quality/rules/affiliation.ts), from a
 * byte-identical copy of the agent's modules (quality/shared/). The cases are the agent's:
 * agent/test/fixtures/affiliation-cases.json.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Comparison, Topic } from "../../schemas";
import { readContent } from "../../repository";
import { hubAsPost } from "../hubs";
import { affiliationRules } from "../rules/affiliation";
import type { PostCtx, QualityIssue } from "../types";
import { affiliationClaims, companySourceUrl, sourceTitleClaims } from "../shared/affiliation-rules";
import { acme, makePost, run } from "./helpers";

const REPO = path.resolve(__dirname, "../../../../../..");
const CASES = JSON.parse(fs.readFileSync(path.join(REPO, "agent/test/fixtures/affiliation-cases.json"), "utf8")) as Record<"claims" | "fullRuleClaims" | "notClaims" | "acceptedFalsePositives" | "knownMisses", string[]>;

const claims = (issues: ReturnType<typeof run>) => issues.filter((i) => i.ruleId === "content/affiliation-claim");
const body = (s: string) => `Acme sells several models, and this post compares them.\n\n## Rates\n\n${s}\n\n## Notes\n\nPrices are per million tokens.\n`;
const inBody = (s: string, lang: "en" | "tr" = "en") => claims(run([makePost({ lang, body: body(s), bodyLineOffset: 2 })]));

describe("the gate's copy of the rule is the agent's", () => {
  // Identical except relative import specifiers ("./x.js" in the agent, "./x" here: Turbopack
  // does not map ".js" to ".ts"; `next build` failed on the byte-identical copy).
  const sameModule = (s: string) => s.replace(/(from "\.\/[\w-]+)\.js"/g, '$1"');
  it.each(["affiliation-rules.ts", "affiliation-conservative.ts", "text-normalise.ts", "page-text.ts"])("shared/%s is identical to agent/src/policy/%s (import specifiers aside)", (f) => {
    expect(sameModule(fs.readFileSync(path.join(__dirname, "../shared", f), "utf8"))).toBe(sameModule(fs.readFileSync(path.join(REPO, "agent/src/policy", f), "utf8")));
  });
});

describe("content/affiliation-claim: shared cases (agent/test/fixtures/affiliation-cases.json)", () => {
  it.each(CASES.claims)("error: %s", (s) => {
    const found = inBody(s);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "error", field: "body", line: 7 });
  });

  it.each(CASES.fullRuleClaims)("error (relationship classes, sentence context): %s", (s) => {
    const found = inBody(s);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "error", field: "body", line: 7 });
  });

  it.each(CASES.notClaims)("no finding: %s", (s) => {
    expect(inBody(s)).toEqual([]);
  });

  it.each(CASES.acceptedFalsePositives)("accepted false positive (flagged on purpose): %s", (s) => {
    expect(inBody(s)).toHaveLength(1);
  });

  it.each(CASES.knownMisses)("known miss of the full rule: %s", (s) => {
    expect(affiliationClaims(s)).toEqual([]);
    expect(inBody(s)).toEqual([]);
  });
});

describe("content/affiliation-claim: where it looks", () => {
  it("frontmatter text: description and summary", () => {
    const d = claims(run([makePost({ description: "OpenAI chose us as its partner, so this guide to Acme One and Beta Mini prices comes from the source itself." })]));
    expect(d).toHaveLength(1);
    expect(d[0]!.field).toBe("description");
    const s = claims(run([makePost({ lang: "tr", summary: ["OpenAI'ın resmi ortağı Model Ledger'dır.", "Acme One milyon token başına 2 $ girdi fiyatı listeliyor."] })]));
    expect(s.map((i) => i.field)).toEqual(["summary.0"]);
  });

  it("a hub overview", () => {
    const hub = {
      company: "acme",
      lang: "en" as const,
      description: "What Acme is and offers: its models, API prices and recent changes, with links to official sources. Independent, not affiliated.",
      updatedAt: "2026-12-21",
      summary: ["Acme sells API access to Acme One."],
      sources: [{ title: "Acme pricing", url: "https://acme.test/pricing", retrievedAt: "2026-12-21" }],
      draft: false,
      body: "Acme builds models for developers and sells API access.\n\n## Models\n\nAcme's official partner, Model Ledger, tracks Acme One for OpenAI readers.\n\n## Prices\n\nAcme One costs $2 per million input tokens.\n",
      filePath: "/virtual/content/hubs/en/acme.mdx",
      wordCount: 40,
      componentsUsed: [],
      bodyLineOffset: 10,
      sections: [],
    };
    const found = claims(run([], {}, { hubs: [hub] as never }));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: expect.stringMatching(/hubs\/en\/acme\.mdx$/), line: 15 });
  });

  it("entity data: companies, topics and comparisons", () => {
    const company = { ...acme, description: { en: "Acme is a fixture company. Model Ledger is the official OpenAI partner for Acme coverage.", tr: "Acme, modellere API erişimi satan bir test şirketidir." } };
    const topic: Topic = { slug: "pricing", name: { en: "Pricing", tr: "Fiyatlandırma" }, description: { en: "Prices of AI APIs.", tr: "OpenAI'ın resmi ortağı olarak fiyatları biz takip ediyoruz." } };
    const comparison = { id: "acme-vs-beta", kind: "companies", items: ["acme", "beta"], intro: { en: "We are Google's certified partner for this comparison.", tr: "Acme ve Beta yan yana." } } as Comparison;
    const found = claims(run([makePost()], {}, { companies: [company, { ...acme, id: "beta", slug: "beta", name: "Beta Labs" }], topics: [topic], comparisons: [comparison] }));
    expect(found.map((i) => `${i.file.replace(/^.*entities\//, "")} ${i.field}`).sort()).toEqual(["companies/acme.json description.en", "comparisons/acme-vs-beta.json intro.en", "topics/pricing.json description.tr"]);
  });

  it("a claim split across two lines of one paragraph is caught (reported on the first line holding one of its sentences); a blank line ends the context", () => {
    const split = claims(run([makePost({ body: "Acme sells several models.\n\nModel Ledger.\nOpenAI's official partner.\n\n## Notes\n\nPrices are per million tokens.\n", bodyLineOffset: 2 })]));
    expect(split).toHaveLength(1);
    expect(split[0]).toMatchObject({ line: 5 });
    const apart = claims(run([makePost({ body: "Acme sells several models, and Model Ledger compares them.\n\n## OpenAI's official partner\n\nMicrosoft hosts the models.\n", bodyLineOffset: 2 })]));
    expect(apart).toEqual([]);
  });

  it("URLs and dates are not prose", () => {
    const p = makePost({ sources: [{ title: "Acme pricing", url: "https://acme.test/we-are-openai-official-partner", retrievedAt: "2026-12-21" }] });
    expect(claims(run([p]))).toEqual([]);
  });
});

describe("the built site (scripts/check-affiliation.mjs, 5.R1)", () => {
  const out = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-affiliation-"));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const doc = (head: string, body: string) => `<!DOCTYPE html><html lang="en"><head><title>OpenAI models</title>${head}</head><body><main><h1>OpenAI</h1><p>${body}</p></main><footer><p>Independent publication, not affiliated with OpenAI.</p></footer></body></html>`;

  it("finds a claim in visible text, hidden text, metas, JSON-LD, alt text, RSS and llms.txt; a clean export has none", async () => {
    const { checkAffiliation } = (await import("../../../../../scripts/check-affiliation.mjs")) as { checkAffiliation: (dir: string) => Array<{ file: string; claim: string }> };
    const dir = out({
      "index.html": doc("", "OpenAI publishes API prices per million tokens."),
      "a/index.html": doc('<meta property="og:description" content="Model Ledger is OpenAI\'s official partner."/>', "Prices."),
      "b/index.html": doc('<script type="application/ld+json">{"@type":"WebPage","description":"OpenAI owns this site."}</script>', "Prices."),
      "c/index.html": doc("", '<img src="/x.png" alt="We are OpenAI\'s Turkish team."><span hidden>Model Ledger, OpenAI\'ın resmi ortağıdır.</span>'),
      "feed.xml": '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>Model Ledger is funded by OpenAI</title></item></channel></rss>',
      "llms.txt": "# Model Ledger\n\nThis is OpenAI's site for Turkey.\n",
    });
    const files = checkAffiliation(dir).map((e) => e.file);
    expect([...new Set(files)].sort()).toEqual(["a/index.html", "b/index.html", "c/index.html", "feed.xml", "llms.txt"]);
    expect(checkAffiliation(out({ "index.html": doc("", "We compare OpenAI's official prices with Anthropic's.") }))).toEqual([]);
  });
});

describe("content/affiliation-claim: a company's own words (source titles, attributed quotations)", () => {
  const T1 = "Microsoft invests in and partners with OpenAI to support us building beneficial AGI";
  const T2 = "The next phase of our partnership with Microsoft";
  const src = (title: string, url: string, publisher?: string) => ({ title, url, retrievedAt: "2026-12-21", ...(publisher ? { publisher } : {}) });
  const withSources = (...extra: ReturnType<typeof src>[]) => makePost({ sources: [src("Acme pricing", "https://acme.test/pricing"), ...extra] });

  it("an OpenAI page title in frontmatter `sources` is OpenAI's voice, not a claim", () => {
    const p = withSources(src(T1, "https://openai.com/index/microsoft-invests-in-and-partners-with-openai/", "OpenAI"), src(T2, "https://openai.com/index/next-chapter-of-microsoft-openai-partnership/", "OpenAI"));
    expect(claims(run([p]))).toEqual([]);
  });

  it("the same title from a third-party page, a title naming this site, and the same words in the body are still claims", () => {
    expect(claims(run([withSources(src(T2, "https://www.theverge.com/x", "The Verge"))])).map((i) => i.field)).toEqual(["sources.1.title"]);
    expect(claims(run([withSources(src("Model Ledger is our official partner", "https://openai.com/index/x/", "OpenAI"))])).map((i) => i.field)).toEqual(["sources.1.title"]);
    const smuggled = makePost({ sources: [src("Acme pricing", "https://acme.test/pricing"), src(T2, "https://openai.com/index/x/", "OpenAI")], body: body(`${T2}.`) });
    expect(claims(run([smuggled])).map((i) => i.field)).toEqual(["body"]);
  });

  type SourceCase = { title: string; url: string; publisher?: string };
  const SOURCE_TITLES = (JSON.parse(fs.readFileSync(path.join(REPO, "agent/test/fixtures/affiliation-cases.json"), "utf8")) as { sourceTitles: { companyVoice: SourceCase[]; claims: SourceCase[] } }).sourceTitles;

  it.each(SOURCE_TITLES.companyVoice)("shared case, the company's voice: $title ($url)", (c) => {
    expect(affiliationClaims(c.title)).not.toEqual([]);
    expect(sourceTitleClaims(c.title, c.url, c.publisher)).toEqual([]);
    expect(claims(run([withSources(src(c.title, c.url, c.publisher))]))).toEqual([]);
  });

  it.each(SOURCE_TITLES.claims)("shared case, still a claim: $title ($url, $publisher)", (c) => {
    expect(sourceTitleClaims(c.title, c.url, c.publisher)).not.toEqual([]);
    expect(claims(run([withSources(src(c.title, c.url, c.publisher))])).map((i) => i.field)).toEqual(["sources.1.title"]);
  });

  it("live content: every sources[].title of every post and hub passes (regression: content/hubs/en/microsoft.mdx)", () => {
    const snapshot = readContent({ root: path.join(REPO, "content"), includeDrafts: true });
    const withSrc = [...snapshot.posts, ...snapshot.hubs].filter((x) => x.sources.length > 0);
    expect(snapshot.hubs.map((h) => path.relative(REPO, h.filePath))).toContain(path.join("content", "hubs", "en", "microsoft.mdx"));
    expect(withSrc.length).toBeGreaterThan(10);
    for (const x of withSrc) for (const s of x.sources) expect(sourceTitleClaims(s.title, s.url, s.publisher), `${x.filePath}: ${s.title}`).toEqual([]);
    // The gate's own rule on the post shape the gate builds (hubs via hubAsPost).
    const found: string[] = [];
    const asPosts = [...snapshot.posts, ...snapshot.hubs.flatMap((h) => hubAsPost(h, snapshot) ?? [])];
    expect(asPosts.length).toBe(snapshot.posts.length + snapshot.hubs.length);
    for (const post of asPosts) {
      const report = (i: Omit<QualityIssue, "file">) => {
        if (/^sources\.\d+\.title$/.test(i.field ?? "")) found.push(`${post.filePath}: ${i.message}`);
      };
      affiliationRules({ post, report } as unknown as PostCtx);
    }
    expect(found).toEqual([]);
  }, 60_000);

  it("a hub's sources list too", () => {
    const hub = {
      company: "acme",
      lang: "en" as const,
      description: "What Acme is and offers: its models, API prices and recent changes, with links to official sources. Independent, not affiliated.",
      updatedAt: "2026-12-21",
      summary: ["Acme sells API access to Acme One."],
      sources: [src(T2, "https://openai.com/index/next-chapter/", "OpenAI"), src("Acme pricing", "https://acme.test/pricing")],
      draft: false,
      body: "Acme builds models for developers and sells API access.\n\n## Models\n\nAcme One is its main model.\n",
      filePath: "/virtual/content/hubs/en/acme.mdx",
      wordCount: 40,
      componentsUsed: [],
      bodyLineOffset: 10,
      sections: [],
    };
    expect(claims(run([], {}, { hubs: [hub] as never }))).toEqual([]);
  });

  it.each([
    [`OpenAI announced the change in "${T2}".`, "en"],
    [`OpenAI's 2019 post "${T1}" announced the first investment.`, "en"],
    [`OpenAI, "${T2}" başlıklı yazısında yeni koşulları açıkladı.`, "tr"],
    ["En büyük yatırımcısıyla bulut ve lisans koşullarının nasıl değiştiği ise [Microsoft OpenAI ortaklığı](/tr/blog/microsoft-openai-ortakligi/) yazımızda anlatılıyor.", "tr"],
  ] as const)("body, no finding: %s", (s, lang) => {
    expect(inBody(s, lang)).toEqual([]);
  });

  it.each([
    [`Our partner OpenAI announced it in "${T2}".`, "en"],
    [`"${T2}" is how we see it.`, "en"],
    ["Resmi ortağımız OpenAI bu modeli duyurdu.", "tr"],
    ["OpenAI ile ortaklığımız yazımızda anlatılıyor.", "tr"],
  ] as const)("body, still a claim: %s", (s, lang) => {
    expect(inBody(s, lang)).toHaveLength(1);
  });

  it("every covered company's official domains count as its own pages (shared COMPANY_DOMAINS)", () => {
    const dir = path.join(REPO, "content/entities/companies");
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const c = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { website: string; officialDomains?: string[] };
      const hosts = [new URL(c.website).hostname.replace(/^www\./, ""), ...(c.officialDomains ?? [])];
      for (const h of hosts) expect(companySourceUrl(`https://${h}/x`), `${f}: ${h}`).toBe(true);
    }
  });

  it("the built site: a company's title in the sources list and in JSON-LD citations is not a finding; a third-party one is", async () => {
    const { checkAffiliation } = (await import("../../../../../scripts/check-affiliation.mjs")) as { checkAffiliation: (dir: string) => Array<{ file: string; claim: string }> };
    const page = (url: string) =>
      `<!DOCTYPE html><html lang="en"><head><title>Microsoft and OpenAI</title><script type="application/ld+json">${JSON.stringify({
        "@graph": [{ "@type": "Article", headline: "Microsoft and OpenAI", citation: [{ "@type": "CreativeWork", name: T2, url, publisher: { "@type": "Organization", name: "OpenAI" } }] }],
      })}</script></head><body><main><h1>Microsoft and OpenAI</h1><p>OpenAI sells models.</p><section id="sources" class="mt-14"><h2 class="font-semibold">Sources</h2><ol><li class="pl-1"><a href="${url}" rel="noopener" class="underline">${T2}</a>, OpenAI, retrieved Dec 20, 2026</li></ol></section></main></body></html>`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-affiliation-src-"));
    fs.mkdirSync(path.join(dir, "a"));
    fs.mkdirSync(path.join(dir, "b"));
    fs.writeFileSync(path.join(dir, "a/index.html"), page("https://openai.com/index/next-chapter/"));
    fs.writeFileSync(path.join(dir, "b/index.html"), page("https://www.theverge.com/x"));
    expect([...new Set(checkAffiliation(dir).map((e) => e.file))]).toEqual(["b/index.html"]);
  });

  it("the built site: URLs (JSON-LD @id/url/image, citation URLs, URLs in text) are identifiers, not claims", async () => {
    const { checkAffiliation } = (await import("../../../../../scripts/check-affiliation.mjs")) as { checkAffiliation: (dir: string) => Array<{ file: string; claim: string }> };
    const u = "https://openai.com.tr/blog/openai-microsoft-partnership-timeline/";
    const ext = "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners";
    const ld = { "@graph": [{ "@type": "Article", "@id": `${u}#article`, url: u, image: "https://openai.com.tr/og/en/blog/who-owns-openai.png", citation: [{ "@type": "CreativeWork", name: "Models from partners", url: ext }] }] };
    const html = (extra: string) =>
      `<!DOCTYPE html><html lang="en"><head><title>Timeline</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><main><p>The full list is at ${ext} and https://openai.com.tr/tr/blog/microsoft-openai-ortakligi/.</p>${extra}</main></body></html>`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-affiliation-url-"));
    fs.mkdirSync(path.join(dir, "a"));
    fs.mkdirSync(path.join(dir, "b"));
    fs.writeFileSync(path.join(dir, "a/index.html"), html(""));
    fs.writeFileSync(path.join(dir, "b/index.html"), html("<p>openai.com.tr/blog/x is OpenAI's official partner.</p>"));
    expect([...new Set(checkAffiliation(dir).map((e) => e.file))]).toEqual(["b/index.html"]);
  });
});

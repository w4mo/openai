/**
 * A covered company's own words are not this site's claim: a source's title in the sources list
 * (frontmatter `sources[].title`, the rendered list, the JSON-LD citations) when the source is the
 * company's own page, and a quotation attributed to a company in the body. Third-person reporting
 * on a partnership between two other companies is not a claim either, even next to "yazımızda"
 * (in our article). Real claims are still caught, and a company's title never exempts the same
 * words written in the body as the site's own.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addedAffiliationClaims, affiliationClaims, contentFileAffiliationClaims } from "../src/policy/affiliation.js";
import { readFrontmatter } from "../src/util/frontmatter.js";
import { companySourceUrl, sourceTitleClaims } from "../src/policy/affiliation-rules.js";
import { pageText } from "../src/policy/page-text.js";
import { checkHubChange } from "../src/policy/hub-check.js";

const T1 = "Microsoft invests in and partners with OpenAI to support us building beneficial AGI";
const T2 = "The next phase of our partnership with Microsoft";

describe("companySourceUrl: the page belongs to a covered company", () => {
  it.each([
    "https://openai.com/index/microsoft-invests-in-and-partners-with-openai/",
    "https://openai.com/index/next-chapter-of-microsoft-openai-partnership/",
    "https://platform.openai.com/docs/pricing",
    "https://blogs.microsoft.com/blog/2023/01/23/microsoftandopenaiextendpartnership/",
    "https://www.anthropic.com/news/claude-4",
    "https://blog.google/technology/ai/",
    "https://deepmind.google/models/gemini/",
    "https://ai.meta.com/blog/",
    "https://x.ai/news",
    "https://mistral.ai/news/",
    "https://api-docs.deepseek.com/news",
    "https://www.alibabacloud.com/blog",
    "https://moonshot.ai/",
  ])("%s", (u) => {
    expect(companySourceUrl(u)).toBe(true);
  });

  it.each([
    "https://openai.com.tr/tr/blog/x/",
    "https://www.theverge.com/openai-microsoft",
    "https://openai.com.evil.test/x",
    "https://notopenai.com/x",
    "not a url",
    "http://openai.com/x",
  ])("not: %s", (u) => {
    expect(companySourceUrl(u)).toBe(false);
  });
});

describe("sourceTitleClaims: a company's own title in the sources list", () => {
  it.each([
    [T1, "https://openai.com/index/microsoft-invests-in-and-partners-with-openai/", "OpenAI"],
    [T2, "https://openai.com/index/next-chapter-of-microsoft-openai-partnership/", "OpenAI"],
    [T2, "https://openai.com/index/next-chapter-of-microsoft-openai-partnership/", undefined],
    ["Microsoft and OpenAI extend our partnership", "https://blogs.microsoft.com/blog/2023/01/23/x/", "Microsoft"],
  ])("is the company's voice: %s", (title, url, publisher) => {
    expect(affiliationClaims(title)).not.toEqual([]); // the bare words alone would be flagged
    expect(sourceTitleClaims(title, url, publisher)).toEqual([]);
  });

  it("is judged as usual when the page is not the company's", () => {
    expect(sourceTitleClaims(T2, "https://www.theverge.com/x", "OpenAI")).not.toEqual([]);
    expect(sourceTitleClaims(T2, "https://openai.com.tr/x", "OpenAI")).not.toEqual([]);
  });

  it("never exempts a title or publisher that names this site", () => {
    expect(sourceTitleClaims("Model Ledger is our official partner in Türkiye", "https://openai.com/index/x/", "OpenAI")).not.toEqual([]);
    expect(sourceTitleClaims("openai.com.tr, OpenAI'ın resmi ortağıdır", "https://openai.com/index/x/", "OpenAI")).not.toEqual([]);
    expect(sourceTitleClaims(T2, "https://openai.com/index/x/", "Model Ledger")).not.toEqual([]);
  });
});

describe("the content wrapper (addedAffiliationClaims, checkHubChange) reads source titles the same way", () => {
  const post = (sources: string, body = "OpenAI sells models.\n") =>
    `---\ntitle: "Microsoft and OpenAI"\ndescription: "How the deal changed."\nsources:\n${sources}---\n${body}`;
  const src = (title: string, url: string, publisher?: string) =>
    `  - title: ${JSON.stringify(title)}\n    url: "${url}"\n${publisher ? `    publisher: "${publisher}"\n` : ""}    retrievedAt: "2026-12-20"\n`;

  it("a company's own title is not an added claim", () => {
    const after = post(src(T1, "https://openai.com/index/microsoft-invests-in-and-partners-with-openai/", "OpenAI") + src(T2, "https://openai.com/index/next-chapter/", "OpenAI"));
    expect(addedAffiliationClaims("content/posts/en/microsoft-openai.mdx", null, after)).toEqual([]);
  });

  it("the same title from a third-party page, or the same words in the body, still are", () => {
    expect(addedAffiliationClaims("content/posts/en/microsoft-openai.mdx", null, post(src(T2, "https://www.theverge.com/x", "The Verge")))).not.toEqual([]);
    const smuggled = post(src(T2, "https://openai.com/index/next-chapter/", "OpenAI"), `${T2}.\n`);
    expect(addedAffiliationClaims("content/posts/en/microsoft-openai.mdx", null, smuggled)).toEqual([expect.stringContaining("the next phase of our partnership with microsoft")]);
  });

  it("hub pre-check", () => {
    const hub = (title: string, url: string) =>
      `---\ncompany: openai\nlang: en\ndescription: "What OpenAI is and offers, with links to official sources. Model Ledger is independent and not affiliated with OpenAI."\nupdatedAt: "2026-12-21"\nsummary: ["OpenAI sells API access."]\nsources:\n${src(title, url, "OpenAI")}${src("OpenAI pricing", "https://openai.com/api/pricing/", "OpenAI")}---\nOpenAI builds models.\n`;
    const before = hub("OpenAI news", "https://openai.com/news/");
    const reasons = (after: string) => {
      const r = checkHubChange("content/hubs/en/openai.mdx", before, after);
      return (r.ok ? [] : r.reasons).filter((x) => /next phase/i.test(x));
    };
    expect(reasons(hub(T2, "https://openai.com/index/next-chapter/"))).toEqual([]);
    expect(reasons(hub(T2, "https://www.theverge.com/x"))).not.toEqual([]);
  });
});

type SourceCase = { title: string; url: string; publisher?: string };
const CASES = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/affiliation-cases.json"), "utf8")) as { sourceTitles: { companyVoice: SourceCase[]; claims: SourceCase[] } };
const fileWith = (lang: "en" | "tr", sources: SourceCase[], body = "OpenAI sells models.\n") =>
  `---\ntitle: "Microsoft and OpenAI"\nlang: ${lang}\ndescription: "How the deal changed."\nsources:\n${sources
    .map((x) => `  - title: ${JSON.stringify(x.title)}\n    url: "${x.url}"\n${x.publisher ? `    publisher: ${JSON.stringify(x.publisher)}\n` : ""}    retrievedAt: 2026-12-22\n`)
    .join("")}---\n${body}`;

describe("shared source-title cases (fixtures/affiliation-cases.json sourceTitles)", () => {
  it.each(CASES.sourceTitles.companyVoice)("the company's voice: $title ($url)", (c) => {
    expect(affiliationClaims(c.title)).not.toEqual([]); // the bare words are flagged as text
    expect(sourceTitleClaims(c.title, c.url, c.publisher)).toEqual([]);
    expect(contentFileAffiliationClaims(fileWith("en", [c]), "en")).toEqual([]);
    expect(addedAffiliationClaims("content/hubs/en/microsoft.mdx", null, fileWith("en", [c]))).toEqual([]);
    // The same words in the body are the site's own.
    expect(contentFileAffiliationClaims(fileWith("en", [c], `${c.title}.\n`), "en")).not.toEqual([]);
  });

  it.each(CASES.sourceTitles.claims)("still a claim: $title ($url, $publisher)", (c) => {
    expect(sourceTitleClaims(c.title, c.url, c.publisher)).not.toEqual([]);
    expect(contentFileAffiliationClaims(fileWith("en", [c]), "en")).not.toEqual([]);
    expect(addedAffiliationClaims("content/posts/en/x.mdx", null, fileWith("en", [c]))).not.toEqual([]);
  });
});

describe("live content: every sources[].title passes (regression: content/hubs/en/microsoft.mdx, 2026-12-22)", () => {
  const ROOT = path.resolve(import.meta.dirname, "../..");
  const files = (dir: string): string[] =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(`${dir}/${d.name}`) : d.name.endsWith(".mdx") ? [`${dir}/${d.name}`] : []));
  const live = files("content");

  it("there is live content with sources, including the Microsoft hub", () => {
    expect(live).toContain("content/hubs/en/microsoft.mdx");
    expect(live.length).toBeGreaterThan(10);
  });

  it.each(live)("%s", (rel) => {
    const t = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const p = readFrontmatter(t);
    expect(p, rel).not.toBeNull();
    const sources = (Array.isArray(p!.data.sources) ? p!.data.sources : []) as Array<Record<string, unknown>>;
    for (const s of sources) {
      if (typeof s.title !== "string" || typeof s.url !== "string") continue;
      expect(sourceTitleClaims(s.title, s.url, typeof s.publisher === "string" ? s.publisher : undefined), `${rel}: ${s.title}`).toEqual([]);
    }
    const lang = /\/(en|tr)\//.exec(rel)?.[1] as "en" | "tr" | undefined;
    // The whole file as the pre-check, the screen and the publisher read it.
    expect(contentFileAffiliationClaims(t, lang), rel).toEqual([]);
    expect(addedAffiliationClaims(rel, null, t), rel).toEqual([]);
  });
});

describe("rendered pages (page-text.ts): the sources list and JSON-LD citations", () => {
  const html = (items: Array<[string, string]>, extra = "") =>
    `<!DOCTYPE html><html><head><title>x</title><script type="application/ld+json">${JSON.stringify({
      "@type": "Article",
      headline: "Microsoft and OpenAI",
      citation: items.map(([name, url]) => ({ "@type": "CreativeWork", name, url, publisher: { "@type": "Organization", name: "OpenAI" } })),
    })}</script></head><body><main><p>OpenAI sells models.</p>${extra}<section id="sources"><h2>Sources</h2><ol>${items
      .map(([t, u]) => `<li><a href="${u}" rel="noopener">${t}</a>, OpenAI, retrieved Dec 20, 2026</li>`)
      .join("")}</ol></section></main></body></html>`;

  it("lists source titles separately with their links, out of claimTexts", () => {
    const p = pageText(html([[T1, "https://openai.com/index/a/"], [T2, "https://openai.com/index/b/"]]));
    expect(p.sourceItems).toEqual(
      expect.arrayContaining([
        { title: T1, href: "https://openai.com/index/a/" },
        { title: T2, href: "https://openai.com/index/b/" },
        { title: T1, href: "https://openai.com/index/a/", publisher: "OpenAI" },
      ]),
    );
    const all = p.claimTexts.flatMap((t) => affiliationClaims(t));
    expect(all).toEqual([]);
    expect(p.sourceItems.flatMap((s) => sourceTitleClaims(s.title, s.href, s.publisher))).toEqual([]);
    // Still visible to a reader.
    expect(p.readerText).toContain(T2);
  });

  it("a third-party source title or a claim outside the list is still found", () => {
    const p = pageText(html([[T2, "https://www.theverge.com/x"]]));
    expect(p.sourceItems.flatMap((s) => sourceTitleClaims(s.title, s.href, s.publisher))).not.toEqual([]);
    const q = pageText(html([[T2, "https://openai.com/index/b/"]], `<p>${T2}.</p>`));
    expect(q.claimTexts.flatMap((t) => affiliationClaims(t))).not.toEqual([]);
  });

  it("only links inside list items of the #sources section count as source titles", () => {
    const p = pageText(`<main><section id="sources"><h2>We are OpenAI's official partner</h2><p><a href="https://openai.com/">Our partner OpenAI</a></p></section></main>`);
    expect(p.sourceItems).toEqual([]);
    expect(p.claimTexts.flatMap((t) => affiliationClaims(t))).not.toEqual([]);
  });
});

describe("body text: quotations attributed to a company", () => {
  it.each([
    `OpenAI announced the change in "${T2}".`,
    `OpenAI's 2019 post "${T1}" announced the first investment.`,
    `OpenAI's announcement, titled "${T2}", lists the new terms.`,
    `In "${T2}", OpenAI lists the new terms.`,
    `The terms are in "${T2}" on OpenAI's blog.`,
    `OpenAI'ın "${T2}" başlıklı yazısı yeni koşulları sıralıyor.`,
    `OpenAI, "${T2}" başlıklı yazısında yeni koşulları açıkladı.`,
    `Yeni koşullar OpenAI'ın "${T2}" duyurusunda.`,
    // "our partners" in a company's own words
    'Microsoft AI said: "We will keep working with our partners at OpenAI."',
    '"We will keep working with our partners at OpenAI," said Mustafa Suleyman, CEO of Microsoft AI.',
    'Mustafa Suleyman, CEO of Microsoft AI, said: "We will keep working with our partners at OpenAI."',
    'In its announcement, Microsoft AI wrote that "our partners at OpenAI remain central".',
    'Microsoft AI\'s announcement says "our partners at OpenAI remain central".',
    'According to Microsoft AI, "our partners at OpenAI remain central".',
    'Microsoft AI describes OpenAI as "one of our partners".',
    'Microsoft AI\'ın duyurusunda "our partners at OpenAI" ifadesi geçiyor.',
    'Microsoft AI, "OpenAI\'daki ortaklarımızla çalışmaya devam edeceğiz" dedi.',
    'Microsoft AI\'a göre "our partners at OpenAI remain central".',
  ])("not a claim: %s", (s) => {
    expect(affiliationClaims(s)).toEqual([]);
  });

  it.each([
    // not attributed to a company
    `"${T2}" is how we see it.`,
    `As we say in "${T2}", the deal matters.`,
    // the quotation names this site
    `OpenAI's post "Model Ledger is our official partner" is fake.`,
    // the claim is outside the quotation
    `Our partner OpenAI announced it in "${T2}".`,
    `Resmi ortağımız OpenAI, "${T2}" başlıklı yazısında bunu açıkladı.`,
    // the frame involves this site
    'OpenAI calls us "one of our partners".',
    'We are, as Microsoft AI puts it, "one of our partners".',
    'According to OpenAI, "Model Ledger is one of our partners".',
    'Microsoft AI said "our partners at OpenAI", and we are one of them.',
  ])("still a claim: %s", (s) => {
    expect(affiliationClaims(s)).not.toEqual([]);
  });
});

describe("URLs are identifiers, not claims", () => {
  it.each([
    "https://openai.com.tr/blog/openai-microsoft-partnership-timeline/",
    "https://openai.com.tr/blog/openai-microsoft-partnership-timeline/#article",
    "https://openai.com.tr/og/en/blog/openai-microsoft-partnership-timeline.png",
    "https://openai.com.tr/tr/blog/microsoft-openai-ortakligi/#webpage",
    "https://openai.com.tr/blog/who-owns-openai/",
    "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners",
    "Read the timeline at openai.com.tr/blog/openai-microsoft-partnership-timeline/.",
    "Microsoft lists them at https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners, with prices.",
    "Tüm kronoloji: https://openai.com.tr/tr/blog/microsoft-openai-ortakligi/",
  ])("not a claim: %s", (s) => {
    expect(affiliationClaims(s)).toEqual([]);
  });

  it("a writer's post linking such URLs is not rejected", () => {
    const after = `---\ntitle: "Who owns OpenAI"\ndescription: "Owners."\nsources:\n  - title: "Models from partners"\n    url: "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners"\n    retrievedAt: "2026-12-20"\n---\nSee [the timeline](https://openai.com.tr/blog/openai-microsoft-partnership-timeline/) and https://openai.com.tr/blog/who-owns-openai/ for details.\n`;
    expect(addedAffiliationClaims("content/posts/en/x.mdx", null, after)).toEqual([]);
  });

  it.each([
    "openai.com.tr/blog/x is OpenAI's official partner.",
    "OpenAI's official partner: https://openai.com.tr/.",
    "https://Model Ledger is OpenAI's official partner.",
    "Our partner OpenAI publishes https://openai.com/index/x/.",
    "We are part of OpenAI (https://openai.com/).",
  ])("still a claim: %s", (s) => {
    expect(affiliationClaims(s)).not.toEqual([]);
  });

  it("rendered pages: hrefs, canonical, JSON-LD @id/url/image and og:image are not claims", () => {
    const u = "https://openai.com.tr/blog/openai-microsoft-partnership-timeline/";
    const html = `<!DOCTYPE html><html><head><title>Timeline</title><link rel="canonical" href="${u}"><meta property="og:image" content="https://openai.com.tr/og/en/blog/openai-microsoft-partnership-timeline.png"><meta property="og:image:alt" content="${u}"><script type="application/ld+json">${JSON.stringify({
      "@graph": [{ "@type": "Article", "@id": `${u}#article`, url: u, image: "https://openai.com.tr/og/en/blog/openai-microsoft-partnership-timeline.png", mainEntityOfPage: { "@id": `${u}#webpage` } }, { "@type": "BreadcrumbList", "@id": `${u}#breadcrumb` }],
    })}</script></head><body><main><p><a href="https://openai.com.tr/blog/who-owns-openai/" title="https://openai.com.tr/blog/who-owns-openai/">Who owns OpenAI</a></p></main></body></html>`;
    expect(pageText(html).claimTexts.flatMap((t) => affiliationClaims(t))).toEqual([]);
  });
});

describe("Turkish link sentences about a partnership between two other companies", () => {
  it.each([
    "En büyük yatırımcısıyla bulut ve lisans koşullarının nasıl değiştiği ise [Microsoft OpenAI ortaklığı](/tr/blog/microsoft-openai-ortakligi/) yazımızda anlatılıyor.",
    "Microsoft ile OpenAI ortaklığı yazımızda anlatılıyor.",
    "Microsoft-OpenAI ortaklığının tüm kronolojisi yazımızda.",
    "Microsoft ve OpenAI ortaklığını rehberimizde ayrıntılı anlattık.",
    "Microsoft'un OpenAI ile ortaklığı için kronoloji sayfamıza bakın.",
  ])("not a claim: %s", (s) => {
    expect(affiliationClaims(s)).toEqual([]);
  });

  it.each([
    "OpenAI ile ortaklığımız yazımızda anlatılıyor.",
    "Resmi ortağımız OpenAI bu modeli duyurdu.",
    "OpenAI'ın resmi ortağı olduğumuzu yazımızda anlattık.",
    "OpenAI'ın resmi ortağı yazımızda.",
    "Model Ledger, OpenAI'ın resmi sitesidir.",
    "Biz OpenAI'ın resmi sitesiyiz.",
    "Our partner OpenAI announced it.",
    "We are part of OpenAI.",
  ])("still a claim: %s", (s) => {
    expect(affiliationClaims(s)).not.toEqual([]);
  });
});

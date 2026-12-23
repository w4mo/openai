/**
 * Parsers on recorded fixtures (retrieved 2026-12-22, see test/fixtures/sources/README.md):
 * the HTML text extractor and normaliser, the block-page gates, the line diff, and the
 * RSS/Atom feed parser.
 */
import { describe, expect, it } from "vitest";
import { collapsedComparedTo, detectBlockPage, diffLines, extractPage, extractPlain, normalizeLines, stripTracking } from "../src/sources/extract.js";
import { FeedParseError, parseFeed } from "../src/sources/feed.js";
import { fixture, page } from "./sources-kit.js";

describe("page extraction (recorded pages)", () => {
  it("extracts a pricing page's text without markup, scripts or navigation", () => {
    const p = extractPage(fixture("deepseek-pricing.html"));
    expect(p.title).toContain("Pricing");
    expect(p.text.length).toBeGreaterThan(1000);
    expect(p.text).toMatch(/\$\s?\d|per 1M|1M/i);
    expect(p.text).not.toMatch(/<\/?(div|span|script|style)\b/i);
    expect(p.text).not.toMatch(/function\s*\(|window\.|__NEXT_DATA__|@media/);
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("extracts a changelog page with dated entries", () => {
    const p = extractPage(fixture("deepseek-updates.html"));
    expect(p.text).toMatch(/20\d\d-\d\d-\d\d|Date:|20\d\d/);
    expect(p.lines.length).toBeGreaterThan(20);
    expect(p.text.length).toBeGreaterThan(2000);
  });

  it("is deterministic: the same document always has the same hash", () => {
    const a = extractPage(fixture("deepseek-pricing.html"));
    const b = extractPage(fixture("deepseek-pricing.html"));
    expect(a.hash).toBe(b.hash);
  });

  it("treats markdown (text/plain) the same way, line by line", () => {
    const p = extractPlain(fixture("gemini-deprecations.md"));
    expect(p.lines.length).toBeGreaterThan(20);
    expect(p.text).toMatch(/gemini/i);
  });
});

describe("normalisation (cosmetic noise must not look like change)", () => {
  const base = (extra: string) => page(`<p>Model A costs $1.00 per 1M input tokens.</p>${extra}`);

  it("ignores relative times, copyright years, per-load tokens and tracking parameters", () => {
    const a = extractPage(base(`<p>Posted 3 hours ago</p><p>© 2026 Example</p><p>session abcdefghijklmnop1234567890XYZ12</p><p>See https://example.com/x?utm_source=a&id=7</p><p>Last updated December 22, 2026</p>`));
    const b = extractPage(base(`<p>Posted 5 days ago</p><p>© 2027 Example</p><p>session zyxwvutsrqponm0987654321ABC98</p><p>See https://example.com/x?id=7&utm_source=zzz</p><p>Last updated January 3, 2027</p>`));
    expect(b.hash).toBe(a.hash);
  });

  it("ignores navigation, header, footer, scripts, styles and hidden blocks", () => {
    const a = extractPage(base(""));
    const withNoise = page(`<p>Model A costs $1.00 per 1M input tokens.</p><style>.x{color:red}</style><div hidden>secret banner</div><aside>ad one</aside>`)
      .replace("<nav>", "<header>Menu A</header><nav>")
      .replace("(c) 2026 Example Corp", "(c) 2030 Other Corp, cookies settings");
    expect(extractPage(withNoise).hash).toBe(a.hash);
  });

  it("keeps real price and date changes", () => {
    const a = extractPage(base(""));
    const b = extractPage(page(`<p>Model A costs $0.80 per 1M input tokens.</p>`));
    expect(b.hash).not.toBe(a.hash);
    const d = diffLines(a.lines, b.lines);
    expect(d.added.join("\n")).toContain("$0.80");
    expect(d.removed.join("\n")).toContain("$1.00");
  });

  it("strips tracking parameters and the fragment but keeps real ones", () => {
    expect(stripTracking("https://x.test/a//b?utm_medium=e&ref=1&model=gpt#top")).toBe("https://x.test/a/b?model=gpt");
    expect(normalizeLines(["Visit https://x.test/p?fbclid=abc now"])).toEqual(["Visit https://x.test/p now"]);
  });
});

describe("diff", () => {
  it("lists added and removed lines, ignores reordering, and caps the output", () => {
    expect(diffLines(["a", "b", "c"], ["c", "b", "a"])).toMatchObject({ addedTotal: 0, removedTotal: 0 });
    const d = diffLines(["a", "b"], ["a", "x", "y"]);
    expect(d).toMatchObject({ added: ["x", "y"], removed: ["b"], addedTotal: 2, removedTotal: 1, truncated: false });
    const many = Array.from({ length: 200 }, (_, i) => `line ${i}`);
    const capped = diffLines([], many, { maxLines: 10, maxLineChars: 5, maxTotalChars: 1000 });
    expect(capped.added).toHaveLength(10);
    expect(capped).toMatchObject({ addedTotal: 200, truncated: true });
    expect(capped.added[0]!.length).toBeLessThanOrEqual(9);
  });

  it("flags a bulk rewrite", () => {
    const old = Array.from({ length: 60 }, (_, i) => `old line ${i}`);
    const neu = Array.from({ length: 60 }, (_, i) => `new line ${i}`);
    expect(diffLines(old, neu).bulk).toBe(true);
    expect(diffLines(old, [...old.slice(0, 59), "changed"]).bulk).toBe(false);
  });
});

describe("block pages are never content", () => {
  it("recognises the recorded Cloudflare challenge as a bot challenge", () => {
    const html = fixture("xai-news-challenge.html");
    expect(detectBlockPage(html, extractPage(html).text)).toBe("bot_challenge");
  });

  it("recognises a login wall but not a long article that mentions logging in", () => {
    const wall = `<html><head><title>Sign in</title></head><body><form><h1>Sign in to continue</h1><input type="password" name="p"></form></body></html>`;
    expect(detectBlockPage(wall, extractPage(wall).text)).toBe("login_wall");
    const article = page(`<p>${"You can log in to the dashboard to see usage. ".repeat(200)}</p>`, "Docs");
    expect(detectBlockPage(article, extractPage(article).text)).toBeNull();
  });

  it("detects a collapsed body relative to the last version", () => {
    expect(collapsedComparedTo(50_000, 3_000)).toBe(true);
    expect(collapsedComparedTo(50_000, 30_000)).toBe(false);
    expect(collapsedComparedTo(800, 10)).toBe(false);
  });
});

describe("feeds (recorded RSS and Atom)", () => {
  it("parses the recorded RSS feed: id, link, title, date", () => {
    const entries = parseFeed(fixture("mistral-news.rss.xml"));
    expect(entries.length).toBeGreaterThan(5);
    const first = entries[0]!;
    expect(first.id).toMatch(/^https:\/\/mistral\.ai\//);
    expect(first.title.length).toBeGreaterThan(3);
    expect(first.publishedAt).toBeInstanceOf(Date);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it("parses the recorded Atom feed", () => {
    const entries = parseFeed(fixture("gcloud-status.atom.xml"));
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]!.link).toMatch(/^https:\/\//);
    expect(entries[0]!.publishedAt).toBeInstanceOf(Date);
    expect(entries[0]!.title.length).toBeGreaterThan(0);
  });

  it("dedupes by GUID, falls back to the link, handles CDATA and entities, strips tracking", () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title><![CDATA[Price &amp; limits <b>change</b>]]></title><link>https://a.test/p?utm_source=x</link><guid>g-1</guid><pubDate>Tue, 22 Dec 2026 03:28:34 GMT</pubDate><description>&lt;p&gt;Input is now &lt;b&gt;$1&lt;/b&gt;&lt;/p&gt;</description></item>
      <item><title>Dup</title><link>https://a.test/other</link><guid>g-1</guid></item>
      <item><title>No guid</title><link>https://a.test/n</link></item>
    </channel></rss>`;
    const e = parseFeed(xml);
    expect(e.map((x) => x.id)).toEqual(["g-1", "https://a.test/n"]);
    expect(e[0]).toMatchObject({ title: "Price & limits change", link: "https://a.test/p", summary: "Input is now $1" });
  });

  it("refuses a body that is not a feed (an HTML page served as 200)", () => {
    expect(() => parseFeed("<html><body>Just a moment...</body></html>")).toThrow(FeedParseError);
    expect(() => parseFeed("")).toThrow(FeedParseError);
  });
});

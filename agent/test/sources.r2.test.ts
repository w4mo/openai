/**
 * 4.R2: source detection hardening: charset decoding, robots.txt groups per RFC 9309, feed
 * item identity, content-type gate, redirect rules. Scripted fetch; no network, no model.
 */
import { describe, expect, it } from "vitest";
import { isTextual } from "../src/sources/detect.js";
import { entryIdentity, normalizeLink } from "../src/sources/feed.js";
import { charsetOfDocument, charsetOfHeader, decodeBody } from "../src/sources/fetcher.js";
import { parseRobots, robotsAllows } from "../src/sources/robots.js";
import { parseRegistry } from "../src/sources/registry.js";
import { def, fakeWeb, makeKit, page } from "./sources-kit.js";

const URL1 = "https://pricing.example.com/p";
// "Fiyatlandırma: İstanbul, ŞĞÜÖÇ ığüşöç" in windows-1254 / ISO-8859-9 bytes.
const TURKISH = "Fiyatlandırma: İstanbul, ŞĞÜÖÇ ığüşöç";
const LATIN5 = Uint8Array.from(
  [...TURKISH].map((ch) => ({ ı: 0xfd, İ: 0xdd, ş: 0xfe, Ş: 0xde, ğ: 0xf0, Ğ: 0xd0, ü: 0xfc, Ü: 0xdc, ö: 0xf6, Ö: 0xd6, ç: 0xe7, Ç: 0xc7 })[ch as "ı"] ?? ch.charCodeAt(0)),
);

describe("charset", () => {
  it("honours the Content-Type header: windows-1254 and ISO-8859-9", () => {
    expect(decodeBody(Buffer.from(LATIN5), "text/html; charset=windows-1254")).toBe(TURKISH);
    expect(decodeBody(Buffer.from(LATIN5), 'text/html; charset="ISO-8859-9"')).toBe(TURKISH);
    expect(charsetOfHeader("text/html;charset=UTF-8")).toBe("utf-8");
    expect(charsetOfHeader("text/html")).toBeNull();
  });

  it("falls back to the HTML meta tag or the XML prolog, then UTF-8", () => {
    const html = (head: string) => Buffer.concat([Buffer.from(`<!doctype html><html><head>${head}</head><body><p>`), Buffer.from(LATIN5), Buffer.from("</p></body></html>")]);
    expect(decodeBody(html('<meta charset="windows-1254">'), "text/html")).toContain(TURKISH);
    expect(decodeBody(html('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-9">'), null)).toContain(TURKISH);
    expect(charsetOfDocument('<?xml version="1.0" encoding="ISO-8859-9"?><rss/>')).toBe("iso-8859-9");
    expect(decodeBody(Buffer.from("İstanbul ğüşöç"), "text/html")).toBe("İstanbul ğüşöç");
    expect(decodeBody(Buffer.from("﻿çay"), "text/plain")).toBe("çay");
  });

  it("an unknown charset label does not break decoding", () => {
    expect(decodeBody(Buffer.from("abc"), "text/html; charset=klingon")).toBe("abc");
  });

  it("a windows-1254 page source is read correctly end to end", async () => {
    const body = Buffer.concat([Buffer.from("<!doctype html><html><head><meta charset='windows-1254'><title>Fiyat</title></head><body><main><p>"), Buffer.from(LATIN5), Buffer.from("</p><p>" + "Her model için fiyatlar burada listelenir. ".repeat(10) + "</p></main></body></html>")]);
    const web = fakeWeb({ [URL1]: { bytes: body, headers: { "content-type": "text/html" } } });
    const kit = makeKit(web);
    await kit.register([def({ id: "pricing", url: URL1 })]);
    expect((await kit.check("pricing")).detail.outcome).toBe("baseline");
    expect((await kit.rec("pricing")).meta.lastText).toContain(TURKISH);
  });
});

describe("robots.txt groups (RFC 9309)", () => {
  const allows = (txt: string, path = "/pricing") => robotsAllows(parseRobots(txt), path);

  it("matches the product token only, case-insensitively", () => {
    expect(allows("User-agent: ModelLedgerBot\nDisallow: /\n")).toBe(false);
    expect(allows("User-agent: MODELLEDGERBOT\nDisallow: /\n")).toBe(false);
    expect(allows("User-agent: modelledgerbot/0.1\nDisallow: /\n")).toBe(false);
  });

  it("a name that is only part of ours is another crawler: '*' applies", () => {
    for (const other of ["bot", "model", "ledger", "modelledger", "ModelLedgerBot2"]) {
      expect(allows(`User-agent: ${other}\nDisallow:\n\nUser-agent: *\nDisallow: /\n`), other).toBe(false);
      expect(allows(`User-agent: ${other}\nDisallow: /\n\nUser-agent: *\nAllow: /\n`), other).toBe(true);
    }
  });

  it("our group beats '*' in either order; with none, '*' is the fallback; several groups naming us are combined", () => {
    expect(allows("User-agent: modelledgerbot\nAllow: /\n\nUser-agent: *\nDisallow: /\n")).toBe(true);
    expect(allows("User-agent: *\nDisallow: /\n\nUser-agent: modelledgerbot\nAllow: /\n")).toBe(true);
    expect(allows("User-agent: *\nDisallow: /\n")).toBe(false);
    expect(allows("User-agent: otherbot\nDisallow: /\n")).toBe(true);
    const combined = "User-agent: modelledgerbot\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n\nUser-agent: modelledgerbot\nDisallow: /c\n";
    expect(allows(combined, "/a")).toBe(false);
    expect(allows(combined, "/c")).toBe(false);
    expect(allows(combined, "/b")).toBe(true);
  });

  it("one group with several user-agent lines applies to each of them", () => {
    expect(allows("User-agent: otherbot\nUser-agent: ModelLedgerBot\nDisallow: /\n")).toBe(false);
  });
});

describe("feed item identity (P4-02)", () => {
  const e = (id: string, link: string) => ({ id, link });

  it("GUID first, then the normalised link", () => {
    expect(entryIdentity(e("post-1", "https://b.example/a"))).toBe(entryIdentity(e("post-1", "https://b.example/a/?utm_source=x")));
    expect(entryIdentity(e("post-1", "https://b.example/a"))).not.toBe(entryIdentity(e("post-2", "https://b.example/a")));
    expect(entryIdentity(e("https://b.example/a", "https://b.example/a"))).toBe(entryIdentity(e("https://B.example/a/#top", "https://B.example/a/#top")));
  });

  it("normalises trailing slash, tracking parameters, fragment and host case, keeping real query parameters", () => {
    const base = "https://blog.example.com/news/gpt-9";
    for (const v of [`${base}/`, `${base}?utm_source=rss&fbclid=1`, `${base}#c`, "https://BLOG.Example.COM/news/gpt-9", `${base}/?utm_medium=x#y`]) expect(normalizeLink(v)).toBe(base);
    expect(normalizeLink("https://x.example/?b=2&a=1")).toBe(normalizeLink("https://x.example/?a=1&b=2"));
    expect(normalizeLink("https://x.example/a?id=1")).not.toBe(normalizeLink("https://x.example/a?id=2"));
    expect(normalizeLink("https://x.example/")).toBe("https://x.example/");
  });

  it("an item remembered by an older version (raw link hash) is not news again after the upgrade", async () => {
    const FEED = "https://blog.example.com/feed.xml";
    const d = "Tue, 22 Dec 2026 08:00:00 GMT";
    const item = `<item><title>T</title><link>https://blog.example.com/a/</link><pubDate>${d}</pubDate></item>`;
    const web = fakeWeb({ [FEED]: { body: `<?xml version="1.0"?><rss version="2.0"><channel><title>B</title>${item}</channel></rss>` } });
    const kit = makeKit(web);
    await kit.register([def({ id: "blog", url: FEED, method: "feed", kind: "feed" })]);
    const { createHash } = await import("node:crypto");
    const legacy = createHash("sha256").update("https://blog.example.com/a/").digest("hex").slice(0, 16);
    const { source } = await kit.rec("blog");
    await kit.state.patchFetchState(source.id, { lastHash: "old", lastText: legacy });
    expect((await kit.check("blog")).detail.outcome).toBe("unchanged");
  });
});

describe("content type gate (P4-07)", () => {
  it("text, HTML, XML and JSON are pages; PDFs, images and binary bodies are not", () => {
    for (const t of ["text/html; charset=utf-8", "text/plain", "application/xhtml+xml", "application/json", "application/xml", "application/ld+json"]) expect(isTextual(t, "x"), t).toBe(true);
    for (const t of ["application/pdf", "image/png", "application/octet-stream", "application/zip", "video/mp4"]) expect(isTextual(t, "x"), t).toBe(false);
    expect(isTextual(null, "<html>")).toBe(true);
    expect(isTextual(null, "%PDF-1.7 ...")).toBe(false);
    expect(isTextual(null, "ab\u0000cd")).toBe(false);
  });

  it("a binary content type is a failed check with the type in the message, and keeps the baseline", async () => {
    const web = fakeWeb({ [URL1]: { body: page("<p>Model A costs $1.00 per 1M input tokens.</p>") } });
    const kit = makeKit(web);
    await kit.register([def({ id: "pricing", url: URL1 })]);
    await kit.check("pricing");
    const base = (await kit.rec("pricing")).meta.lastHash;
    web.set(URL1, { body: "x".repeat(5000), headers: { "content-type": "image/png" } });
    kit.clock.advance(3_600_000);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "parse_error", changed: false });
    expect(r.error).toContain("image/png");
    expect((await kit.rec("pricing")).meta.lastHash).toBe(base);
  });
});

describe("registry alternateHosts", () => {
  it("is optional, validated as bare hostnames", () => {
    const ok = JSON.stringify({ version: 1, sources: [{ id: "a", company: "openai", kind: "blog", url: "https://a.example/", method: "page", priority: "high", frequency: "daily", alternateHosts: ["b.example"] }] });
    expect(parseRegistry(ok)[0]!.alternateHosts).toEqual(["b.example"]);
    expect(() => parseRegistry(ok.replace("b.example", "https://b.example/x"))).toThrow();
  });
});

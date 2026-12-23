import type { Post } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { absoluteUrl, homeUrl, postUrl } from "@/lib/routes";
import { emitRfc822 } from "@/lib/site-dates";
import { XML_DECL, xmlEscape } from "./xml";

export const FEED_LIMIT = 30;

export function feedPath(lang: Lang): string {
  return lang === "en" ? "/feed.xml" : `/${lang}/feed.xml`;
}

/** RFC 822 date of a content date: the start of that day in Europe/Istanbul (lib/site-dates.ts), never after `now`. */
export function rfc822(iso: string, now: number = Date.now()): string {
  return emitRfc822(iso, now);
}

/**
 * RSS 2.0 (chosen over Atom for the widest reader support; an item needs only
 * title, link, guid, date and description). The latest `limit` posts by
 * `publishedAt`; `pubDate` is the publication date, `lastBuildDate` the newest
 * `updatedAt`. Each item carries the description plus the key-takeaway summary,
 * never the body. Pure: pass the posts of one language.
 */
export function buildRssFeed(lang: Lang, posts: readonly Post[], limit = FEED_LIMIT, { now = Date.now() }: { now?: number } = {}): string {
  const t = getDictionary(lang);
  const latest = [...posts]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.slug.localeCompare(b.slug))
    .slice(0, limit);
  const lastBuild = latest.reduce<string | null>(
    (best, p) => (best === null || Date.parse(p.updatedAt) > Date.parse(best) ? p.updatedAt : best),
    null,
  );
  const items = latest.map((p) => {
    const url = absoluteUrl(postUrl(p));
    const text = p.summary.length ? `${p.description}\n\n${p.summary.map((s) => `- ${s}`).join("\n")}` : p.description;
    return `    <item>
      <title>${xmlEscape(p.title)}</title>
      <link>${xmlEscape(url)}</link>
      <guid isPermaLink="true">${xmlEscape(url)}</guid>
      <pubDate>${rfc822(p.publishedAt, now)}</pubDate>
      <description>${xmlEscape(text)}</description>
    </item>`;
  });
  const self = absoluteUrl(feedPath(lang));
  return `${XML_DECL}
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xmlEscape(t.siteName)}</title>
    <link>${xmlEscape(absoluteUrl(homeUrl(lang)))}</link>
    <description>${xmlEscape(t.siteDescription)}</description>
    <language>${lang}</language>
${lastBuild ? `    <lastBuildDate>${rfc822(lastBuild, now)}</lastBuildDate>\n` : ""}    <atom:link href="${xmlEscape(self)}" rel="self" type="application/rss+xml" />
${items.join("\n")}
  </channel>
</rss>
`;
}

/**
 * Phase 5 test kit (task 5.T1): small builders shared by the p5 suites. Everything is
 * deterministic: no network, no model, toy exports and scripted fetches only.
 */
import { pageFacts, type SiteScan } from "../../src/audit/site-scan.js";

export const ORIGIN = "https://openai.com.tr";

export const EN_FOOTER = "<footer><p>Written by AI, run by a human publisher.</p><p>Independent publication, not affiliated with OpenAI.</p></footer>";
export const TR_FOOTER = "<footer><p>Yapay zekâ yazıyor, bir insan yayıncı yönetiyor.</p><p>Bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.</p></footer>";

const words = (n: number, w = "analysis") => Array.from({ length: n }, () => w).join(" ");

export interface PageOpts {
  path?: string;
  title?: string;
  robots?: string | null;
  head?: string;
  body?: string;
  words?: number;
  links?: string[];
  footer?: string;
  jsonld?: string | null;
  canonical?: string | null;
}

/** One exported page, shaped like the toy build of audit-kit.ts (and like the real export's essentials). */
export function page(o: PageOpts = {}): string {
  const p = o.path ?? "/openai/";
  const lang = p.startsWith("/tr/") ? "tr" : "en";
  const robots = o.robots === undefined ? "index, follow" : o.robots;
  const canonical = o.canonical === undefined ? `${ORIGIN}${p}` : o.canonical;
  const ld =
    o.jsonld === undefined
      ? `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","@id":"${ORIGIN}${p}#webpage","name":"x"}]}</script>`
      : (o.jsonld ?? "");
  return [
    `<!DOCTYPE html><html lang="${lang}"><head><meta charSet="utf-8"/><title>${o.title ?? "OpenAI: models, API prices and analysis"}</title>`,
    `<meta name="description" content="A description of the page that is long enough to be a description."/>`,
    robots === null ? "" : `<meta name="robots" content="${robots}"/>`,
    canonical === null ? "" : `<link rel="canonical" href="${canonical}"/>`,
    o.head ?? "",
    ld,
    `</head><body><main><h1>OpenAI</h1><p>${o.body ?? words(o.words ?? 400)}</p>`,
    (o.links ?? ["/", "/blog/a/", "/tr/openai/"]).map((l) => `<a href="${l}">${l}</a>`).join(" "),
    `</main>${o.footer ?? (lang === "tr" ? TR_FOOTER : EN_FOOTER)}</body></html>`,
  ].join("");
}

/** A SiteScan from in-memory pages (path -> HTML). */
export function scanOf(pages: Record<string, string>, extra: Partial<SiteScan> = {}): SiteScan {
  const map = new Map(Object.entries(pages).map(([p, html]) => [p, pageFacts(html, p, ORIGIN)]));
  return {
    dir: "/nonexistent",
    origin: ORIGIN,
    pages: map,
    robotsTxt: "User-agent: *\nAllow: /\n",
    sitemapUrls: Object.keys(pages).map((p) => `${ORIGIN}${p}`).sort(),
    sitemapError: null,
    feeds: [],
    ...extra,
  };
}

export const facts = (html: string, p = "/openai/") => pageFacts(html, p, ORIGIN);

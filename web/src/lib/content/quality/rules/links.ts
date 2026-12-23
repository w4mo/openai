import type { Company } from "../../schemas";
import { hostMatches, hostOf, officialDomainsOf } from "../domains";
import { findMentions } from "../entity-index";
import type { PostCtx, World } from "../types";

/** Hosts of this site: a link to them is internal however it is written. */
const SITE_HOSTS = ["openai.com.tr"];

/**
 * A page-like noun after a company's or product's possessive/genitive. English: "OpenAI's (own) pricing page";
 * Turkish: "OpenAI'ın fiyat sayfasında", "Anthropic'in belgelerine", "OpenAI'ın değişiklik günlüğü". At most three
 * words may sit between the genitive and the noun. A Turkish compound without the genitive ("OpenAI şirket sayfası")
 * is deliberately not matched: it is how a page ABOUT the company is named, and flagging it would make the site's
 * own company page unlinkable.
 */
const WORD = "[\\p{L}\\p{N}.-]+";
const PAGE_AFTER_GENITIVE = {
  en: new RegExp(`^['’]s?\\s+(?:${WORD}\\s+){0,3}?(?:pages?|sites?|websites?|docs|documentation|blog|changelog|announcements?|release notes)(?![\\p{L}\\p{N}])`, "iu"),
  tr: new RegExp(`^['’](?:n?[ıiuü]n)\\s+(?:${WORD}\\s+){0,3}?(?:sayfa|site|belge|doküman|blog|duyuru|değişiklik günlüğ)\\p{L}*`, "iu"),
} as const;
/** Link text that says it is this site's page: "our pricing table", "bu sitedeki fiyat tablosu", "Model Ledger's ...". */
const SITE_OWNED = /(?<![\p{L}\p{N}])(?:our|this site|model ledger|openai\.com\.tr|bu site\p{L}*|sitemiz\p{L}*|bizim|tablomuz|rehberimiz\p{L}*)(?![\p{L}\p{N}])/iu;

/** Hosts that belong to a company in the entity data: its official domains and the hosts of its models' pricing sources. */
function listedHosts(world: World, company: Company): string[] {
  const hosts = new Set<string>(officialDomainsOf(company));
  for (const m of world.models) {
    if (m.companyId !== company.id) continue;
    for (const url of [m.pricing?.sourceUrl, ...(m.priceHistory ?? []).map((h) => h.sourceUrl)]) {
      const h = url ? hostOf(url) : null;
      if (h) hosts.add(h.replace(/^www\./, ""));
    }
  }
  return [...hosts];
}

const isAbsolute = (href: string) => /^(?:https?:)?\/\//i.test(href);
const hrefHost = (href: string) => hostOf(href.startsWith("//") ? `https:${href}` : href);

/** Whether a link target stays on this site (root-relative, or on the site's own host). */
export function isInternalHref(href: string): boolean {
  if (/^\/(?!\/)/.test(href)) return true;
  const h = isAbsolute(href) ? hrefHost(href) : null;
  return !!h && SITE_HOSTS.some((d) => hostMatches(h, d));
}

/** Rule family 9: internal links (resolved targets come from `world.resolveInternalLinks`). */
export function linkRules({ post, a, world, cfg, report }: PostCtx): void {
  misleadingAnchors({ post, a, world, report });
  const targets = new Set(world.resolveInternalLinks(post));
  if (targets.size < cfg.links.minInternal) {
    report({
      ruleId: "links/internal-min",
      severity: cfg.links.severity,
      field: "body",
      message: `post has ${targets.size} resolved internal link(s); at least ${cfg.links.minInternal} are expected`,
      hint:
        "Link to related pages on this site with root-relative Markdown links, e.g. [GPT-6 Luna](/models/gpt-6-luna/), " +
        "[OpenAI](/openai/), [API pricing](/topics/api-pricing/) or another post (/blog/slug/). Turkish posts use the /tr prefix.",
    });
  }
}

/**
 * links/misleading-anchor (error): link text that attributes the page to a covered company or product
 * ("[OpenAI's pricing page](/pricing/)", "[OpenAI'ın fiyat sayfasında](/tr/pricing/)") while the link goes to this
 * site. On a domain called openai.com.tr that passes our page off as the company's. The same text is fine when
 * the link goes to a page on one of the company's own hosts (its official domains or the hosts of its models'
 * pricing sources); a link to a third-party host is flagged too, since the text names the company's page.
 * Link text that says it is this site's page ("our pricing table") is not matched, nor is a plain company name.
 */
function misleadingAnchors({ post, a, world, report }: Pick<PostCtx, "post" | "a" | "world" | "report">): void {
  const after = PAGE_AFTER_GENITIVE[post.lang];
  for (const link of a.links) {
    const text = link.text.replace(/\s+/g, " ").trim();
    if (!text || SITE_OWNED.test(text)) continue;
    const internal = isInternalHref(link.url);
    if (!internal && !isAbsolute(link.url)) continue; // mailto:, #fragment
    for (const mention of findMentions(world, text, { context: post })) {
      if (!after.test(text.slice(mention.end))) continue;
      // A shared short form listed for several models names a company only when they all belong to it.
      const owners = new Set(mention.candidates.map((e) => (e.kind === "company" ? e.id : world.modelById.get(e.id)?.companyId)));
      const companyId = owners.size === 1 ? [...owners][0] : undefined;
      const company = companyId ? world.companyById.get(companyId) : undefined;
      if (!company) continue;
      const host = internal ? null : hrefHost(link.url);
      if (host && listedHosts(world, company).some((d) => hostMatches(host, d))) break;
      report({
        ruleId: "links/misleading-anchor",
        severity: "error",
        field: "body",
        line: link.line,
        message: internal
          ? `link text "${text.slice(0, 80)}" presents a page of this site (${link.url}) as ${company.name}'s own page`
          : `link text "${text.slice(0, 80)}" names ${company.name}'s own page but ${link.url} is not on a host listed for ${company.name}`,
        hint: internal
          ? post.lang === "en"
            ? `Model Ledger is independent of ${company.name}. Name the page as ours ("our pricing table", "the pricing table on this site") or use the page's own title; to point at ${company.name}'s page, link its official URL (one of the post's sources).`
            : `Model Ledger, ${company.name} ile bağlantılı değildir. Sayfayı bu sitenin sayfası olarak adlandırın ("bu sitedeki fiyat tablosu", "fiyat tablomuz") ya da sayfanın kendi başlığını kullanın; ${company.name} sayfasına işaret etmek için resmi adresine (yazının kaynaklarından biri) bağlantı verin.`
          : `Point the link at ${company.name}'s official page (a source of this post), or rewrite the text so it does not claim to be ${company.name}'s page.`,
      });
      break;
    }
  }
}

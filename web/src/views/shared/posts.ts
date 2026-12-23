import "server-only";
import type { Crumb } from "@/components/Breadcrumbs";
import type { PostCardProps } from "@/components/PostCard";
import { getCompanyById, type Post } from "@/lib/content";
import {
  formatDateMedium,
  formatDateShort,
  formatReadingTime,
  formatSourceCount,
  getDictionary,
  type Lang,
} from "@/lib/i18n";
import { companyUrl, homeUrl, postUrl } from "@/lib/routes";

/** First breadcrumb of every page. */
export function homeCrumb(lang: Lang): Crumb {
  return { label: getDictionary(lang).breadcrumb.home, href: homeUrl(lang) };
}

/** The post's primary company (first in frontmatter), resolved, or null. */
export function primaryCompany(post: Post) {
  const id = post.companies[0];
  return id ? getCompanyById(id) : null;
}

/**
 * Props for `<PostCard>` in any feed (home, company, topic, model pages).
 * `dateStyle: "short"` gives "Dec 22" as in the home mockup; "medium" adds the year.
 */
export function postCardProps(
  lang: Lang,
  post: Post,
  options: { dateStyle?: "short" | "medium"; headingLevel?: 2 | 3 | 4; listItem?: boolean } = {},
): PostCardProps {
  const t = getDictionary(lang);
  const company = primaryCompany(post);
  const formatDate = options.dateStyle === "medium" ? formatDateMedium : formatDateShort;
  return {
    href: postUrl(post),
    title: post.title,
    description: post.description,
    company: company ? { label: company.name, href: companyUrl(lang, company.slug) } : undefined,
    type: t.postType[post.type],
    dateISO: post.publishedAt,
    dateLabel: formatDate(lang, post.publishedAt),
    readingTime: formatReadingTime(lang, post.readingTimeMinutes),
    sources: formatSourceCount(lang, post.sources.length),
    headingLevel: options.headingLevel,
    listItem: options.listItem,
  };
}

/**
 * JSON-LD `ItemList` entries for a post list (PageShell `listItems`): exactly
 * the posts the page shows, in order. Views mark each rendered entry's title
 * link with `data-list-item` (PostCard `listItem`), and
 * scripts/check-structured-data.mjs checks the two agree.
 */
export function postListItems(posts: readonly Post[]) {
  return posts.map((p) => ({ name: p.title, href: postUrl(p) }));
}

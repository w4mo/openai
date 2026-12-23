/**
 * Ground truth for the browser suites: reads the same content tree the build
 * used (through the app's own validated reader) so tests derive expectations
 * from data instead of hard-coding slugs.
 */
import { getContentRoot } from "@/lib/content/config";
import { readContent, type Post } from "@/lib/content/repository";
import { FEATURED_COMPANY_ID } from "@/lib/content/company-order";
import type { Lang } from "@/lib/content/langs";

export { FEATURED_COMPANY_ID };

export function loadContent(root: string = getContentRoot()) {
  const snap = readContent({ root });
  const posts = snap.posts.filter((p) => !p.draft);
  const byNewest = (a: Post, b: Post) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.slug.localeCompare(b.slug);
  return {
    ...snap,
    drafts: snap.posts.filter((p) => p.draft),
    posts,
    postsIn: (lang: Lang) => posts.filter((p) => p.lang === lang).sort(byNewest),
    translationOf: (p: Post) => posts.find((q) => q.lang !== p.lang && q.translationKey === p.translationKey) ?? null,
    featured: snap.companies.find((c) => c.id === FEATURED_COMPANY_ID) ?? null,
  };
}

export type ContentTruth = ReturnType<typeof loadContent>;

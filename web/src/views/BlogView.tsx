import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, type Crumb } from "@/components/Breadcrumbs";
import { fitSentences } from "@/components/model-list";
import { TagChips } from "@/components/Sidebar";
import { getAllPosts, getTopics, type Post } from "@/lib/content";
import { formatDateShort, formatMonthYear, getDictionary, type Lang } from "@/lib/i18n";
import { ARCHIVE_PAGE_SIZE, pageCount, pageSlice } from "@/lib/pagination";
import { blogUrl, companyUrl, postUrl, topicUrl, type PageRef } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { continuationParams, listDescription, listHeading, ListPagination, resolvePageNumber } from "./shared/pagination";
import { PageShell } from "./shared/PageShell";
import { homeCrumb, postListItems, primaryCompany } from "./shared/posts";

/**
 * The article archive, `/blog/` (and `/blog/page/{n}/`): every post of the
 * language, newest first, as a compact list grouped by month. It is the
 * breadcrumb parent of every article and keeps old articles a few clicks from
 * the home page however many there are.
 */

export type BlogParams = { n?: string };

export function getBlogPageParams(lang: Lang) {
  return continuationParams([{ base: {}, total: getAllPosts(lang).length, size: ARCHIVE_PAGE_SIZE }], {});
}

function blogPage(lang: Lang, n: string | undefined) {
  const all = getAllPosts(lang);
  const pageNumber = resolvePageNumber(n, all.length, ARCHIVE_PAGE_SIZE);
  const ref: PageRef = pageNumber > 1 ? { type: "blog", pageNumber } : { type: "blog" };
  return { all, pageNumber, ref, pages: pageCount(all.length, ARCHIVE_PAGE_SIZE), posts: pageSlice(all, pageNumber, ARCHIVE_PAGE_SIZE) };
}

export function getBlogMetadata(lang: Lang, { n }: BlogParams = {}): Metadata {
  const t = getDictionary(lang);
  const { all, pageNumber, ref } = blogPage(lang, n);
  return pageMetadata(lang, {
    title: t.blog.title,
    description: listDescription(lang, pageNumber, () => fitSentences(t.blog.description(all.length)), {
      subject: null,
      total: all.length,
      size: ARCHIVE_PAGE_SIZE,
    }),
    page: ref,
  });
}

/** Posts grouped by publication month (`YYYY-MM`), in list order. */
function byMonth(posts: readonly Post[]) {
  const groups: { month: string; posts: Post[] }[] = [];
  for (const p of posts) {
    const month = p.publishedAt.slice(0, 7);
    const last = groups.at(-1);
    if (last?.month === month) last.posts.push(p);
    else groups.push({ month, posts: [p] });
  }
  return groups;
}

export function BlogView({ lang, n }: { lang: Lang } & BlogParams) {
  const t = getDictionary(lang);
  const { all, pageNumber, ref, pages, posts } = blogPage(lang, n);
  const topics = getTopics(lang).map((topic) => ({ label: topic.name, href: topicUrl(lang, topic.slug) }));
  const crumbs: Crumb[] =
    pageNumber === 1
      ? [homeCrumb(lang), { label: t.blog.crumb }]
      : [homeCrumb(lang), { label: t.blog.crumb, href: blogUrl(lang) }, { label: t.pagination.page(pageNumber) }];
  return (
    <PageShell lang={lang} page={ref} crumbs={crumbs} listItems={postListItems(posts)}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {listHeading(lang, ref)}
        </h1>
        {pageNumber === 1 && all.length > 0 ? <p className="mt-4 max-w-2xl text-xl leading-snug text-soft">{t.blog.intro(all.length)}</p> : null}
        {pageNumber === 1 && topics.length > 0 ? (
          // Every topic page, at every width: the archive is linked from every page's footer, so each
          // topic is two clicks from anywhere (the home sidebar that also lists them is hidden on phones).
          <nav aria-labelledby="blog-topics" className="mt-8">
            <h2 id="blog-topics" className="text-sm font-semibold">
              {t.sidebar.topics}
            </h2>
            <TagChips items={topics} />
          </nav>
        ) : null}
        {all.length === 0 ? <p className="mt-10 text-soft">{t.blog.empty}</p> : null}
        {byMonth(posts).map((g) => (
          <section key={g.month} aria-labelledby={`month-${g.month}`} className="mt-12">
            <h2 id={`month-${g.month}`} className="text-2xl font-bold leading-tight tracking-tight">
              {formatMonthYear(lang, `${g.month}-01`)}
            </h2>
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {g.posts.map((p) => {
                const company = primaryCompany(p);
                return (
                  <li key={p.slug} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
                    <time dateTime={p.publishedAt} className="w-20 shrink-0 text-sm tabular-nums text-soft">
                      {formatDateShort(lang, p.publishedAt)}
                    </time>
                    <Link prefetch={false} href={postUrl(p)} className="min-w-0 flex-1 font-semibold leading-snug hover:underline" data-list-item="">
                      {p.title}
                    </Link>
                    {company ? (
                      <Link prefetch={false} href={companyUrl(lang, company.slug)} className="text-sm text-soft hover:text-ink">
                        {company.name}
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <ListPagination lang={lang} list={{ type: "blog" }} current={pageNumber} total={pages} />
      </main>
    </PageShell>
  );
}

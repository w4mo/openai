import "server-only";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs, type Crumb } from "@/components/Breadcrumbs";
import { TagChips } from "@/components/Sidebar";
import { PostCard } from "@/components/PostCard";
import { LANGS, getPostsByTopic, getTopic, getTopics, type Topic } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { FEED_PAGE_SIZE, pageCount, pageSlice } from "@/lib/pagination";
import { topicUrl, type PageRef } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { continuationParams, listDescription, listHeading, ListPagination, resolvePageNumber } from "./shared/pagination";
import { PLACEHOLDER_PARAM, staticParams } from "./shared/params";
import { homeCrumb, postCardProps, postListItems } from "./shared/posts";

/** `n`: the `[n]` segment of `/topics/{slug}/page/[n]/`. */
export type TopicParams = { slug: string; n?: string };

/**
 * Topic pages exist per language only for topics with at least one post in
 * that language (no empty pages). Post topic chips only link to such topics.
 */
export function getTopicStaticParams(lang: Lang): { slug: string }[] {
  return staticParams("slug", getTopics(lang).map((t) => t.slug));
}

/** `generateStaticParams` of `/topics/{slug}/page/[n]/`: article pages 2..N of every topic in `lang`. */
export function getTopicPageParams(lang: Lang) {
  return continuationParams(
    getTopics(lang).map((t) => ({ base: { slug: t.slug }, total: t.count, size: FEED_PAGE_SIZE })),
    { slug: PLACEHOLDER_PARAM },
  );
}

function loadTopic(slug: string): Topic {
  const topic = getTopic(slug);
  if (!topic) notFound();
  return topic;
}

/** Page identity of a topic (shared with the sitemap and llms.txt via `listSitePages`). */
export function getTopicPageRef(slug: string, pageNumber = 1): PageRef {
  const langs = LANGS.filter((l) => getTopics(l).some((t) => t.slug === slug));
  return pageNumber > 1 ? { type: "topic", slug, langs, pageNumber } : { type: "topic", slug, langs };
}

function topicPage(lang: Lang, slug: string, n: string | undefined) {
  const topic = loadTopic(slug);
  const all = getPostsByTopic(lang, topic.slug);
  const pageNumber = resolvePageNumber(n, all.length, FEED_PAGE_SIZE);
  return {
    topic,
    all,
    pageNumber,
    ref: getTopicPageRef(topic.slug, pageNumber),
    pages: pageCount(all.length, FEED_PAGE_SIZE),
    posts: pageSlice(all, pageNumber, FEED_PAGE_SIZE),
  };
}

export function getTopicMetadata(lang: Lang, { slug, n }: TopicParams): Metadata {
  const t = getDictionary(lang);
  const { topic, all, pageNumber, ref } = topicPage(lang, slug, n);
  return pageMetadata(lang, {
    title: topic.name[lang],
    description: listDescription(lang, pageNumber, () => t.pages.topic.description(topic.name[lang], all.length), {
      subject: topic.name[lang],
      total: all.length,
      size: FEED_PAGE_SIZE,
    }),
    page: ref,
  });
}

export function TopicView({ lang, slug, n }: { lang: Lang } & TopicParams) {
  const t = getDictionary(lang);
  const { topic, pageNumber, ref, pages, posts } = topicPage(lang, slug, n);
  const others = getTopics(lang).filter((o) => o.slug !== topic.slug);
  const name = topic.name[lang];
  const crumbs: Crumb[] =
    pageNumber === 1
      ? [homeCrumb(lang), { label: name }]
      : [homeCrumb(lang), { label: name, href: topicUrl(lang, topic.slug) }, { label: t.pagination.page(pageNumber) }];
  return (
    <PageShell lang={lang} page={ref} crumbs={crumbs} listItems={postListItems(posts)}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">{listHeading(lang, ref)}</h1>
        {topic.description && pageNumber === 1 ? (
          <p className="mt-4 max-w-2xl text-xl leading-snug text-soft">{topic.description[lang]}</p>
        ) : null}
        <div className="mt-6">
          {posts.length === 0 ? <p className="py-8 text-soft">{t.pages.topic.empty}</p> : null}
          {posts.map((post) => (
            <PostCard key={post.slug} {...postCardProps(lang, post, { listItem: true })} />
          ))}
        </div>
        <ListPagination lang={lang} list={getTopicPageRef(topic.slug)} current={pageNumber} total={pages} />
        {others.length > 0 ? (
          <nav aria-labelledby="other-topics" className="mt-14">
            <h2 id="other-topics" className="text-2xl font-bold tracking-tight">
              {t.topic.otherTopics}
            </h2>
            <TagChips items={others.map((o) => ({ label: o.name, href: topicUrl(lang, o.slug) }))} />
          </nav>
        ) : null}
      </main>
    </PageShell>
  );
}

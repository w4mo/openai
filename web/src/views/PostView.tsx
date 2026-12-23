import "server-only";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticleHeader } from "@/components/ArticleHeader";
import { Breadcrumbs, type Crumb } from "@/components/Breadcrumbs";
import { KeyTakeaways } from "@/components/KeyTakeaways";
import { getMdxComponents } from "@/components/mdx-components";
import { Prose } from "@/components/Prose";
import { RelatedPosts } from "@/components/RelatedPosts";
import { TagChips } from "@/components/Sidebar";
import { SourcesList } from "@/components/SourcesList";
import Link from "next/link";
import {
  getAdjacentPosts,
  getAllPosts,
  getCompanyById,
  getEntityLinkOptions,
  getModelById,
  getPost,
  getRelatedPosts,
  getSiteIndex,
  getTopic,
  getTranslation,
  PostBody,
  type Post,
} from "@/lib/content";
import { formatDateMedium, formatReadingTime, formatSourceCount, getDictionary, type Lang } from "@/lib/i18n";
import { blogUrl, companyUrl, modelUrl, postUrl, topicUrl, type PageRef } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { staticParams } from "./shared/params";
import { homeCrumb, primaryCompany } from "./shared/posts";
import { emitDateTime } from "@/lib/site-dates";

export type PostParams = { slug: string };

export function getPostStaticParams(lang: Lang): PostParams[] {
  return staticParams("slug", getAllPosts(lang).map((p) => p.slug));
}

function loadPost(lang: Lang, slug: string): Post {
  const post = getPost(lang, slug);
  if (!post) notFound();
  return post;
}

/** Page identity of a post (shared with the sitemap, feeds and llms.txt via `listSitePages`). */
export function getPostPageRef(post: Post): PageRef {
  const translation = getTranslation(post);
  return {
    type: "post",
    post: { lang: post.lang, slug: post.slug },
    translation: translation ? { lang: translation.lang, slug: translation.slug } : null,
  };
}

export function getPostMetadata(lang: Lang, { slug }: PostParams): Metadata {
  const post = loadPost(lang, slug);
  const topics = post.topics.flatMap((s) => getTopic(s)?.name[lang] ?? []);
  return pageMetadata(lang, {
    title: post.title,
    seoTitle: post.seoTitle,
    description: post.description,
    page: getPostPageRef(post),
    article: {
      // Same instant as the JSON-LD and the sitemap: the start of the day in Europe/Istanbul (lib/site-dates.ts).
      publishedTime: emitDateTime(post.publishedAt),
      modifiedTime: emitDateTime(post.updatedAt),
      section: topics[0],
      tags: topics,
    },
  });
}

export async function PostView({ lang, slug }: { lang: Lang } & PostParams) {
  const post = loadPost(lang, slug);
  const t = getDictionary(lang);

  const company = primaryCompany(post);
  const topics = post.topics.flatMap((s) => {
    const topic = getTopic(s);
    return topic ? [{ label: topic.name[lang], href: topicUrl(lang, topic.slug) }] : [];
  });

  // Home › Articles › Company › first topic.
  const crumbs: Crumb[] = [homeCrumb(lang), { label: t.blog.crumb, href: blogUrl(lang) }];
  if (company) crumbs.push({ label: company.name, href: companyUrl(lang, company.slug) });
  if (topics[0]) crumbs.push(topics[0]);

  const related = getRelatedPosts(post, 3).map((p) => {
    const c = primaryCompany(p);
    return { href: postUrl(p), title: p.title, label: c?.name ?? t.postType[p.type] };
  });

  const covered = coveredEntities(lang, post);
  const { older, newer } = getAdjacentPosts(post);
  // Company hubs that must list this article (checked by check-html).
  const belongsTo = post.companies.flatMap((id) => {
    const c = getCompanyById(id);
    return c ? [companyUrl(lang, c.slug)] : [];
  });

  return (
    <PageShell lang={lang} page={getPostPageRef(post)} crumbs={crumbs}>
      <main id={MAIN_ID} data-belongs-to={belongsTo.join(" ")}>
        <article className="mx-auto max-w-[680px] px-6 pb-20 pt-12">
          <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
          <ArticleHeader
            title={post.title}
            subtitle={post.description}
            publishedISO={post.publishedAt}
            publishedLabel={formatDateMedium(lang, post.publishedAt)}
            readingTime={formatReadingTime(lang, post.readingTimeMinutes)}
            sourcesLabel={formatSourceCount(lang, post.sources.length)}
            updatedISO={post.updatedAt !== post.publishedAt ? post.updatedAt : undefined}
            updatedLabel={
              post.updatedAt !== post.publishedAt ? t.post.updated(formatDateMedium(lang, post.updatedAt)) : undefined
            }
          />
          <div className="mt-10">
            <KeyTakeaways title={t.post.shortVersion} items={post.summary} />
          </div>
          {/* `data-post-body`: check-html verifies that body links never point to noindex pages. */}
          <Prose className="mt-7" data-post-body="">
            <PostBody post={post} components={getMdxComponents(lang, { sources: post.sources })} entityLinks={getEntityLinkOptions(post)} />
          </Prose>
          <SourcesList
            title={t.post.sourcesHeading}
            items={post.sources.map((s) => ({
              title: s.title,
              href: s.url,
              note: [s.publisher, t.post.retrieved(formatDateMedium(lang, s.retrievedAt))].filter(Boolean).join(", "),
            }))}
          />
          {covered.length > 0 ? (
            <nav aria-labelledby="post-covered" className="mt-10">
              <h2 id="post-covered" className="text-sm font-semibold">
                {t.post.inThisArticle}
              </h2>
              <TagChips items={covered} />
            </nav>
          ) : null}
          {topics.length > 0 ? (
            <nav aria-label={t.post.topicsLabel} className="mt-8">
              <TagChips items={topics} />
            </nav>
          ) : null}
          {related.length > 0 ? <RelatedPosts title={t.post.keepReading} items={related} /> : null}
          {older || newer ? (
            <nav aria-label={t.post.adjacentLabel} className="mt-14 grid gap-6 border-t border-line pt-8 sm:grid-cols-2">
              {older ? (
                <div>
                  <p className="text-xs text-soft">
                    <span aria-hidden="true">← </span>
                    {t.post.olderArticle}
                  </p>
                  <Link prefetch={false} href={postUrl(older)} rel="prev" className="mt-1 inline-block font-bold leading-snug hover:underline">
                    {older.title}
                  </Link>
                </div>
              ) : null}
              {newer ? (
                <div className="sm:col-start-2 sm:text-right">
                  <p className="text-xs text-soft">
                    {t.post.newerArticle}
                    <span aria-hidden="true"> →</span>
                  </p>
                  <Link prefetch={false} href={postUrl(newer)} rel="next" className="mt-1 inline-block font-bold leading-snug hover:underline">
                    {newer.title}
                  </Link>
                </div>
              ) : null}
            </nav>
          ) : null}
        </article>
      </main>
    </PageShell>
  );
}

/**
 * Companies and models the post lists in its frontmatter, as links to their
 * pages in `lang`: companies first, then models, skipping noindex (thin) pages.
 * Anchor text is the entity's plain name.
 */
function coveredEntities(lang: Lang, post: Post) {
  const index = getSiteIndex();
  const items = [
    ...post.companies.flatMap((id) => {
      const c = getCompanyById(id);
      return c ? [{ label: c.name, href: companyUrl(lang, c.slug) }] : [];
    }),
    ...post.models.flatMap((id) => {
      const m = getModelById(id);
      return m ? [{ label: m.name, href: modelUrl(lang, m.slug) }] : [];
    }),
  ];
  return items.filter((i) => index.get(lang, i.href)?.indexable);
}

import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { PostCard } from "@/components/PostCard";
import { ChangeList, RankedPostList, SidebarSection, TagChips } from "@/components/Sidebar";
import { SiteFooter } from "@/components/SiteFooter";
import { TopicTabs } from "@/components/TopicTabs";
import { getAllPosts, getModels, getTopics } from "@/lib/content";
import { formatUsdPerMTok, getDictionary, type Lang } from "@/lib/i18n";
import { FEED_PAGE_SIZE, pageCount, pageSlice } from "@/lib/pagination";
import { FEATURED_COMPANY_ID } from "@/lib/content/company-order";
import { blogUrl, companyUrl, homeUrl, modelsUrl, modelUrl, postUrl, pricingUrl, topicUrl, type PageRef } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { getOrderedCompanies } from "./shared/companies";
import { MAIN_ID } from "./shared/layout";
import { continuationParams, listDescription, listHeading, ListPagination, resolvePageNumber } from "./shared/pagination";
import { footerLinks, PageShell } from "./shared/PageShell";
import { postCardProps, postListItems, primaryCompany } from "./shared/posts";

/** `generateStaticParams` of `/page/[n]/`: feed pages 2..N. */
export function getHomePageParams(lang: Lang) {
  return continuationParams([{ base: {}, total: getAllPosts(lang).length, size: FEED_PAGE_SIZE }], {});
}

/** `n`: the `[n]` segment of `/page/[n]/`; absent on the home page itself. */
export type HomeParams = { n?: string };

function homePage(lang: Lang, n: string | undefined) {
  const all = getAllPosts(lang);
  const pageNumber = resolvePageNumber(n, all.length, FEED_PAGE_SIZE);
  const ref: PageRef = pageNumber > 1 ? { type: "home", pageNumber } : { type: "home" };
  return { all, pageNumber, ref, pages: pageCount(all.length, FEED_PAGE_SIZE), posts: pageSlice(all, pageNumber, FEED_PAGE_SIZE) };
}

export function getHomeMetadata(lang: Lang, { n }: HomeParams = {}): Metadata {
  const t = getDictionary(lang);
  const { all, pageNumber, ref } = homePage(lang, n);
  if (pageNumber === 1) {
    return pageMetadata(lang, { title: t.pages.home.title, description: t.pages.home.description, page: ref, absoluteTitle: true });
  }
  return pageMetadata(lang, {
    title: t.home.pagedTitle,
    description: listDescription(lang, pageNumber, () => t.pages.home.description, { subject: null, total: all.length, size: FEED_PAGE_SIZE }),
    page: ref,
  });
}

export function HomeView({ lang, n }: { lang: Lang } & HomeParams) {
  const t = getDictionary(lang);
  const { pageNumber, ref, pages, posts } = homePage(lang, n);

  const companies = getOrderedCompanies();
  const tabs = [
    { label: t.tabs.latest, href: homeUrl(lang), active: pageNumber === 1 },
    ...companies.map((c) => ({ label: c.name, href: companyUrl(lang, c.slug) })),
  ];
  const featured = companies.find((c) => c.id === FEATURED_COMPANY_ID);
  const introLinks = [
    ...(featured ? [{ label: t.home.introLinks.hub(featured.name), href: companyUrl(lang, featured.slug) }] : []),
    { label: t.home.introLinks.pricing, href: pricingUrl(lang) },
    { label: t.home.introLinks.models, href: modelsUrl(lang) },
  ];

  const startHere = posts
    .filter((p) => p.type === "guide" || p.type === "explainer")
    .slice(0, 3)
    .map((p) => ({ href: postUrl(p), title: p.title, label: primaryCompany(p)?.name ?? t.postType[p.type] }));

  const topics = getTopics(lang).map((topic) => ({ label: topic.name, href: topicUrl(lang, topic.slug) }));

  const prices = getModels()
    .flatMap((m) => (m.pricing ? [{ model: m, pricing: m.pricing }] : []))
    .sort((a, b) => b.pricing.asOf.localeCompare(a.pricing.asOf) || a.model.name.localeCompare(b.model.name))
    .slice(0, 6)
    .map(({ model, pricing }) => ({
      label: model.name,
      href: modelUrl(lang, model.slug),
      value: formatUsdPerMTok(lang, pricing.inputPerMTok),
      numeric: true,
    }));

  const footer = {
    notice: t.footer.notice,
    disclaimer: t.footer.disclaimer,
    links: footerLinks(lang),
  };

  return (
    <PageShell lang={lang} page={ref} footer="none" listItems={postListItems(posts)}>
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-x-12 px-6 lg:grid-cols-12 lg:grid-rows-[auto_1fr]">
        <main id={MAIN_ID} className="min-w-0 pt-6 lg:col-span-8 lg:row-span-2">
          {pageNumber === 1 ? (
            // What the site is, in view: a quiet standfirst above the tabs. The header
            // wordmark stays the brand; this never reads as the lab's own page.
            <div className="max-w-[680px] pb-8 pt-6" data-home-intro="">
              <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight sm:text-[2.1rem]">{listHeading(lang, ref)}</h1>
              <p className="mt-3 font-serif text-[1.15rem] leading-[1.55] text-soft">{t.home.lead}</p>
              <nav aria-label={t.home.introLinksLabel} className="mt-4">
                <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                  {introLinks.map((l, i) => (
                    <li key={l.href}>
                      <Link
                        prefetch={false}
                        href={l.href}
                        className={`inline-flex min-h-11 items-center underline underline-offset-4 hover:text-soft ${i === 0 ? "font-semibold" : ""}`}
                      >
                        {l.label}
                        {i === 0 ? <span aria-hidden="true">&nbsp;→</span> : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>
          ) : (
            <h1 className="sr-only">{listHeading(lang, ref)}</h1>
          )}
          <TopicTabs ariaLabel={t.tabs.label} items={tabs} />
          {posts.length === 0 ? <p className="py-8 text-soft">{t.pages.home.empty}</p> : null}
          {posts.map((post) => (
            <PostCard key={post.slug} {...postCardProps(lang, post, { listItem: true })} />
          ))}
          <ListPagination lang={lang} list={{ type: "home" }} current={pageNumber} total={pages} />
          {posts.length > 0 ? (
            <p className="mt-8 pb-10 text-sm">
              <Link prefetch={false} href={blogUrl(lang)} className="underline underline-offset-4 hover:text-soft">
                {t.home.archiveLink}
              </Link>
            </p>
          ) : null}
        </main>

        <aside
          aria-label={t.sidebar.label}
          className="hidden min-w-0 border-l border-line pl-10 pt-10 lg:col-span-4 lg:col-start-9 lg:row-start-1 lg:block"
        >
          {startHere.length > 0 ? (
            <SidebarSection title={t.home.startHere}>
              <RankedPostList items={startHere} />
            </SidebarSection>
          ) : null}
          {topics.length > 0 ? (
            <SidebarSection title={t.sidebar.topics} className="mt-10">
              <TagChips items={topics} />
            </SidebarSection>
          ) : null}
          {prices.length > 0 ? (
            <SidebarSection title={t.home.latestPrices} className="mt-10">
              <p className="mt-1 text-xs text-soft">{t.home.perMTok}</p>
              <ChangeList items={prices} />
              <p className="mt-4 text-sm">
                <Link prefetch={false} href={pricingUrl(lang)} className="underline underline-offset-4 hover:text-soft">
                  {t.home.allPricing}
                </Link>
              </p>
            </SidebarSection>
          ) : null}
        </aside>

        {/* Quiet sidebar footer from lg up, below the sidebar column; it is the page's footer landmark there. */}
        <SiteFooter
          {...footer}
          variant="sidebar"
          className="hidden min-w-0 border-l border-line pb-10 pl-10 pt-10 lg:col-span-4 lg:col-start-9 lg:row-start-2 lg:block"
        />
      </div>

      {/* The sidebar is hidden below lg; use the regular page footer there. */}
      <SiteFooter {...footer} navLabel={t.footer.navLabel} className="lg:hidden" />
    </PageShell>
  );
}

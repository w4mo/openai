import "server-only";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { DataTable } from "@/components/DataTable";
import { companyFigures } from "@/components/charts/page-figures";
import { FactList, type Fact } from "@/components/FactList";
import { KeyTakeaways } from "@/components/KeyTakeaways";
import { getMdxComponents } from "@/components/mdx-components";
import { Prose } from "@/components/Prose";
import { SourcesList } from "@/components/SourcesList";
import { inputPriceRange, fitSentences, pickTitle, priceChanges, releaseTimeline, sortModels } from "@/components/model-list";
import { PostCard } from "@/components/PostCard";
import {
  getCompanies,
  getComparisons,
  getCompany,
  getHub,
  getHubEntityLinkOptions,
  getModelById,
  getModelsByCompany,
  getPostsByCompany,
  PostBody,
  type Company,
  type Hub,
  type Model,
} from "@/lib/content";
import { formatDateMedium, formatNumber, formatUsdPerMTok, getDictionary, type Lang } from "@/lib/i18n";
import { FEED_PAGE_SIZE, pageCount, pageSlice } from "@/lib/pagination";
import { companyUrl, modelsUrl, modelUrl, pricingUrl, type PageRef } from "@/lib/routes";
import { resolveComparison } from "./shared/comparisons";
import { pageMetadata } from "./shared/page-metadata";
import { getOrderedCompanies } from "./shared/companies";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { continuationParams, listDescription, listHeading, ListPagination, resolvePageNumber } from "./shared/pagination";
import { ModelGroups } from "./shared/ModelGroups";
import { PageShell } from "./shared/PageShell";
import { PLACEHOLDER_PARAM, staticParams } from "./shared/params";
import { homeCrumb, postCardProps, postListItems } from "./shared/posts";

/** `n`: the `[n]` segment of `/{company}/page/[n]/` (the hub's continued article list). */
export type CompanyParams = { company: string; n?: string };

export function getCompanyStaticParams(): { company: string }[] {
  return staticParams("company", getCompanies().map((c) => c.slug));
}

/** `generateStaticParams` of `/{company}/page/[n]/`: article pages 2..N of every company. */
export function getCompanyPageParams(lang: Lang) {
  return continuationParams(
    getCompanies().map((c) => ({ base: { company: c.slug }, total: getPostsByCompany(lang, c.id).length, size: FEED_PAGE_SIZE })),
    { company: PLACEHOLDER_PARAM },
  );
}

/** The company, its articles in `lang` and the requested page of them (404 when out of range). */
function companyPage(lang: Lang, slug: string, n: string | undefined) {
  const company = loadCompany(slug);
  const all = getPostsByCompany(lang, company.id);
  const pageNumber = resolvePageNumber(n, all.length, FEED_PAGE_SIZE);
  const ref: PageRef = pageNumber > 1 ? { type: "company", slug: company.slug, pageNumber } : { type: "company", slug: company.slug };
  return { company, all, pageNumber, ref, pages: pageCount(all.length, FEED_PAGE_SIZE), posts: pageSlice(all, pageNumber, FEED_PAGE_SIZE) };
}

function loadCompany(slug: string): Company {
  const company = getCompany(slug);
  if (!company) notFound();
  return company;
}

/** Comparisons involving the company directly, or one of its models. */
function companyComparisons(company: Company) {
  return getComparisons().filter((c) =>
    c.kind === "companies"
      ? c.items.includes(company.id)
      : c.items.some((id) => getModelById(id)?.companyId === company.id),
  );
}

/** The company's input price range, formatted, or null when no model is priced. */
function formattedPriceRange(lang: Lang, companyId: string) {
  const range = inputPriceRange(getModelsByCompany(companyId));
  return range ? { min: formatUsdPerMTok(lang, range.min), max: formatUsdPerMTok(lang, range.max) } : null;
}

export function getCompanyMetadata(lang: Lang, { company: slug, n }: CompanyParams): Metadata {
  const t = getDictionary(lang);
  const { company, all, pageNumber, ref } = companyPage(lang, slug, n);
  const models = getModelsByCompany(company.id);
  const range = formattedPriceRange(lang, company.id);
  const hub = getHub(lang, company.id);
  return pageMetadata(lang, {
    title: pageNumber === 1 ? pickTitle(t.company.metaTitle(company.name)) : t.company.pagedTitle(company.name),
    description: listDescription(
      lang,
      pageNumber,
      // With an overview, page 1 is described by it (written and gated for 110-160 characters).
      () =>
        hub?.description ??
        fitSentences(
          t.company.metaDescription({
            name: company.name,
            models: models.length,
            priced: range !== null,
            priceRange: range ? t.company.priceRange(range.min, range.max) : null,
            articles: all.length,
          }),
        ),
      { subject: company.name, total: all.length, size: FEED_PAGE_SIZE },
    ),
    page: ref,
  });
}

const H2 = "text-2xl font-bold leading-tight tracking-tight";
const SECTION = "mt-14 border-t border-line pt-8";

const LINK = "underline underline-offset-4 hover:text-soft";

/**
 * Company hub. Page 1 holds everything (models table, latest articles,
 * comparisons, sibling companies); pages 2+ (`/{company}/page/{n}/`) only
 * continue the article list, with a link back to the hub, so every article
 * stays reachable from the hub however many there are.
 */
export function CompanyView({ lang, company: slug, n }: { lang: Lang } & CompanyParams) {
  const { company, pageNumber, pages, posts, ref } = companyPage(lang, slug, n);
  // `data-hub` / `data-belongs-to` (model and post pages) let check-html verify
  // that each hub sequence links every model and article of its company.
  const hub = companyUrl(lang, company.slug);
  const pagination = <ListPagination lang={lang} list={{ type: "company", slug: company.slug }} current={pageNumber} total={pages} />;
  if (pageNumber > 1) {
    return <CompanyArticlesPage lang={lang} company={company} pageNumber={pageNumber} posts={posts} pageRef={ref} hub={hub} pagination={pagination} />;
  }
  const t = getDictionary(lang);
  const models = sortModels(getModelsByCompany(company.id));
  const siblings = getOrderedCompanies().filter((c) => c.id !== company.id);
  const comparisons = companyComparisons(company).map((c) => resolveComparison(lang, c));
  const range = formattedPriceRange(lang, company.id);
  const overview = getHub(lang, company.id);
  const figures = companyFigures(lang, company);

  const facts: Fact[] = [];
  if (company.foundedYear) facts.push({ label: t.company.founded, value: String(company.foundedYear) });
  if (company.headquarters) facts.push({ label: t.company.headquarters, value: company.headquarters });
  facts.push({
    label: t.company.website,
    value: (
      <a href={company.website} rel="noopener" className="underline underline-offset-4 hover:text-soft">
        {new URL(company.website).hostname.replace(/^www\./, "")}
      </a>
    ),
  });
  facts.push({ label: t.company.modelsTracked, value: formatNumber(lang, models.length) });

  const crumbs = [homeCrumb(lang), { label: company.name }];
  return (
    <PageShell lang={lang} page={ref} crumbs={crumbs} listItems={postListItems(posts)}>
      <main id={MAIN_ID} className={DATA_MAIN} data-hub={hub}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />

        <header className="max-w-[680px]">
          <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">{company.name}</h1>
          <p className="mt-4 text-xl leading-snug text-soft">{company.tagline[lang]}</p>
        </header>
        <p className="mt-8 max-w-[680px] font-serif text-[1.2rem] leading-[1.6]">{company.description[lang]}</p>
        <FactList items={facts} className="mt-8" />

        {overview ? <HubOverview lang={lang} company={company} hub={overview} models={models} /> : null}

        <section aria-labelledby="models" className={SECTION}>
          <h2 id="models" className={H2}>
            {t.company.modelsHeading(company.name)}
          </h2>
          {models.length === 0 ? (
            <p className="mt-4 text-soft">{t.company.noModels}</p>
          ) : (
            <>
              <p className="mt-3 max-w-[680px] text-soft">
                {t.company.modelsIntro(company.name, models.length)}
                {range ? ` ${t.company.priceIntro(range.min, range.max)}` : null}
              </p>
              {figures ? (
                <div className="max-w-3xl" data-company-figures="">
                  {figures}
                </div>
              ) : null}
              <ModelGroups lang={lang} company={company} models={models} idPrefix="models" />
            </>
          )}
        </section>

        <section aria-labelledby="analysis" className={SECTION}>
          <h2 id="analysis" className={H2}>
            {t.company.analysisHeading}
          </h2>
          {posts.length === 0 ? <p className="mt-4 text-soft">{t.company.noAnalysis}</p> : null}
          <div>
            {posts.map((post) => (
              <PostCard key={post.slug} {...postCardProps(lang, post, { headingLevel: 3, dateStyle: "medium", listItem: true })} />
            ))}
          </div>
          {pagination}
        </section>

        {comparisons.length > 0 ? (
          <section aria-labelledby="compare" className={SECTION}>
            <h2 id="compare" className={H2}>
              {t.company.compareHeading(company.name)}
            </h2>
            <ul className="mt-5 space-y-4">
              {comparisons.map((c) => (
                <li key={c.comparison.id}>
                  <Link prefetch={false} href={c.href} className="text-lg font-bold leading-snug hover:underline">
                    {c.title}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <nav aria-labelledby="see-also" className={SECTION}>
          <h2 id="see-also" className="font-semibold">
            {t.company.seeAlso}
          </h2>
          <ul className="mt-4 space-y-2">
            <li>
              <Link prefetch={false} href={modelsUrl(lang)} className="underline underline-offset-4 hover:text-soft">
                {t.company.allModels}
              </Link>
            </li>
            <li>
              <Link prefetch={false} href={pricingUrl(lang)} className="underline underline-offset-4 hover:text-soft">
                {t.company.allPrices}
              </Link>
            </li>
          </ul>
          {siblings.length > 0 ? (
            <>
              <h3 className="mt-8 font-semibold">{t.company.otherCompanies}</h3>
              <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
                {siblings.map((c) => (
                  <li key={c.id}>
                    <Link prefetch={false} href={companyUrl(lang, c.slug)} className={LINK}>
                      {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </nav>
      </main>
    </PageShell>
  );
}

const OVERVIEW_H2 = "scroll-mt-6";

/**
 * The company's long-form overview (content/hubs/{lang}/{company}.mdx), in the
 * article reading column: short version, table of contents (4+ sections), the
 * MDX body with automatic entity links, data sections generated from entity
 * data (release timeline, price changes; nothing when there is no data), then
 * the "Last updated" date and the overview's sources.
 */
function HubOverview({ lang, company, hub, models }: { lang: Lang; company: Company; hub: Hub; models: readonly Model[] }) {
  const t = getDictionary(lang);
  const timeline = releaseTimeline(models);
  const changes = priceChanges(models);
  const toc = [
    ...hub.sections,
    ...(timeline.length > 0 ? [{ id: "release-timeline", text: t.company.timelineHeading(company.name) }] : []),
    ...(changes.length > 0 ? [{ id: "price-history", text: t.company.priceHistoryHeading }] : []),
    { id: "sources", text: t.company.overviewSources },
  ];
  return (
    <section id="overview" aria-label={t.company.overviewLabel(company.name)} className="mt-12 max-w-[680px]">
      <KeyTakeaways title={t.post.shortVersion} items={hub.summary} />
      {toc.length >= 4 ? (
        <nav aria-labelledby="on-this-page" className="mt-8 font-sans">
          <h2 id="on-this-page" className="text-sm font-semibold">
            {t.company.onThisPage}
          </h2>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[0.95rem] text-soft marker:text-soft">
            {toc.map((s) => (
              <li key={s.id} className="pl-1">
                <a href={`#${s.id}`} className="underline-offset-4 hover:text-ink hover:underline">
                  {s.text}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      {/* `data-post-body`: check-html verifies that body links never point to noindex pages. */}
      <Prose className="mt-8 [&_h2]:scroll-mt-6" data-post-body="" data-hub-overview={company.id}>
        <PostBody post={hub} components={getMdxComponents(lang, { sources: hub.sources })} entityLinks={getHubEntityLinkOptions(hub)} />
      </Prose>
      {timeline.length > 0 ? (
        <Prose className="mt-8">
          <h2 id="release-timeline" className={OVERVIEW_H2}>
            {t.company.timelineHeading(company.name)}
          </h2>
          <p>{t.company.timelineIntro(company.name)}</p>
          <ol className="not-prose mt-5 ml-1 list-none border-l border-neutral-300 pl-5 font-sans" data-hub-timeline="">
            {timeline.map((m) => (
              <li key={m.id} className="relative py-2.5 before:absolute before:-left-[calc(1.25rem+4px)] before:top-[1.1rem] before:size-[7px] before:rounded-full before:bg-ink">
                <time dateTime={m.releaseDate} className="block text-sm text-soft tabular-nums">
                  {formatDateMedium(lang, m.releaseDate!)}
                </time>
                <Link prefetch={false} href={modelUrl(lang, m.slug)} className="font-semibold underline-offset-4 hover:underline">
                  {m.name}
                </Link>
                {m.status !== "current" ? <span className="text-soft"> · {t.modelStatus[m.status]}</span> : null}
              </li>
            ))}
          </ol>
        </Prose>
      ) : null}
      {changes.length > 0 ? (
        <Prose className="mt-8">
          <h2 id="price-history" className={OVERVIEW_H2}>
            {t.company.priceHistoryHeading}
          </h2>
          <div className="mt-5" data-hub-price-history="">
            <DataTable
              caption={t.company.priceHistoryCaption(company.name)}
              columns={[
                { key: "date", label: t.model.historyDate },
                { key: "model", label: t.company.priceHistoryModel },
                { key: "input", label: t.pricingTable.input, numeric: true },
                { key: "output", label: t.pricingTable.output, numeric: true },
                { key: "source", label: t.model.source },
              ]}
              rows={changes.map((h) => ({
                date: <time dateTime={h.date}>{formatDateMedium(lang, h.date)}</time>,
                model: (
                  <Link prefetch={false} href={modelUrl(lang, h.model.slug)} className={LINK}>
                    {h.model.name}
                  </Link>
                ),
                input: formatUsdPerMTok(lang, h.inputPerMTok),
                output: formatUsdPerMTok(lang, h.outputPerMTok),
                source: (
                  <a href={h.sourceUrl} rel="noopener" className={LINK}>
                    {new URL(h.sourceUrl).hostname.replace(/^www\./, "")}
                  </a>
                ),
              }))}
            />
          </div>
        </Prose>
      ) : null}
      <p className="mt-10 font-sans text-sm text-soft" data-hub-updated={hub.updatedAt}>
        <time dateTime={hub.updatedAt} className="font-semibold text-ink">
          {t.company.lastUpdated(formatDateMedium(lang, hub.updatedAt))}
        </time>
        . {t.company.lastUpdatedNote}
      </p>
      <SourcesList
        title={t.company.overviewSources}
        items={hub.sources.map((s) => ({
          title: s.title,
          href: s.url,
          note: [s.publisher, t.post.retrieved(formatDateMedium(lang, s.retrievedAt))].filter(Boolean).join(", "),
        }))}
      />
    </section>
  );
}

/** Pages 2+ of a company hub: the continued article list only. */
function CompanyArticlesPage({
  lang,
  company,
  pageNumber,
  posts,
  pageRef,
  hub,
  pagination,
}: {
  lang: Lang;
  company: Company;
  pageNumber: number;
  posts: ReturnType<typeof getPostsByCompany>;
  pageRef: PageRef;
  hub: string;
  pagination: ReactNode;
}) {
  const t = getDictionary(lang);
  const crumbs = [homeCrumb(lang), { label: company.name, href: hub }, { label: t.pagination.page(pageNumber) }];
  return (
    <PageShell lang={lang} page={pageRef} crumbs={crumbs} listItems={postListItems(posts)}>
      <main id={MAIN_ID} className={DATA_MAIN} data-hub={hub}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {listHeading(lang, { type: "company", slug: company.slug, pageNumber })}
        </h1>
        <p className="mt-4">
          <Link prefetch={false} href={hub} className={LINK}>
            <span aria-hidden="true">← </span>
            {t.company.backToHub(company.name)}
          </Link>
        </p>
        <div className="mt-6">
          {posts.map((post) => (
            <PostCard key={post.slug} {...postCardProps(lang, post, { dateStyle: "medium", listItem: true })} />
          ))}
        </div>
        {pagination}
      </main>
    </PageShell>
  );
}

import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { DataTable } from "@/components/DataTable";
import { pricingFigure } from "@/components/charts/page-figures";
import { isEarlierModel, lastRecordedPrice, STATUS_RANK } from "@/components/model-list";
import { statusLabel } from "@/components/model-table-data";
import { getAllPosts, getCompanyById, getModels } from "@/lib/content";
import {
  formatDateMedium,
  formatNumber,
  formatUsdPerMTok,
  getDictionary,
  type Lang,
} from "@/lib/i18n";
import { companyUrl, modelUrl, postUrl } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { getOrderedCompanies } from "./shared/companies";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { homeCrumb } from "./shared/posts";

export function getPricingMetadata(lang: Lang): Metadata {
  const t = getDictionary(lang);
  const priced = getModels().filter((m) => m.pricing);
  return pageMetadata(lang, {
    title: t.pages.pricing.title,
    description: t.pages.pricing.description({
      models: priced.length,
      companies: new Set(priced.map((m) => m.companyId)).size,
    }),
    page: { type: "pricing" },
  });
}

export function PricingView({ lang }: { lang: Lang }) {
  const t = getDictionary(lang);
  const dash = t.compare.missing;
  const companyOf = (id: string) => getCompanyById(id);

  const all = getModels();
  // Company order is the site-wide one (featured company first), not alphabetical.
  const companyRank = new Map(getOrderedCompanies().map((c, i) => [c.id, i]));
  const rank = (id: string) => companyRank.get(id) ?? Number.MAX_SAFE_INTEGER;
  const byCompanyThenPrice = (a: (typeof all)[number], b: (typeof all)[number]) =>
    rank(a.companyId) - rank(b.companyId) ||
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    (a.pricing?.inputPerMTok ?? 0) - (b.pricing?.inputPerMTok ?? 0) ||
    a.name.localeCompare(b.name, lang);
  const byCompanyThenNewest = (a: (typeof all)[number], b: (typeof all)[number]) =>
    rank(a.companyId) - rank(b.companyId) ||
    (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") ||
    a.name.localeCompare(b.name, lang);

  // Models with a current price, then retired/deprecated ones known only by their
  // recorded price history, then current models whose price is not verified yet.
  const priced = all.filter((m) => m.pricing).sort(byCompanyThenPrice);
  const historical = all.filter((m) => !m.pricing && m.priceHistory.length > 0).sort(byCompanyThenNewest);
  const unpriced = all.filter((m) => !m.pricing && m.priceHistory.length === 0 && !isEarlierModel(m)).sort(byCompanyThenPrice);
  const latestAsOf = priced.map((m) => m.pricing!.asOf).sort().at(-1);

  const companyCell = (companyId: string) => {
    const company = companyOf(companyId);
    return company ? (
      <Link prefetch={false} href={companyUrl(lang, company.slug)} className="underline underline-offset-4">
        {company.name}
      </Link>
    ) : (
      companyId
    );
  };
  const modelCell = (m: (typeof all)[number]) => (
    <Link prefetch={false} href={modelUrl(lang, m.slug)} className="font-medium underline underline-offset-4">
      {m.name}
    </Link>
  );

  const guide = getAllPosts(lang).find((p) => p.type === "guide" && p.topics.includes("api-pricing"));

  const crumbs = [homeCrumb(lang), { label: t.nav.pricing }];
  return (
    <PageShell lang={lang} page={{ type: "pricing" }} crumbs={crumbs} listItems={priced.map((m) => ({ name: m.name, href: modelUrl(lang, m.slug) }))}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {t.pages.pricing.title}
        </h1>
        <p className="mt-4 max-w-2xl text-xl leading-snug text-soft">{t.pricing.intro}</p>

        {pricingFigure(lang, getOrderedCompanies(), "#current-prices")}

        <div className="mt-10 scroll-mt-6" id="current-prices">
          <DataTable
            caption={t.pricing.tableCaptionCurrent}
            columns={[
              { key: "model", label: t.pricingTable.model },
              { key: "company", label: t.pricingTable.company },
              { key: "status", label: t.pricingTable.status },
              { key: "input", label: t.pricingTable.input, numeric: true },
              { key: "output", label: t.pricingTable.output, numeric: true },
              { key: "context", label: t.pricingTable.contextWindow, numeric: true },
              { key: "asOf", label: t.pricingTable.asOf, numeric: true },
            ]}
            rows={priced.map((m) => ({
              model: modelCell(m),
              company: companyCell(m.companyId),
              status: t.modelStatus[m.status],
              input: formatUsdPerMTok(lang, m.pricing!.inputPerMTok),
              output: formatUsdPerMTok(lang, m.pricing!.outputPerMTok),
              context: m.contextWindowTokens ? formatNumber(lang, m.contextWindowTokens) : dash,
              asOf: (
                <time dateTime={m.pricing!.asOf} className="whitespace-nowrap">
                  {formatDateMedium(lang, m.pricing!.asOf)}
                </time>
              ),
            }))}
          />
        </div>

        {latestAsOf ? <p className="mt-6 max-w-2xl text-sm text-soft">{t.pricing.asOfNote(formatDateMedium(lang, latestAsOf))}</p> : null}
        {historical.length > 0 ? (
          <p className="mt-3 text-sm">
            <a href="#price-history" className="underline underline-offset-4 hover:text-soft">
              {t.pricing.historyJump}
            </a>
          </p>
        ) : null}

        {guide ? (
          <p className="mt-4 max-w-2xl">
            {t.pricing.guideLead}{" "}
            <Link prefetch={false} href={postUrl(guide)} className="font-medium underline underline-offset-4">
              {guide.title}
            </Link>
          </p>
        ) : null}

        {historical.length > 0 ? (
          <section className="mt-14" aria-labelledby="price-history">
            <h2 id="price-history" className="text-2xl font-bold tracking-tight">
              {t.pricing.historyHeading}
            </h2>
            <p className="mt-2 max-w-2xl text-soft">{t.pricing.historyIntro(historical.length)}</p>
            <div className="mt-6">
              <DataTable
                caption={t.pricing.historyCaption}
                columns={[
                  { key: "model", label: t.pricingTable.model },
                  { key: "company", label: t.pricingTable.company },
                  { key: "status", label: t.pricingTable.status },
                  { key: "input", label: t.pricingTable.input, numeric: true },
                  { key: "output", label: t.pricingTable.output, numeric: true },
                  { key: "asOf", label: t.pricing.historyDate, numeric: true },
                ]}
                rows={historical.map((m) => {
                  const last = lastRecordedPrice(m)!;
                  return {
                    model: modelCell(m),
                    company: companyCell(m.companyId),
                    status: statusLabel(lang, m),
                    input: formatUsdPerMTok(lang, last.inputPerMTok),
                    output: formatUsdPerMTok(lang, last.outputPerMTok),
                    asOf: (
                      <time dateTime={last.date} className="whitespace-nowrap">
                        {formatDateMedium(lang, last.date)}
                      </time>
                    ),
                  };
                })}
              />
            </div>
          </section>
        ) : null}

        <section className="mt-14" aria-labelledby="by-company">
          <h2 id="by-company" className="text-2xl font-bold tracking-tight">
            {t.pricing.companiesHeading}
          </h2>
          <p className="mt-2 text-soft">{t.pricing.companiesIntro}</p>
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {getOrderedCompanies().map((c) => (
              <li key={c.id}>
                <Link prefetch={false} href={companyUrl(lang, c.slug)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>

        {unpriced.length > 0 ? (
          <section className="mt-14" aria-labelledby="unverified">
            <h2 id="unverified" className="text-2xl font-bold tracking-tight">
              {t.pricing.unverifiedHeading}
            </h2>
            <p className="mt-2 text-soft">{t.pricing.unverifiedIntro}</p>
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {unpriced.map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-x-6 py-3">
                  <span>
                    <Link prefetch={false} href={modelUrl(lang, m.slug)} className="font-medium underline underline-offset-4">
                      {m.name}
                    </Link>
                    <span className="text-soft"> · {companyOf(m.companyId)?.name ?? m.companyId}</span>
                  </span>
                  <span className="text-sm text-soft">{t.pricing.unverifiedLabel}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </PageShell>
  );
}

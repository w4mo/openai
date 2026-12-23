import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { getComparisons } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { pageMetadata } from "./shared/page-metadata";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { resolveComparison } from "./shared/comparisons";
import { homeCrumb } from "./shared/posts";

export function getCompareIndexMetadata(lang: Lang): Metadata {
  const t = getDictionary(lang);
  const comparisons = getComparisons();
  return pageMetadata(lang, {
    title: t.pages.compareIndex.title,
    description: t.pages.compareIndex.description({
      companies: comparisons.filter((c) => c.kind === "companies").length,
      models: comparisons.filter((c) => c.kind === "models").length,
    }),
    page: { type: "compareIndex" },
  });
}

export function CompareIndexView({ lang }: { lang: Lang }) {
  const t = getDictionary(lang);
  const comparisons = getComparisons().map((c) => resolveComparison(lang, c));
  const crumbs = [homeCrumb(lang), { label: t.nav.compare }];
  return (
    <PageShell lang={lang} page={{ type: "compareIndex" }} crumbs={crumbs} listItems={comparisons.map((c) => ({ name: c.title, href: c.href }))}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {t.pages.compareIndex.title}
        </h1>
        <p className="mt-4 max-w-2xl text-xl leading-snug text-soft">{t.compare.indexIntro}</p>
        {comparisons.length === 0 ? (
          <p className="mt-10 text-soft">{t.pages.compareIndex.empty}</p>
        ) : (
          <ul className="mt-6">
            {comparisons.map((c) => (
              <li key={c.comparison.id} className="border-b border-line py-8">
                <p className="text-sm text-soft">
                  {c.comparison.kind === "companies" ? t.compare.companiesBadge : t.compare.modelsBadge}
                </p>
                <h2 className="mt-2 text-2xl font-bold leading-tight tracking-tight">
                  <Link prefetch={false} href={c.href} className="hover:underline">
                    {c.title}
                  </Link>
                </h2>
                <p className="mt-2 leading-snug text-soft">{c.intro}</p>
              </li>
            ))}
          </ul>
        )}
      </main>
    </PageShell>
  );
}

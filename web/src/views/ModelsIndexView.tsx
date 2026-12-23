import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { fitSentences, pickTitle, sortModels, splitModels } from "@/components/model-list";
import { getModelsByCompany } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { companyUrl, modelUrl, pricingUrl } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { getOrderedCompanies } from "./shared/companies";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { ModelGroups } from "./shared/ModelGroups";
import { PageShell } from "./shared/PageShell";
import { homeCrumb } from "./shared/posts";

/** Companies that have at least one model, each with its models in display order. */
function groups() {
  return getOrderedCompanies()
    .map((company) => ({ company, models: sortModels(getModelsByCompany(company.id)) }))
    .filter((g) => g.models.length > 0);
}

export function getModelsIndexMetadata(lang: Lang): Metadata {
  const t = getDictionary(lang);
  const all = groups();
  const models = all.reduce((n, g) => n + g.models.length, 0);
  return pageMetadata(lang, {
    title: pickTitle([t.modelsIndex.metaTitle, t.modelsIndex.title]),
    description:
      models > 0
        ? fitSentences(t.modelsIndex.metaDescription({ models, companies: all.length }))
        : t.pages.models.description,
    page: { type: "models" },
  });
}

export function ModelsIndexView({ lang }: { lang: Lang }) {
  const t = getDictionary(lang);
  const all = groups();
  const total = all.reduce((n, g) => n + g.models.length, 0);
  const crumbs = [homeCrumb(lang), { label: t.nav.models }];
  return (
    <PageShell lang={lang} page={{ type: "models" }} crumbs={crumbs} listItems={all.flatMap((g) => g.models.map((m) => ({ name: m.name, href: modelUrl(lang, m.slug) })))}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {t.modelsIndex.title}
        </h1>
        {total === 0 ? (
          <p className="mt-8 text-soft">{t.modelsIndex.empty}</p>
        ) : (
          <p className="mt-4 max-w-[680px] text-xl leading-snug text-soft">
            {t.modelsIndex.intro(total, all.length)}
          </p>
        )}
        {all.length > 1 ? (
          <nav aria-label={t.modelGroups.jumpLabel} className="mt-8 max-w-[680px]">
            <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              {all.map(({ company, models }) => {
                const { current, earlier } = splitModels(models);
                return (
                  <li key={company.id}>
                    <a
                      href={`#company-${company.slug}`}
                      title={t.modelGroups.jumpCount(company.name, current.length, earlier.length)}
                      className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-soft"
                    >
                      {company.name}
                      <span className="ml-1.5 tabular-nums text-soft">{models.length}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}
        {all.map(({ company, models }) => (
          <section key={company.id} aria-labelledby={`company-${company.slug}`} className="mt-14 border-t border-line pt-8">
            <h2 id={`company-${company.slug}`} className="text-2xl font-bold leading-tight tracking-tight">
              <Link prefetch={false} href={companyUrl(lang, company.slug)} className="hover:underline">
                {company.name}
              </Link>
            </h2>
            <p className="mt-2 max-w-[680px] text-soft">{company.tagline[lang]}</p>
            <ModelGroups lang={lang} company={company} models={models} idPrefix={`models-${company.slug}`} />
          </section>
        ))}
        {total > 0 ? (
          <p className="mt-14 border-t border-line pt-8">
            <Link prefetch={false} href={pricingUrl(lang)} className="underline underline-offset-4 hover:text-soft">
              {t.company.allPrices}
            </Link>
          </p>
        ) : null}
      </main>
    </PageShell>
  );
}

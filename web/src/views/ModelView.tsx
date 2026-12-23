import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs, type Crumb } from "@/components/Breadcrumbs";
import { Callout } from "@/components/Callout";
import { modelHistoryFigure, modelPositionFigure } from "@/components/charts/page-figures";
import { DataTable } from "@/components/DataTable";
import { FactList, type Fact } from "@/components/FactList";
import { fitSentences, isEarlierModel, pickTitle, splitModels } from "@/components/model-list";
import { ModelTable } from "@/components/ModelTable";
import { modelTableLabels, statusLabel, toModelTableRow } from "@/components/model-table-data";
import { PostCard } from "@/components/PostCard";
import {
  getCompanyById,
  getComparisons,
  getModel,
  getModels,
  getModelsByCompany,
  getPostsByModel,
  getSiteData,
  LANGS,
  modelAssessment,
  type Model,
} from "@/lib/content";
import { formatDateMedium, formatNumber, formatUsdPerMTok, getDictionary, type Lang } from "@/lib/i18n";
import { companyUrl, modelsUrl, modelUrl, pricingUrl, type PageRef } from "@/lib/routes";
import { resolveComparison } from "./shared/comparisons";
import { pageMetadata } from "./shared/page-metadata";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { staticParams } from "./shared/params";
import { homeCrumb, postCardProps } from "./shared/posts";

export type ModelParams = { slug: string };

export function getModelStaticParams(): ModelParams[] {
  return staticParams("slug", getModels().map((m) => m.slug));
}

function loadModel(slug: string): Model {
  const model = getModel(slug);
  if (!model) notFound();
  return model;
}

/** Comparisons of this model (model-vs-model entries only). */
function modelComparisons(model: Model) {
  return getComparisons().filter((c) => c.kind === "models" && c.items.includes(model.id));
}

/** Everything the page shows that varies by data; shared by metadata and view. */
function loadPage(lang: Lang, slug: string) {
  const model = loadModel(slug);
  const company = getCompanyById(model.companyId);
  const posts = getPostsByModel(lang, model.id);
  const comparisons = modelComparisons(model);
  // The same rule the site index (internal-link validation, entity linker) uses.
  const assessment = modelAssessment(getSiteData(), model, lang);
  return { model, company, companyName: company?.name ?? model.companyId, posts, comparisons, assessment };
}

/**
 * Page identity, with the languages in which the page is thin. Thin pages are
 * `noindex, follow` (see `buildMetadata`) and become indexable on their own
 * once enough data or an article arrives.
 */
export function getModelPageRef(slug: string): PageRef {
  return { type: "model", slug, thinLangs: LANGS.filter((l) => loadPage(l, slug).assessment.thin) };
}

export function getModelMetadata(lang: Lang, { slug }: ModelParams): Metadata {
  const t = getDictionary(lang);
  const { model, companyName, posts } = loadPage(lang, slug);
  const p = model.pricing;
  return pageMetadata(lang, {
    title: pickTitle(t.model.metaTitle(model.name, companyName, Boolean(p))),
    description: fitSentences(
      t.model.metaDescription({
        name: model.name,
        company: companyName,
        input: p ? formatUsdPerMTok(lang, p.inputPerMTok) : null,
        output: p ? formatUsdPerMTok(lang, p.outputPerMTok) : null,
        asOf: p ? formatDateMedium(lang, p.asOf) : null,
        context: model.contextWindowTokens ? formatNumber(lang, model.contextWindowTokens) : null,
        released: model.releaseDate ? formatDateMedium(lang, model.releaseDate) : null,
        articles: posts.length,
      }),
    ),
    page: getModelPageRef(model.slug),
  });
}

const H2 = "text-2xl font-bold leading-tight tracking-tight";
const SECTION = "mt-14 border-t border-line pt-8";
const LINK = "underline underline-offset-4 hover:text-soft";

function DateValue({ lang, iso }: { lang: Lang; iso: string }) {
  return <time dateTime={iso}>{formatDateMedium(lang, iso)}</time>;
}

export function ModelView({ lang, slug }: { lang: Lang } & ModelParams) {
  const t = getDictionary(lang);
  const { model, company, companyName, posts, comparisons, assessment } = loadPage(lang, slug);
  const lineup = getModelsByCompany(model.companyId);
  const { current: currentSiblings, earlier: earlierSiblings } = splitModels(lineup.filter((m) => m.id !== model.id));
  const hasSiblings = currentSiblings.length + earlierSiblings.length > 0;
  // Neighbouring releases of the same company, by release date (the models we track, not a claim of succession).
  const dated = lineup
    .filter((m) => m.releaseDate)
    .sort((a, b) => Date.parse(a.releaseDate!) - Date.parse(b.releaseDate!) || a.name.localeCompare(b.name));
  const at = dated.findIndex((m) => m.id === model.id);
  const previous = at > 0 ? dated[at - 1] : null;
  const next = at >= 0 && at < dated.length - 1 ? dated[at + 1] : null;
  const earlier = isEarlierModel(model);
  const lifecycle = model.status === "deprecated" || model.status === "retired" ? model.status : null;
  const replacement = lifecycle && model.replacedBy ? getModel(model.replacedBy.modelId) : null;
  const alternatives = lifecycle ? currentSiblings.filter((m) => m.id !== replacement?.id).slice(0, 3) : [];
  // Reverse lookup: models whose vendor names this one as the replacement.
  const replaces = getModels()
    .filter((m) => m.replacedBy?.modelId === model.id && m.id !== model.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const compareLinks = comparisons.map((c) => resolveComparison(lang, c));
  // Figures from entity data, each only when it shows something (a price change; several siblings to place it among).
  const history = modelHistoryFigure(lang, model);
  const position = modelPositionFigure(lang, model, companyName);

  const crumbs: Crumb[] = [homeCrumb(lang)];
  if (company) crumbs.push({ label: company.name, href: companyUrl(lang, company.slug) });
  else crumbs.push({ label: t.nav.models, href: modelsUrl(lang) });
  crumbs.push({ label: model.name });

  // Required fields (company, status, modalities) always appear; the rest only when recorded.
  const specs: Fact[] = [
    {
      label: t.model.company,
      value: company ? (
        <Link prefetch={false} href={companyUrl(lang, company.slug)} className={LINK}>
          {company.name}
        </Link>
      ) : (
        companyName
      ),
    },
    { label: t.model.status, value: statusLabel(lang, model) },
  ];
  if (model.releaseDate) {
    specs.push({ label: t.model.releaseDate, value: <DateValue lang={lang} iso={model.releaseDate} /> });
  }
  if (model.retirementDate) {
    specs.push({ label: t.model.retirementDate, value: <DateValue lang={lang} iso={model.retirementDate} /> });
  }
  if (model.contextWindowTokens) {
    specs.push({
      label: t.model.contextWindow,
      value: <span className="tabular-nums">{t.model.contextTokens(formatNumber(lang, model.contextWindowTokens))}</span>,
    });
  }
  specs.push({ label: t.model.modalities, value: model.modalities.map((m) => t.model.modality[m]).join(", ") });

  const p = model.pricing;
  const pricing: Fact[] = p
    ? [
        { label: t.model.input, value: <span className="tabular-nums">{t.model.perMTok(formatUsdPerMTok(lang, p.inputPerMTok))}</span> },
        { label: t.model.output, value: <span className="tabular-nums">{t.model.perMTok(formatUsdPerMTok(lang, p.outputPerMTok))}</span> },
        { label: t.model.asOf, value: <DateValue lang={lang} iso={p.asOf} /> },
        {
          label: t.model.source,
          value: (
            <a href={p.sourceUrl} rel="noopener" className={LINK}>
              {t.model.sourceLink(companyName)}
            </a>
          ),
        },
      ]
    : [];

  return (
    <PageShell lang={lang} page={getModelPageRef(model.slug)} crumbs={crumbs}>
      <main id={MAIN_ID} className={DATA_MAIN} data-belongs-to={company ? companyUrl(lang, company.slug) : undefined}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <header className="max-w-[680px]">
          <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">{model.name}</h1>
          <p className="mt-4 text-xl leading-snug">{model.summary[lang]}</p>
          {lifecycle ? (
            <p className="mt-4 text-soft" data-model-lifecycle={lifecycle}>
              <span className="font-semibold text-ink">{t.modelStatus[model.status]}.</span>{" "}
              {t.model.lifecycleNote[lifecycle](companyName, model.retirementDate ? formatDateMedium(lang, model.retirementDate) : null)}
              {replacement && model.replacedBy ? (
                <>
                  {" "}
                  {t.model.replacedByLead(companyName)}
                  <Link prefetch={false} href={modelUrl(lang, replacement.slug)} className="underline underline-offset-4 hover:text-ink">
                    {replacement.name}
                  </Link>
                  {t.model.replacedByTail} (
                  <a href={model.replacedBy.sourceUrl} rel="noopener" className="underline underline-offset-4 hover:text-ink">
                    {t.model.replacedBySource}
                  </a>
                  ).
                  {model.replacedBy.note ? ` ${model.replacedBy.note[lang]}` : null}
                </>
              ) : null}
              {alternatives.length > 0 ? (
                <>
                  {" "}
                  {t.model.currentModelsLead(companyName)}{" "}
                  {alternatives.map((m, i) => (
                    <span key={m.id}>
                      {i > 0 ? ", " : null}
                      <Link prefetch={false} href={modelUrl(lang, m.slug)} className="underline underline-offset-4 hover:text-ink">
                        {m.name}
                      </Link>
                    </span>
                  ))}
                  .
                </>
              ) : null}
            </p>
          ) : null}
          {replaces.length > 0 ? (
            <p className="mt-4 text-soft" data-model-replaces="">
              {t.model.replacesLabel(companyName)}{" "}
              {replaces.map((m, i) => (
                <span key={m.id}>
                  {i > 0 ? ", " : null}
                  <Link prefetch={false} href={modelUrl(lang, m.slug)} className="underline underline-offset-4 hover:text-ink">
                    {m.name}
                  </Link>
                </span>
              ))}
              .
            </p>
          ) : null}
        </header>
        {assessment.thin ? (
          // `data-thin-page`: check-html expects exactly these model pages to be noindex.
          <div className="mt-8 max-w-[680px]" data-thin-page="">
            <Callout>
              <p>{t.model.coverageNote}</p>
            </Callout>
          </div>
        ) : null}

        <section aria-labelledby="specs" className={SECTION}>
          <h2 id="specs" className={H2}>
            {t.model.specsHeading}
          </h2>
          <FactList items={specs} className="mt-6" />
        </section>

        <section aria-labelledby="pricing" className={SECTION}>
          <h2 id="pricing" className={H2}>
            {t.model.pricingHeading}
          </h2>
          {p ? (
            <FactList items={pricing} className="mt-6" />
          ) : (
            <p className="mt-4 max-w-[680px] text-soft">
              {earlier && model.priceHistory.length > 0 ? t.model.noPricingRetired : t.model.noPricing}
            </p>
          )}
          {position ? <div className="max-w-3xl">{position}</div> : null}
          {model.priceHistory.length > 0 ? (
            <>
              <h3 className="mt-10 font-semibold">{t.model.historyHeading}</h3>
              {history ? <div className="max-w-3xl">{history}</div> : null}
              <div className="mt-4">
                <DataTable
                  caption={t.model.historyCaption(model.name)}
                  columns={[
                    { key: "date", label: t.model.historyDate },
                    { key: "input", label: t.pricingTable.input, numeric: true },
                    { key: "output", label: t.pricingTable.output, numeric: true },
                    { key: "source", label: t.model.source },
                  ]}
                  rows={model.priceHistory.map((h) => ({
                    date: <DateValue lang={lang} iso={h.date} />,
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
            </>
          ) : null}
        </section>

        {posts.length > 0 ? (
          <section aria-labelledby="analysis" className={SECTION}>
            <h2 id="analysis" className={H2}>
              {t.model.analysisHeading}
            </h2>
            <div>
              {posts.map((post) => (
                <PostCard key={post.slug} {...postCardProps(lang, post, { headingLevel: 3, dateStyle: "medium" })} />
              ))}
            </div>
          </section>
        ) : null}

        {compareLinks.length > 0 ? (
          <section aria-labelledby="compare" className={SECTION}>
            <h2 id="compare" className={H2}>
              {t.model.compareHeading(model.name)}
            </h2>
            <ul className="mt-5 space-y-4">
              {compareLinks.map((c) => (
                <li key={c.comparison.id}>
                  <Link prefetch={false} href={c.href} className="text-lg font-bold leading-snug hover:underline">
                    {c.title}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {previous || next ? (
          <nav aria-label={t.model.generationLabel} className={SECTION} data-model-neighbours="">
            <ul className="grid gap-4 sm:grid-cols-2">
              {previous ? (
                <li>
                  <span className="block text-sm text-soft">{t.model.previousModel}</span>
                  <Link prefetch={false} href={modelUrl(lang, previous.slug)} className="text-lg font-bold leading-snug hover:underline">
                    {previous.name}
                  </Link>
                </li>
              ) : null}
              {next ? (
                <li className="sm:col-start-2">
                  <span className="block text-sm text-soft">{t.model.nextModel}</span>
                  <Link prefetch={false} href={modelUrl(lang, next.slug)} className="text-lg font-bold leading-snug hover:underline">
                    {next.name}
                  </Link>
                </li>
              ) : null}
            </ul>
          </nav>
        ) : null}

        {hasSiblings ? (
          <section aria-labelledby="siblings" className={SECTION}>
            <h2 id="siblings" className={H2}>
              {t.model.siblingsHeading(companyName)}
            </h2>
            {currentSiblings.length > 0 ? (
              <div className="mt-6">
                <ModelTable
                  caption={t.model.siblingsCaption(companyName)}
                  columns={["status", "contextWindow", "input", "output", "asOf"]}
                  rows={currentSiblings.map((m) => toModelTableRow(lang, m, company))}
                  {...modelTableLabels(lang)}
                />
              </div>
            ) : null}
            {earlierSiblings.length > 0 ? (
              <>
                <h3 className="mt-8 font-semibold">{t.model.siblingsEarlierHeading(companyName)}</h3>
                <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[0.95rem]">
                  {earlierSiblings.map((m) => (
                    <li key={m.id}>
                      <Link prefetch={false} href={modelUrl(lang, m.slug)} className={`inline-flex min-h-11 items-center ${LINK}`}>
                        {m.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        ) : null}

        <nav aria-labelledby="see-also" className={SECTION}>
          <h2 id="see-also" className="font-semibold">
            {t.model.seeAlso}
          </h2>
          <ul className="mt-4 space-y-2">
            {company ? (
              <li>
                <Link prefetch={false} href={companyUrl(lang, company.slug)} className={LINK}>
                  {t.model.companyLink(company.name)}
                </Link>
              </li>
            ) : null}
            <li>
              <Link prefetch={false} href={modelsUrl(lang)} className={LINK}>
                {t.model.allModels}
              </Link>
            </li>
            <li>
              <Link prefetch={false} href={pricingUrl(lang)} className={LINK}>
                {t.model.pricingLink}
              </Link>
            </li>
          </ul>
        </nav>
      </main>
    </PageShell>
  );
}

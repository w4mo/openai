import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { compareCompaniesFigures, compareModelsFigures } from "@/components/charts/page-figures";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { DataTable } from "@/components/DataTable";
import { PostCard } from "@/components/PostCard";
import {
  getAllPosts,
  getComparison,
  getComparisons,
  getCompanyById,
  getModelById,
  getModelsByCompany,
  getPostsByCompany,
  type Model,
  type Post,
} from "@/lib/content";
import {
  formatNumber,
  formatDateMedium,
  formatUsdPerMTok,
  getDictionary,
  type Lang,
} from "@/lib/i18n";
import { compareIndexUrl, modelUrl } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { DATA_MAIN, MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { staticParams } from "./shared/params";
import { comparisonDescription, resolveComparison, type ResolvedComparison } from "./shared/comparisons";
import { homeCrumb, postCardProps } from "./shared/posts";

/** `pair` is the canonical registry id, e.g. `acme-vs-beta`. */
export type CompareParams = { pair: string };

/** Only pairs in `content/entities/comparisons/` get a page. May be empty. */
export function getCompareStaticParams(): CompareParams[] {
  return staticParams("pair", getComparisons().map((c) => c.id));
}

function loadComparison(lang: Lang, pair: string): ResolvedComparison {
  const comparison = getComparison(pair);
  if (!comparison) notFound();
  return resolveComparison(lang, comparison);
}

export function getCompareMetadata(lang: Lang, { pair }: CompareParams): Metadata {
  const c = loadComparison(lang, pair);
  return pageMetadata(lang, {
    title: c.title,
    description: comparisonDescription(lang, c),
    page: { type: "compare", slug: c.comparison.id },
  });
}

export function CompareView({ lang, pair }: { lang: Lang } & CompareParams) {
  const t = getDictionary(lang);
  const c = loadComparison(lang, pair);
  const dash = t.compare.missing;
  const { kind, items } = c.comparison;

  const related = relatedPosts(lang, kind, items);
  const crumbs = [homeCrumb(lang), { label: t.nav.compare, href: compareIndexUrl(lang) }, { label: c.title }];

  return (
    <PageShell lang={lang} page={{ type: "compare", slug: c.comparison.id }} crumbs={crumbs}>
      <main id={MAIN_ID} className={DATA_MAIN}>
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">{c.title}</h1>
        <p className="mt-4 max-w-2xl text-xl leading-snug text-soft">{c.intro}</p>

        {kind === "companies" ? (
          <CompareFiguresSection lang={lang}>
            {compareCompaniesFigures(lang, c.sides.flatMap((s) => getCompanyById(s.id) ?? []))}
          </CompareFiguresSection>
        ) : null}

        {kind === "companies" ? (
          c.sides.map((s) => {
            const models = getModelsByCompany(s.id);
            const posts = getPostsByCompany(lang, s.id).slice(0, 3);
            return (
              <section key={s.id} className="mt-14" aria-labelledby={`side-${s.id}`}>
                <h2 id={`side-${s.id}`} className="text-2xl font-bold tracking-tight">
                  <Link prefetch={false} href={s.href} className="hover:underline">
                    {s.name}
                  </Link>
                </h2>
                <div className="mt-4">
                  {models.length === 0 ? (
                    <p className="text-soft">{t.compare.noModels}</p>
                  ) : (
                    <DataTable
                      caption={t.compare.modelsCaption(s.name)}
                      columns={[
                        { key: "model", label: t.pricingTable.model },
                        { key: "context", label: t.pricingTable.contextWindow, numeric: true },
                        { key: "input", label: t.pricingTable.input, numeric: true },
                        { key: "output", label: t.pricingTable.output, numeric: true },
                      ]}
                      rows={models.map((m) => ({
                        model: (
                          <Link prefetch={false} href={modelUrl(lang, m.slug)} className="underline underline-offset-4">
                            {m.name}
                          </Link>
                        ),
                        context: m.contextWindowTokens ? formatNumber(lang, m.contextWindowTokens) : dash,
                        input: m.pricing ? formatUsdPerMTok(lang, m.pricing.inputPerMTok) : dash,
                        output: m.pricing ? formatUsdPerMTok(lang, m.pricing.outputPerMTok) : dash,
                      }))}
                    />
                  )}
                </div>
                <h3 className="mt-10 text-lg font-semibold">{t.compare.latestFrom(s.name)}</h3>
                <div>
                  {posts.length === 0 ? <p className="py-4 text-soft">{t.compare.noPosts}</p> : null}
                  {posts.map((post) => (
                    <PostCard key={post.slug} {...postCardProps(lang, post, { headingLevel: 4 })} />
                  ))}
                </div>
              </section>
            );
          })
        ) : (
          <section className="mt-14" aria-labelledby="facts">
            <h2 id="facts" className="text-2xl font-bold tracking-tight">
              {t.compare.factsHeading}
            </h2>
            <div className="mt-4">
              <ModelSpecs lang={lang} sides={c.sides.map((s) => getModelById(s.id)!)} />
            </div>
          </section>
        )}

        {kind === "models" ? (
          <CompareFiguresSection lang={lang}>
            {compareModelsFigures(lang, c.sides.map((s) => getModelById(s.id)!))}
          </CompareFiguresSection>
        ) : null}

        {related.posts.length > 0 ? (
          <section className="mt-14" aria-labelledby="related">
            <h2 id="related" className="text-2xl font-bold tracking-tight">
              {related.both ? t.compare.relatedBoth : t.compare.relatedEither}
            </h2>
            <div>
              {related.posts.map((post) => (
                <PostCard key={post.slug} {...postCardProps(lang, post, { headingLevel: 3 })} />
              ))}
            </div>
          </section>
        ) : null}

        <section className="mt-14" aria-labelledby="pages">
          <h2 id="pages" className="text-2xl font-bold tracking-tight">
            {t.compare.pagesHeading}
          </h2>
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {c.sides.map((s) => (
              <li key={s.id}>
                <Link prefetch={false} href={s.href} className="underline underline-offset-4 hover:text-soft">
                  {s.name}
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-6 max-w-2xl text-sm text-soft">{t.compare.factsNote}</p>
        </section>
      </main>
    </PageShell>
  );
}

/** "In figures" section; the figures inside decide for themselves whether they have anything to show. */
function CompareFiguresSection({ lang, children }: { lang: Lang; children: ReactNode }) {
  const t = getDictionary(lang);
  if (!children) return null;
  return (
    <section className="mt-14" aria-labelledby="figures" data-compare-figures="">
      <h2 id="figures" className="text-2xl font-bold tracking-tight">
        {t.compare.figuresHeading}
      </h2>
      <div className="max-w-3xl">{children}</div>
    </section>
  );
}

/** Posts mentioning both sides; falls back to posts mentioning either (newest first, max 3). */
function relatedPosts(lang: Lang, kind: "companies" | "models", items: [string, string]) {
  const ids = (p: Post) => (kind === "companies" ? p.companies : p.models);
  const posts = getAllPosts(lang);
  const both = posts.filter((p) => items.every((i) => ids(p).includes(i)));
  if (both.length > 0) return { both: true, posts: both.slice(0, 3) };
  return { both: false, posts: posts.filter((p) => items.some((i) => ids(p).includes(i))).slice(0, 3) };
}

function ModelSpecs({ lang, sides }: { lang: Lang; sides: Model[] }) {
  const t = getDictionary(lang);
  const dash = t.compare.missing;
  const cell = (fn: (m: Model) => string | undefined) => ({
    a: fn(sides[0]) ?? dash,
    b: fn(sides[1]) ?? dash,
  });
  const rows = [
    [t.compare.company, cell((m) => getCompanyById(m.companyId)?.name)],
    [t.compare.status, cell((m) => t.modelStatus[m.status])],
    [t.compare.released, cell((m) => (m.releaseDate ? formatDateMedium(lang, m.releaseDate) : undefined))],
    [t.compare.contextWindow, cell((m) => (m.contextWindowTokens ? formatNumber(lang, m.contextWindowTokens) : undefined))],
    [t.compare.modalities, cell((m) => m.modalities.map((x) => t.compare.modality[x]).join(", "))],
    [t.compare.inputPrice, cell((m) => (m.pricing ? formatUsdPerMTok(lang, m.pricing.inputPerMTok) : undefined))],
    [t.compare.outputPrice, cell((m) => (m.pricing ? formatUsdPerMTok(lang, m.pricing.outputPerMTok) : undefined))],
  ] as const;
  return (
    <DataTable
      caption={t.compare.specsCaption(sides[0].name, sides[1].name)}
      columns={[
        { key: "prop", label: t.compare.property },
        { key: "a", label: sides[0].name, numeric: true },
        { key: "b", label: sides[1].name, numeric: true },
      ]}
      rows={rows.map(([label, v]) => ({ prop: label, a: v.a, b: v.b }))}
    />
  );
}

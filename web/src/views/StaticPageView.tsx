import "server-only";
import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { Prose } from "@/components/Prose";
import { formatDateMedium, getDictionary, type Lang } from "@/lib/i18n";
import { STATIC_PAGES, staticPageUrl, type StaticPage } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";
import { homeCrumb } from "./shared/posts";
import { CORRECTIONS, STATIC_CONTENT, STATIC_UI } from "./static/content";

export function getStaticPageMetadata(lang: Lang, page: StaticPage): Metadata {
  const { title, description } = STATIC_CONTENT[lang][page];
  return pageMetadata(lang, { title, description, page: { type: "static", page } });
}

function CorrectionLog({ lang }: { lang: Lang }) {
  const ui = STATIC_UI[lang];
  return (
    <>
      <h2>{ui.logHeading}</h2>
      {CORRECTIONS.length === 0 ? (
        <p>{ui.empty}</p>
      ) : (
        <ul className="list-none space-y-6 pl-0">
          {CORRECTIONS.map((c) => (
            <li key={`${c.date}-${c.summary}`}>
              <time dateTime={c.date} className="font-sans text-sm text-soft">
                {formatDateMedium(lang, c.date)}
              </time>
              {c.article ? (
                <p>
                  <Link prefetch={false} href={c.article.href}>{c.article.title}</Link>
                </p>
              ) : null}
              <p>{c.summary}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function StaticPageView({ lang, page }: { lang: Lang; page: StaticPage }) {
  const t = getDictionary(lang);
  const ui = STATIC_UI[lang];
  const content = STATIC_CONTENT[lang][page];
  const others = STATIC_PAGES.filter((p) => p !== page);
  const crumbs = [homeCrumb(lang), { label: content.title }];
  return (
    <PageShell lang={lang} page={{ type: "static", page }} crumbs={crumbs}>
      <main id={MAIN_ID} className="mx-auto max-w-[680px] px-6 pb-20 pt-12">
        <Breadcrumbs ariaLabel={t.breadcrumb.label} items={crumbs} />
        <h1 className="mt-6 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">{content.title}</h1>
        <p className="mt-4 text-xl leading-snug text-soft">{content.lede}</p>
        <Prose className="mt-10">
          {content.sections.map((s) => (
            <section key={s.heading}>
              <h2>{s.heading}</h2>
              {s.paragraphs.map((p) => (
                <p key={p} className="mt-6">
                  {p}
                </p>
              ))}
            </section>
          ))}
          {page === "corrections" ? <CorrectionLog lang={lang} /> : null}
        </Prose>
        <nav aria-label={ui.relatedLabel} className="mt-12 border-t border-line pt-6 text-sm">
          <span className="text-soft">{ui.relatedLabel}: </span>
          {others.map((p, i) => (
            <span key={p}>
              {i > 0 ? " · " : null}
              <Link prefetch={false} href={staticPageUrl(lang, p)} className="inline-block py-3 underline underline-offset-4 hover:text-ink">
                {ui.related[p]}
              </Link>
            </span>
          ))}
        </nav>
      </main>
    </PageShell>
  );
}

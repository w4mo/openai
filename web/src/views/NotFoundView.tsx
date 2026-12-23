import type { Metadata } from "next";
import Link from "next/link";
import { getDictionary, type Lang } from "@/lib/i18n";
import { homeUrl } from "@/lib/routes";
import { pageMetadata } from "./shared/page-metadata";
import { MAIN_ID } from "./shared/layout";
import { PageShell } from "./shared/PageShell";

export function getNotFoundMetadata(lang: Lang): Metadata {
  const t = getDictionary(lang);
  return pageMetadata(lang, {
    title: t.pages.notFound.title,
    description: t.pages.notFound.description,
    page: { type: "notFound" },
    noindex: true,
  });
}

/**
 * Localized 404 body. No content loading, so it can never fail.
 * `alsoIn` adds the message in a second language (for the single 404.html
 * that has to serve both language trees).
 */
export function NotFoundView({ lang, alsoIn }: { lang: Lang; alsoIn?: Lang }) {
  const t = getDictionary(lang);
  const other = alsoIn ? getDictionary(alsoIn) : null;
  return (
    <PageShell lang={lang} page={{ type: "notFound" }}>
      <main id={MAIN_ID} className="mx-auto max-w-[680px] px-6 pb-20 pt-16">
        <p className="text-sm text-soft">404</p>
        <h1 className="mt-2 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.6rem]">
          {t.pages.notFound.title}
        </h1>
        <p className="mt-4 text-xl leading-snug text-soft">{t.pages.notFound.body}</p>
        <p className="mt-8">
          <Link prefetch={false} href={homeUrl(lang)} className="underline underline-offset-4 hover:text-soft">
            {t.pages.notFound.backHome}
          </Link>
        </p>
        {alsoIn && other ? (
          <div lang={alsoIn} className="mt-12 border-t border-line pt-8">
            <p className="text-lg font-semibold">{other.pages.notFound.title}</p>
            <p className="mt-2 text-soft">{other.pages.notFound.body}</p>
            <p className="mt-4">
              <a href={homeUrl(alsoIn)} className="underline underline-offset-4 hover:text-soft">
                {other.pages.notFound.backHome}
              </a>
            </p>
          </div>
        ) : null}
      </main>
    </PageShell>
  );
}

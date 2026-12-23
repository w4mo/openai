import "server-only";
import { notFound } from "next/navigation";
import { Pagination } from "@/components/Pagination";
import { getCompany, getTopic } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { continuationPages, pageCount, pageRange, parsePageParam } from "@/lib/pagination";
import { pageNumberOf, pageUrl, type PageRef } from "@/lib/routes";
import { PLACEHOLDER_PARAM } from "./params";

/** Route params of continuation pages: `{ n: "2" }`, `{ company: "openai", n: "3" }`, ... */
export type PageParam = { n: string };

/**
 * `generateStaticParams` for `/.../page/[n]/` routes: pages 2..N of every
 * list in `lists`. When no list has a second page the route still needs one
 * param (static export), so it gets placeholders, which the view 404s and
 * `postbuild` prunes (same pattern as `staticParams`).
 */
export function continuationParams<B extends Record<string, string>>(
  lists: readonly { base: B; total: number; size: number }[],
  placeholderBase: B,
): (B & PageParam)[] {
  const out = lists.flatMap(({ base, total, size }) =>
    continuationPages(pageCount(total, size)).map((n) => ({ ...base, n: String(n) })),
  );
  return out.length > 0 ? out : [{ ...placeholderBase, n: PLACEHOLDER_PARAM }];
}

/**
 * Page number from the route: 1 for the base route (`raw` undefined), else
 * the parsed `[n]`; a malformed or out-of-range value (or the placeholder) 404s.
 */
export function resolvePageNumber(raw: string | undefined, total: number, size: number): number {
  if (raw === undefined) return 1;
  const n = parsePageParam(raw, pageCount(total, size));
  if (n === null) notFound();
  return n;
}

/**
 * Meta description of page `n` of a list: the page-1 text for page 1; for
 * later pages, sentences that state which articles the page holds, fitted so
 * that the "Page N. " prefix `buildMetadata` adds still keeps it within 160.
 */
export function listDescription(
  lang: Lang,
  n: number,
  first: () => string,
  d: { subject: string | null; total: number; size: number },
): string {
  if (n <= 1) return first();
  const t = getDictionary(lang);
  const max = 160 - `${t.pagination.page(n)}. `.length;
  const [lead, long, short, tail] = t.pagination.description({ subject: d.subject, total: d.total, ...pageRange(d.total, n, d.size) });
  const candidates = [[lead, long, tail], [lead, long], [lead, short, tail], [lead, short], [lead]].map((parts) => parts.join(" "));
  return candidates.find((c) => c.length <= max) ?? lead;
}

/** The pagination nav of `list`'s list in `lang`. */
export function ListPagination({ lang, list, current, total }: { lang: Lang; list: PageRef; current: number; total: number }) {
  const t = getDictionary(lang);
  return (
    <Pagination
      current={current}
      total={total}
      hrefFor={(n) => pageUrl(lang, { ...list, pageNumber: n } as PageRef)!}
      labels={{
        label: t.pagination.label,
        previous: t.pagination.previous,
        next: t.pagination.next,
        page: t.pagination.page,
        allPages: t.pagination.allPages,
      }}
    />
  );
}

/**
 * The visible h1 of a post-list page (home, archive, topic, company; page 1
 * or a continuation page). One definition shared by the views and the
 * JSON-LD WebPage `name` (views/shared/structured-data.ts), which must equal it.
 */
export function listHeading(lang: Lang, ref: PageRef): string {
  const t = getDictionary(lang);
  const n = pageNumberOf(ref);
  switch (ref.type) {
    case "home":
      return n === 1 ? t.home.heading : t.home.pagedHeading(n);
    case "blog":
      return n === 1 ? t.blog.title : `${t.blog.title}: ${t.pagination.page(n)}`;
    case "topic": {
      const name = getTopic(ref.slug)?.name[lang] ?? ref.slug;
      return n === 1 ? name : t.topic.pagedHeading(name, n);
    }
    case "company": {
      const name = getCompany(ref.slug)?.name ?? ref.slug;
      return n === 1 ? name : t.company.pagedHeading(name, n);
    }
    default:
      throw new Error(`listHeading: ${ref.type} is not a post-list page`);
  }
}

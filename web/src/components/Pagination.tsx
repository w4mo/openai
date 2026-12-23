import Link from "next/link";
import { paginationWindow, windowHidesPages } from "@/lib/pagination";

export type PaginationLabels = {
  /** aria-label of the `<nav>`. */
  label: string;
  previous: string;
  next: string;
  /** Accessible name of a numbered link ("Page 3"). */
  page: (n: number) => string;
  /** Summary of the disclosure listing every page ("All 12 pages"). */
  allPages: (count: number) => string;
};

export type PaginationProps = {
  current: number;
  total: number;
  /** URL of page `n` (page 1 is the list's base URL). */
  hrefFor: (n: number) => string;
  labels: PaginationLabels;
  className?: string;
};

const ITEM =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 tabular-nums hover:bg-chip";

/**
 * Numbered page links under a post list: previous/next, the first and last
 * page and a window around the current one (`aria-current="page"`). When the
 * window hides pages, a native disclosure lists every page, so each page of
 * the sequence is one click from any other (crawl depth stays flat however
 * long the list grows). Plain links, no JavaScript. Renders nothing for a
 * single page.
 */
export function Pagination({ current, total, hrefFor, labels, className = "" }: PaginationProps) {
  if (total <= 1) return null;
  const items = paginationWindow(current, total);
  const all = Array.from({ length: total }, (_, i) => i + 1);
  return (
    <nav aria-label={labels.label} data-pagination="" className={`mt-10 text-sm ${className}`}>
      <ul className="flex flex-wrap items-center gap-1">
        {current > 1 ? (
          <li>
            <Link prefetch={false} href={hrefFor(current - 1)} rel="prev" className={`${ITEM} font-medium`}>
              <span aria-hidden="true">←&nbsp;</span>
              {labels.previous}
            </Link>
          </li>
        ) : null}
        {items.map((item) =>
          item.type === "gap" ? (
            <li key={item.key} aria-hidden="true" className="px-1 text-soft">
              …
            </li>
          ) : (
            <li key={item.n}>
              <Link prefetch={false}
                href={hrefFor(item.n)}
                aria-label={labels.page(item.n)}
                aria-current={item.n === current ? "page" : undefined}
                className={item.n === current ? `${ITEM} bg-ink font-semibold text-white hover:bg-ink` : ITEM}
              >
                {item.n}
              </Link>
            </li>
          ),
        )}
        {current < total ? (
          <li>
            <Link prefetch={false} href={hrefFor(current + 1)} rel="next" className={`${ITEM} font-medium`}>
              {labels.next}
              <span aria-hidden="true">&nbsp;→</span>
            </Link>
          </li>
        ) : null}
      </ul>
      {windowHidesPages(current, total) ? (
        <details className="mt-3">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-soft hover:text-ink">
            {labels.allPages(total)}
          </summary>
          <ul className="mt-2 flex flex-wrap gap-1">
            {all.map((n) => (
              <li key={n}>
                <Link prefetch={false}
                  href={hrefFor(n)}
                  aria-label={labels.page(n)}
                  aria-current={n === current ? "page" : undefined}
                  className={ITEM}
                >
                  {n}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </nav>
  );
}

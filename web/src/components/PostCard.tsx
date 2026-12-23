import type { ReactNode } from "react";
import Link from "next/link";

export type PostCardProps = {
  href: string;
  title: string;
  description: string;
  company?: { label: string; href: string };
  /** e.g. "Analysis". Rendered after the company with a separator. */
  type?: string;
  dateISO: string;
  dateLabel: string;
  readingTime: string;
  sources?: string;
  /** Thumbnail content (e.g. an image), shown from sm up. */
  thumbnail?: ReactNode;
  /** Set true to reserve the thumbnail column even without an image. Default false: no empty box. */
  reserveThumbnail?: boolean;
  headingLevel?: 2 | 3 | 4;
  /**
   * Marks the title link with `data-list-item`: the card is an entry of the
   * page's main list, which its JSON-LD `ItemList` must mirror exactly.
   */
  listItem?: boolean;
};

export function PostCard({
  href,
  title,
  description,
  company,
  type,
  dateISO,
  dateLabel,
  readingTime,
  sources,
  thumbnail,
  reserveThumbnail = false,
  headingLevel = 2,
  listItem = false,
}: PostCardProps) {
  const H = `h${headingLevel}` as "h2" | "h3" | "h4";
  const meta = [readingTime, sources].filter(Boolean);
  return (
    <article className="flex items-start gap-8 border-b border-line py-8">
      <div className="min-w-0 flex-1">
        {company || type ? (
          <p className="text-sm">
            {company ? (
              <Link prefetch={false} href={company.href} className="font-medium hover:underline">
                {company.label}
              </Link>
            ) : null}
            {company && type ? " " : null}
            {type ? (
              <span className="text-soft">
                {company ? "· " : ""}
                {type}
              </span>
            ) : null}
          </p>
        ) : null}
        <H className="mt-2 text-2xl font-bold leading-tight tracking-tight">
          <Link prefetch={false} href={href} className="hover:underline" data-list-item={listItem ? "" : undefined}>
            {title}
          </Link>
        </H>
        <p className="mt-2 leading-snug text-soft">{description}</p>
        <p className="mt-4 text-sm text-soft">
          <time dateTime={dateISO}>{dateLabel}</time>
          {meta.map((m) => (
            <span key={m}>
              <span aria-hidden="true"> · </span>
              {m}
            </span>
          ))}
        </p>
      </div>
      {thumbnail || reserveThumbnail ? (
        <div
          aria-hidden={thumbnail ? undefined : true}
          className="hidden h-28 w-40 shrink-0 overflow-hidden bg-chip sm:block"
        >
          {thumbnail}
        </div>
      ) : null}
    </article>
  );
}

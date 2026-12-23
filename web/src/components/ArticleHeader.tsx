export type ArticleHeaderProps = {
  title: string;
  subtitle?: string;
  publishedISO: string;
  publishedLabel: string;
  readingTime: string;
  /** Text of the sources anchor, e.g. "12 sources". */
  sourcesLabel?: string;
  sourcesHref?: string;
  updatedLabel?: string;
  updatedISO?: string;
};

export function ArticleHeader({
  title,
  subtitle,
  publishedISO,
  publishedLabel,
  readingTime,
  sourcesLabel,
  sourcesHref = "#sources",
  updatedLabel,
  updatedISO,
}: ArticleHeaderProps) {
  const sep = (
    <span aria-hidden="true" className="max-sm:hidden">
      ·
    </span>
  );
  return (
    <header>
      <h1 className="mt-6 text-[2rem] font-bold leading-[1.15] tracking-tight sm:text-[2.6rem]">
        {title}
      </h1>
      {subtitle ? (
        <p className="mt-4 text-xl leading-snug text-soft">{subtitle}</p>
      ) : null}
      <div className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-line py-5 text-sm text-soft">
        <time dateTime={publishedISO}>{publishedLabel}</time>
        {sep}
        <span>{readingTime}</span>
        {sourcesLabel ? (
          <>
            {sep}
            <a
              href={sourcesHref}
              className="underline underline-offset-4 hover:text-ink"
            >
              {sourcesLabel}
            </a>
          </>
        ) : null}
        {updatedLabel ? (
          <>
            {sep}
            {updatedISO ? (
              <time dateTime={updatedISO}>{updatedLabel}</time>
            ) : (
              <span>{updatedLabel}</span>
            )}
          </>
        ) : null}
      </div>
    </header>
  );
}

import type { ReactNode } from "react";

/**
 * A quiet aside inside an article (a caveat, a definition, a "note that...").
 * Same restrained style as `KeyTakeaways`: thin rule, sans text, no colour.
 *
 * In MDX: `<Callout title="Note">Markdown **content**.</Callout>` (title optional).
 */
export function Callout({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div
      role="note"
      className="not-prose border-l-2 border-neutral-300 py-1 pl-5 font-sans text-base leading-normal text-soft [&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-ink [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_strong]:text-ink [&_ul]:list-disc [&_ul]:pl-5 [&>*+*]:mt-2"
    >
      {title ? <p className="text-sm font-semibold text-ink">{title}</p> : null}
      {children}
    </div>
  );
}

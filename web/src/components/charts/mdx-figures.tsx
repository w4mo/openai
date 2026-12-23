import "server-only";
import type { ReactNode } from "react";
import type { PostSource } from "@/lib/content";
import { resolveFigure } from "@/lib/content/figures/data";
import { figureEntities } from "./context";
import { FIGURE_COMPONENTS, sameSourceUrl, type FigureName, type FigureProps, type FigureUse } from "@/lib/content/figures/spec";
import type { Lang } from "@/lib/i18n";
import {
  ContextScaleFigure,
  DataFigure,
  LifespanFigure,
  ModalityMatrixFigure,
  PriceBarsFigure,
  PriceHistoryFigure,
  PriceRangesFigure,
  ReleaseTimelineFigure,
} from "./figures";

/**
 * The figure components an MDX body may use (allowlist and prop rules: lib/content/figures/spec.ts,
 * author guide: docs/figures.md). Each resolves its props against the entity data at build time
 * through the same resolver the content check runs, so a figure that renders is one the check
 * accepted; anything else throws and fails the build with the reason.
 */

const entities = figureEntities;

type MdxProps = Record<string, unknown> & { children?: ReactNode; data?: string };

export function getFigureComponents(lang: Lang, sources: readonly PostSource[] = []): Record<FigureName, (props: MdxProps) => ReactNode> {
  const make = (name: FigureName) =>
    function MdxFigure({ children, data, ...rest }: MdxProps) {
      const props = Object.fromEntries(Object.entries(rest).filter(([, v]) => typeof v === "string")) as Record<string, string>;
      const use: FigureUse = { name, props, table: typeof data === "string" ? (JSON.parse(data) as string[][]) : undefined };
      const r = resolveFigure(use, { ...entities(), lang, sourceUrls: sources.map((s) => s.url) });
      if (!r.ok) throw new Error(`MDX <${name}>: ${r.errors.join("; ")}`);
      const caption = props.caption;
      const f = r.figure;
      switch (f.name) {
        case "PriceBars":
          return <PriceBarsFigure lang={lang} data={f.data} caption={caption} />;
        case "PriceHistory":
          return <PriceHistoryFigure lang={lang} data={f.data} caption={caption} />;
        case "PriceRanges":
          return <PriceRangesFigure lang={lang} data={f.data} caption={caption} />;
        case "ContextScale":
          return <ContextScaleFigure lang={lang} data={f.data} caption={caption} />;
        case "ReleaseTimeline":
          return <ReleaseTimelineFigure lang={lang} data={f.data} caption={caption} />;
        case "LifespanBars": {
          const p = props as FigureProps<"LifespanBars">;
          const companyId = p.company ?? f.data.rows[0]!.model.companyId;
          const subject = entities().companyById.get(companyId)?.name ?? companyId;
          return <LifespanFigure lang={lang} data={f.data} caption={caption} subject={subject} />;
        }
        case "ModalityMatrix":
          return <ModalityMatrixFigure lang={lang} data={f.data} caption={caption} />;
        default: {
          const p = props as Record<string, string>;
          const cited = p.source!.split(/\s+/).filter(Boolean).map((url) => ({ href: url, title: sources.find((s) => sameSourceUrl(s.url, url))?.title ?? url }));
          return (
            <DataFigure
              lang={lang}
              kind={f.name}
              table={f.data}
              unit={p.unit as FigureProps<"BarChart">["unit"]}
              caption={p.caption!}
              sources={cited}
              sort={(p.sort as "desc" | "asc" | "none" | undefined) ?? "desc"}
              reference={p.reference ? { value: Number(p.reference), label: p.referenceLabel } : undefined}
              scale={(p.scale as "linear" | "log" | undefined) ?? "linear"}
              step={p.step === "true"}
            >
              {children}
            </DataFigure>
          );
        }
      }
    };
  return Object.fromEntries(FIGURE_COMPONENTS.map((n) => [n, make(n)])) as Record<FigureName, (props: MdxProps) => ReactNode>;
}

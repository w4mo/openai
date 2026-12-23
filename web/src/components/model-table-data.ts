/**
 * Builds `ModelTable` rows and labels from content entities in a language.
 * Pure (i18n formatters and URL builders only), so any view can use it.
 */
import type { Company, Model } from "@/lib/content/schemas";
import { formatDateMedium, formatNumber, formatUsdPerMTok, getDictionary, type Lang } from "@/lib/i18n";
import { companyUrl, modelUrl } from "@/lib/routes";
import { lastRecordedPrice } from "./model-list";
import type { ModelTableProps, ModelTableRow } from "./ModelTable";

/** "Retired 15 May 2026" for a deprecated or retired model with a date; the plain status otherwise. */
export function statusLabel(lang: Lang, model: Pick<Model, "status" | "retirementDate">): string {
  const t = getDictionary(lang);
  if ((model.status === "retired" || model.status === "deprecated") && model.retirementDate) {
    return t.model.statusDated[model.status](formatDateMedium(lang, model.retirementDate));
  }
  return t.modelStatus[model.status];
}

/**
 * `legacy` rows (the earlier-models tables) show the last recorded price: the
 * current price when there is one, else the last price-history entry and the
 * date it took effect. Other rows show only the current price.
 */
export function toModelTableRow(lang: Lang, model: Model, company?: Company | null, opts: { legacy?: boolean } = {}): ModelTableRow {
  const price = opts.legacy ? lastRecordedPrice(model) : model.pricing ? lastRecordedPrice({ pricing: model.pricing, priceHistory: [] }) : null;
  return {
    id: model.id,
    name: model.name,
    href: modelUrl(lang, model.slug),
    company: company ? { label: company.name, href: companyUrl(lang, company.slug) } : undefined,
    status: statusLabel(lang, model),
    contextWindow: model.contextWindowTokens ? formatNumber(lang, model.contextWindowTokens) : null,
    input: price ? formatUsdPerMTok(lang, price.inputPerMTok) : null,
    output: price ? formatUsdPerMTok(lang, price.outputPerMTok) : null,
    asOf: price ? { iso: price.date, label: formatDateMedium(lang, price.date) } : null,
  };
}

export function modelTableLabels(lang: Lang): Pick<ModelTableProps, "labels" | "missingLabel"> {
  const t = getDictionary(lang);
  return {
    labels: {
      model: t.pricingTable.model,
      company: t.pricingTable.company,
      status: t.pricingTable.status,
      contextWindow: t.model.contextColumn,
      input: t.pricingTable.input,
      output: t.pricingTable.output,
      asOf: t.pricingTable.asOf,
    },
    missingLabel: t.model.notRecorded,
  };
}

import { isFutureDay } from "../../../site-dates";
import { DAY, dayMs } from "../text";
import { hostOf, isOfficialUrl, officialDomainsOf } from "../domains";
import { fieldLanguageProblem } from "./language";
import type { QualityIssue, World } from "../types";

/** Rule family 10: entity data (pricing provenance, price history, company descriptions, staleness). */
export function entityRules(world: World, emit: (issue: QualityIssue) => void): void {
  const cfg = world.config.sourcing;

  for (const m of world.models) {
    const file = world.fileOfModel(m.id);
    const company = world.companyById.get(m.companyId);
    const p = m.pricing;
    if (p && company) {
      if (!isOfficialUrl(company, p.sourceUrl)) {
        emit({
          ruleId: "entities/pricing-source-not-official",
          severity: "error",
          file,
          field: "pricing.sourceUrl",
          message: `pricing.sourceUrl host \`${hostOf(p.sourceUrl)}\` is not on ${company.name}'s official domain(s): ${officialDomainsOf(company).join(", ")}`,
          hint: `Use ${company.name}'s own pricing page. If the official page uses another domain, add it to \`officialDomains\` in ${world.fileOfCompany(company.id)}.`,
          related: [world.fileOfCompany(company.id)],
        });
      }
      if (isFutureDay(p.asOf, world.now)) {
        emit({
          ruleId: "entities/pricing-as-of-future",
          severity: "error",
          file,
          field: "pricing.asOf",
          message: `pricing.asOf ${p.asOf} is in the future`,
          hint: "asOf is the date you read the price on the official page.",
        });
      }
      const ageDays = Math.floor((world.now - dayMs(p.asOf)) / DAY);
      if (ageDays > cfg.stalePricingDays) {
        emit({
          ruleId: "entities/pricing-stale",
          severity: "warning",
          file,
          field: "pricing.asOf",
          message: `pricing for "${m.name}" was checked ${ageDays} days ago (asOf ${p.asOf}; limit ${cfg.stalePricingDays})`,
          hint: `Re-check ${p.sourceUrl}; update inputPerMTok/outputPerMTok if changed (and append the old price to priceHistory) and set asOf to today. Posts that quote this price need the same check.`,
        });
      }
    }

    if (company) {
      m.priceHistory.forEach((h, i) => {
        if (!isOfficialUrl(company, h.sourceUrl)) {
          emit({
            ruleId: "entities/history-source-not-official",
            severity: "warning",
            file,
            field: `priceHistory.${i}.sourceUrl`,
            message: `priceHistory[${i}].sourceUrl host \`${hostOf(h.sourceUrl)}\` is not on ${company.name}'s official domain(s)`,
            hint: "Link the vendor's own page (a pricing page or changelog entry) for every price point.",
          });
        }
      });
    }

    const last = m.priceHistory.at(-1);
    if (p && last) {
      if (dayMs(last.date) > dayMs(p.asOf)) {
        emit({
          ruleId: "entities/price-history-inconsistent",
          severity: "error",
          file,
          field: "priceHistory",
          message: `last priceHistory date ${last.date} is after pricing.asOf ${p.asOf}`,
          hint: "pricing is the newest price point. Set asOf to the latest date or fix the history dates.",
        });
      }
      if (last.inputPerMTok !== p.inputPerMTok || last.outputPerMTok !== p.outputPerMTok) {
        emit({
          ruleId: "entities/price-history-inconsistent",
          severity: "error",
          file,
          field: "priceHistory",
          message:
            `the newest priceHistory entry (${last.date}: $${last.inputPerMTok} / $${last.outputPerMTok}) disagrees with current pricing ` +
            `($${p.inputPerMTok} / $${p.outputPerMTok}, asOf ${p.asOf})`,
          hint: "When a price changes, append the new price as the last priceHistory entry and make `pricing` equal to it. Never leave the two different.",
        });
      }
    }
  }

  for (const c of world.companies) {
    if (c.description.en.trim() === c.description.tr.trim()) {
      emit({
        ruleId: "entities/company-description-identical",
        severity: "warning",
        file: world.fileOfCompany(c.id),
        field: "description",
        message: "description.en and description.tr are identical, so one of them is not translated",
        hint: "Write the Turkish description as a real translation (and the English one in English).",
      });
    }
    for (const lang of ["en", "tr"] as const) {
      for (const field of ["tagline", "description"] as const) {
        const problem = fieldLanguageProblem(c[field][lang], lang);
        if (problem) {
          emit({
            ruleId: "entities/company-text-language",
            severity: "warning",
            file: world.fileOfCompany(c.id),
            field: `${field}.${lang}`,
            message: `${field}.${lang} ${problem}`,
            hint: `Write ${field}.${lang} in ${lang === "en" ? "English" : "Turkish"}.`,
          });
        }
      }
    }
    if (c.tagline.en.trim() === c.tagline.tr.trim()) {
      emit({
        ruleId: "entities/company-description-identical",
        severity: "warning",
        file: world.fileOfCompany(c.id),
        field: "tagline",
        message: "tagline.en and tagline.tr are identical, so one of them is not translated",
        hint: "Translate the tagline.",
      });
    }
  }
}

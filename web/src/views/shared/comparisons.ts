import "server-only";
import { getCompanyById, getModelById, getModelsByCompany, type Comparison } from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { companyUrl, compareSlugUrl, modelUrl } from "@/lib/routes";

export type ComparisonSide = { id: string; slug: string; name: string; href: string };

export type ResolvedComparison = {
  comparison: Comparison;
  /** The two sides in registry order. */
  sides: [ComparisonSide, ComparisonSide];
  title: string;
  intro: string;
  href: string;
};

/**
 * Resolves a registry entry to display data in `lang`. The content layer has
 * already verified that both references exist, so a miss here is a bug.
 */
export function resolveComparison(lang: Lang, comparison: Comparison): ResolvedComparison {
  const side = (id: string): ComparisonSide => {
    if (comparison.kind === "companies") {
      const c = getCompanyById(id);
      if (!c) throw new Error(`comparison ${comparison.id}: unknown company ${id}`);
      return { id, slug: c.slug, name: c.name, href: companyUrl(lang, c.slug) };
    }
    const m = getModelById(id);
    if (!m) throw new Error(`comparison ${comparison.id}: unknown model ${id}`);
    return { id, slug: m.slug, name: m.name, href: modelUrl(lang, m.slug) };
  };
  const sides: [ComparisonSide, ComparisonSide] = [side(comparison.items[0]), side(comparison.items[1])];
  return {
    comparison,
    sides,
    title: comparison.title?.[lang] ?? getDictionary(lang).pages.compare.title(sides[0].name, sides[1].name, comparison.kind),
    intro: comparison.intro[lang],
    href: compareSlugUrl(lang, comparison.id),
  };
}

/**
 * The comparison's one-line summary (120-160 characters): its meta description, also the
 * note on its llms.txt link. Company pairs state how many models each side has.
 */
export function comparisonDescription(lang: Lang, c: ResolvedComparison): string {
  const count = (side: { id: string }) => (c.comparison.kind === "companies" ? getModelsByCompany(side.id).length : 0);
  return getDictionary(lang).pages.compare.description({
    a: c.sides[0].name,
    b: c.sides[1].name,
    kind: c.comparison.kind,
    aModels: count(c.sides[0]),
    bModels: count(c.sides[1]),
  });
}

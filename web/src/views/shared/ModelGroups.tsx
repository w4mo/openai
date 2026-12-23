import "server-only";
import { splitModels } from "@/components/model-list";
import { ModelTable } from "@/components/ModelTable";
import { modelTableLabels, toModelTableRow } from "@/components/model-table-data";
import type { Company, Model } from "@/lib/content/schemas";
import { getDictionary, type Lang } from "@/lib/i18n";

const COLUMNS = ["status", "contextWindow", "input", "output", "asOf"] as const;

/**
 * A company's models as two plain tables: current ones (with their prices) and,
 * under their own heading, retired and deprecated ones (last recorded price and
 * its date, status with the retirement date). Headings only appear when there
 * are earlier models, so a company with a short lineup keeps one plain table.
 * `idPrefix` makes the heading ids unique when several companies share a page.
 */
export function ModelGroups({
  lang,
  company,
  models,
  idPrefix,
}: {
  lang: Lang;
  company: Company;
  models: readonly Model[];
  idPrefix: string;
}) {
  const t = getDictionary(lang);
  const { current, earlier } = splitModels(models);
  const labels = modelTableLabels(lang);
  const headed = earlier.length > 0 && current.length > 0;
  const H3 = "text-lg font-bold tracking-tight";
  return (
    <>
      {current.length > 0 ? (
        <div className="mt-6" data-model-group="current">
          {headed ? (
            <h3 id={`${idPrefix}-current`} className={`${H3} mb-3`}>
              {t.modelGroups.current} <span className="font-normal text-soft tabular-nums">({current.length})</span>
            </h3>
          ) : null}
          <ModelTable
            caption={t.company.tableCaption(company.name)}
            columns={[...COLUMNS]}
            rows={current.map((m) => toModelTableRow(lang, m, company))}
            {...labels}
          />
        </div>
      ) : null}
      {earlier.length > 0 ? (
        <div className="mt-10" data-model-group="earlier">
          <h3 id={`${idPrefix}-earlier`} className={H3}>
            {t.modelGroups.earlier} <span className="font-normal text-soft tabular-nums">({earlier.length})</span>
          </h3>
          <p className="mb-3 mt-1 max-w-[680px] text-sm text-soft">{t.modelGroups.earlierIntro(company.name, earlier.length)}</p>
          <ModelTable
            caption={t.modelGroups.earlierCaption(company.name)}
            columns={[...COLUMNS]}
            rows={earlier.map((m) => toModelTableRow(lang, m, company, { legacy: true }))}
            {...labels}
          />
        </div>
      ) : null}
    </>
  );
}

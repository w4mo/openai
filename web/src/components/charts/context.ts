import "server-only";
import { getCompanies, getModels } from "@/lib/content";
import { todayIso, type EntityContext } from "@/lib/content/figures/data";

let ctx: EntityContext | undefined;

/** Entity data for figures, from the content store (built once per process). */
export function figureEntities(): EntityContext {
  if (!ctx) {
    const models = getModels();
    ctx = {
      models,
      modelById: new Map(models.map((m) => [m.id, m])),
      companyById: new Map(getCompanies().map((c) => [c.id, c])),
      today: todayIso(),
    };
  }
  return ctx;
}

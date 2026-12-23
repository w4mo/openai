import "server-only";
import { getCompanies, getModelsByCompany } from "@/lib/content";
import { orderCompanies } from "@/lib/content/company-order";

/** All companies in display order: featured company first, then by tracked models, then name. */
export function getOrderedCompanies() {
  return orderCompanies(getCompanies(), (id) => getModelsByCompany(id).length);
}

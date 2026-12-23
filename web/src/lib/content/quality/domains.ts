import type { Company } from "../schemas";

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function hostMatches(host: string, domain: string): boolean {
  const d = domain.toLowerCase().replace(/^\./, "");
  return host === d || host.endsWith(`.${d}`);
}

/** Official domains of a company: `officialDomains` if set, else the website host without a leading `www.`. */
export function officialDomainsOf(company: Pick<Company, "website"> & { officialDomains?: string[] }): string[] {
  if (company.officialDomains && company.officialDomains.length > 0) return company.officialDomains;
  const host = hostOf(company.website);
  return host ? [host.replace(/^www\./, "")] : [];
}

export function isOfficialUrl(company: Pick<Company, "website"> & { officialDomains?: string[] }, url: string): boolean {
  const host = hostOf(url);
  return !!host && officialDomainsOf(company).some((d) => hostMatches(host, d));
}

/** URL normalised for duplicate detection: lowercase host, no fragment, no trailing slash, no tracking params. */
export function normaliseUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}${u.search}`;
  } catch {
    return url;
  }
}

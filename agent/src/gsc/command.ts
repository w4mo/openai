/**
 * `agent gsc-check`: prints, in Turkish, whether credentials are present, whether the property
 * is accessible and the latest day with data. Never prints the key, a token or the key's email.
 * Exit code 0 only when the property is accessible; 1 otherwise; 2 on misuse.
 */
import type { Store } from "../store/types.js";
import { errorMessage } from "../util/redact.js";
import type { GscConfig } from "./config.js";
import { addDays, gscDayOf } from "./dates.js";
import { createSearchProvider, type ProviderOverrides } from "./provider.js";

export async function gscCheckCommand(
  deps: { config: Pick<GscConfig, "keyFile" | "keyB64" | "property">; store?: Store; now?: () => Date; out?: (line: string) => void },
  overrides: ProviderOverrides = {},
): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const now = (deps.now ?? (() => new Date()))();
  const info = createSearchProvider(deps.config, overrides);
  out("Search Console bağlantı kontrolü");
  out(`Mülk: ${deps.config.property}`);
  const source = deps.config.keyB64 ? "base64 değer" : deps.config.keyFile ? "dosya" : null;
  out(`Kimlik bilgisi: ${info.credentialsPresent ? `var (${source}), ${info.reason ? `ama kullanılamıyor: ${info.reason}` : "biçimi geçerli"}` : "yok"}`);
  if (info.reason) {
    out(`Sonuç: bağlantı kurulamadı. ${info.reason ?? ""}`.trim());
    out("Kurulum adımları: deploy/agent/README.md, \"Search Console bağlantısı\" bölümü.");
    return 1;
  }

  let code = 0;
  try {
    const prop = await info.provider.checkProperty();
    if (!prop.available) {
      out(`Mülke erişim: kontrol edilemedi (${prop.reason})`);
      return 1;
    }
    if (prop.accessible) out(`Mülke erişim: evet${prop.permissionLevel ? ` (izin düzeyi: ${prop.permissionLevel})` : ""}`);
    else {
      out(`Mülke erişim: hayır. Hizmet hesabının e-posta adresi Search Console'da bu mülke kullanıcı olarak eklenmemiş olabilir, ya da mülk adı yanlış. ${prop.detail ?? ""}`.trim());
      code = 1;
    }
    if (prop.accessible) {
      const today = gscDayOf(now);
      const stats = await info.provider.getQueryStats({ startDate: addDays(today, -10), endDate: today, dimensions: ["date"], limit: 100 });
      if (!stats.available) out(`Son veri tarihi: bilinmiyor (${stats.reason})`);
      else {
        const last = stats.rows.map((r) => r.date ?? "").filter(Boolean).sort().at(-1);
        out(
          last
            ? `Son veri tarihi: ${last} (Pasifik saatine göre gün; veri genellikle 2-3 gün gecikmeyle gelir)`
            : "Son veri tarihi: yok. Son 10 günde kesinleşmiş veri dönmedi; mülk yeni olabilir ya da siteye henüz gösterim yok.",
        );
      }
    }
  } catch (e) {
    out(`Hata: ${errorMessage(e)}`);
    code = 1;
  }

  if (deps.store) {
    const runs = await deps.store.searchRuns(addDays(gscDayOf(now), -30), gscDayOf(now));
    const last = runs.at(-1);
    out(last ? `Son günlük çalışma: ${last.runDay}, durum: ${last.status}${last.dataThrough ? `, veri tarihi: ${last.dataThrough}` : ""}` : "Son günlük çalışma: henüz kayıt yok");
  }
  return code;
}

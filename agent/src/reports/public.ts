/**
 * Redacted public summaries (security audit C2). Committed to the public repository only when
 * the owner opts in (AGENT_COMMIT_PUBLIC_REPORTS=true), under reports/public/.
 *
 * Built as an ALLOW-LIST: each renderer reads only the fields named here (the period, the
 * articles that were published, and plain counts of verifier decisions). It never reads spend,
 * tokens, models, run rows, halt or pause state and reasons, security entries, source errors,
 * rejection reasons, topic titles or any Search Console data, so a new field added to the full
 * report cannot leak by accident. The full reports stay in the agent's state directory.
 */
import { LANGUAGE_NAMES, trNum } from "./format.js";
import type { DailyReport, MonthlyReport } from "./types.js";

const NOTE =
  "Bu, ajanın tam raporunun herkese açık özetidir: yalnızca yayımlanan yazıları ve sayıları içerir. Maliyet, arama verisi, çalıştırma kayıtları ve sistem durumu ajanın kendi kayıtlarında kalır.";

/** A slug as it may appear in the summary (anything else is dropped, never escaped and printed). */
const safeSlug = (s: string): string | null => (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 120 ? s : null);

export function renderPublicDaily(r: Pick<DailyReport, "date" | "content">): string {
  const L: string[] = [`# Model Ledger günlük özet: ${r.date}`, "", NOTE, "", "## Yayımlanan yazılar", ""];
  const posts = r.content.posts.available ? r.content.posts.value.filter((p) => p.status === "published") : [];
  const rows = posts.flatMap((p) => {
    const slug = safeSlug(p.slug);
    return slug ? [`- ${slug} (${LANGUAGE_NAMES[p.language] ?? p.language})`] : [];
  });
  if (rows.length === 0) L.push("Bu gün yayımlanan yazı yok.");
  else L.push(...rows.sort());
  return `${L.join("\n")}\n`;
}

export function renderPublicMonthly(r: Pick<MonthlyReport, "month" | "posts" | "verification">): string {
  const L: string[] = [`# Model Ledger aylık özet: ${r.month}`, "", NOTE, "", "## Yazılar", ""];
  if (r.posts.available) {
    const published = r.posts.value.published.reduce((s, p) => s + p.count, 0);
    L.push(`- Yayımlanan yazı dosyası: ${trNum(published)}`);
    for (const p of r.posts.value.published) L.push(`  - ${LANGUAGE_NAMES[p.language] ?? p.language}: ${trNum(p.count)}`);
  } else {
    L.push("- Yazı sayısı kaydedilmiyor.");
  }
  if (r.verification.available) {
    L.push("", "## Doğrulama", "", `- Onaylanan taslak: ${trNum(r.verification.value.approved)}`, `- Reddedilen taslak: ${trNum(r.verification.value.rejected)}`);
  }
  return `${L.join("\n")}\n`;
}

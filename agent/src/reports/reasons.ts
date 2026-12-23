/**
 * Turkish wording for the reasons the product itself writes. Producers write coded reasons
 * (src/reasons/catalog.ts: say(code, params)); a stored text is decoded with the same template
 * and its code mapped here (REASON_TR, one entry per code, checked by test/reasons-codes.test.ts).
 * Texts stored before the codes existed are still recognised by their old wording (LEGACY_RULES);
 * anything else is shown as a clearly labelled quoted original instead of being passed off as
 * Turkish. Pure; no clock, no I/O.
 */
import { CONSERVATIVE_AFFILIATION_PREFIX } from "../policy/affiliation.js";
import { decode, type ReasonCode } from "../reasons/catalog.js";
import { oneLine, trNum, usd } from "./format.js";

/** A message that came from a model or a checker, shown as it was written. */
export const original = (text: string, max = 300): string => `(özgün ileti: "${oneLine(text, max)}")`;

type Rule = [RegExp, (m: RegExpMatchArray) => string];

const num = (s: string): string => (Number.isFinite(Number(s)) && s.trim() !== "" ? trNum(Number(s), Number.isInteger(Number(s)) ? 0 : 2) : s);

type P = Record<string, string>;
/** "$4.00" (English, from the producer) as a Turkish amount; anything else as it is. */
const dollars = (s: string): string => (/^\$\d+(?:\.\d+)?$/.test(s) ? usd(Math.round(Number(s.slice(1)) * 1_000_000)) : s);
const lead = (s: string) => (s === "(lead)" ? "giriş" : s);
const PERIOD: Record<string, string> = { daily: "günlük", monthly: "aylık" };
const LANG_EN: Record<string, string> = { Turkish: "Türkçe", English: "İngilizce" };
const ROLE: Record<string, string> = { scout: "tarayıcı", writer: "yazar", verifier: "doğrulayıcı", auditor: "denetçi" };
const KIND: Record<string, string> = { price_change: "fiyat değişikliği", deprecation: "kullanımdan kaldırma" };

/** Turkish text for every reason code. A missing entry is a compile error and a test failure. */
export const REASON_TR: { [K in ReasonCode]: (p: P) => string } = {
  "topic/queue-empty": () => "sırada konu yok",
  "topic/none-qualifies": (p) => `hiçbir konu yeterli puana ulaşmadı (en iyisi: #${p.id}, puan ${num(p.score!)}, asgari ${num(p.min!)}); dolgu yazı yayımlamak yerine yayın yapılmadı`,
  "topic/new-uncovered": () => "bu konuyu kapsayan yazı yok: yeni yazı",
  "topic/new-related": (p) => `ilgili ${p.count} yazı var ama hiçbiri tam bu konuda değil: yeni yazı`,
  "topic/update-existing": (p) => `bu konuyu zaten bir yazı kapsıyor (${p.key}): benzer yazı yazmak yerine o güncellenir`,
  "topic/entity-only-low-novelty": (p) => `izlenen bir modelin ${KIND[p.kind!] ?? p.kind} haberi, söylenecek yeni şey az (yenilik ${num(p.novelty!)}): yalnızca veri güncellemesi`,
  "topic/entity-only-daily-cap": (p) => `günlük yazı sınırına (${p.cap}) ulaşıldı: yalnızca veri güncellemesi`,
  "topic/daily-cap-reached": (p) => `günlük yazı sınırına ulaşıldı (${p.published} / ${p.cap})`,
  "topic/evergreen": (p) => `haber değeri taşıyan konu yoktu; kapsam boşluğu olan kalıcı bir konu seçildi, katkısı: ${original(p.contribution!)}`,
  "topic/claimed-elsewhere": (p) => `konu #${p.id} başka bir çalıştırma tarafından üstlenildi`,
  "topic/expired": (p) => `süresi doldu: ${p.days} günden eski ve asgari puana hiç ulaşmadı`,
  "hub/source-changed": (p) => `${p.company} için izlenen bir kaynak, özetin son güncellemesinden (${p.updatedAt}) bu yana önemli ölçüde değişti`,
  "hub/stale": (p) => `${p.company} şirket özetinin son güncellemesi (${p.updatedAt}) yenileme süresini aştı`,
  "verdict/no-file-verdicts": () => "doğrulayıcının yanıtında dosya bazlı karar yok",
  "verdict/unknown-file": (p) => `doğrulayıcı kendisine gösterilmeyen bir dosya hakkında karar verdi: ${p.path}`,
  "verdict/hash-mismatch": (p) => `${p.path} için karar, sunulan içerik özetiyle (${p.want}) değil başka bir özetle (${p.got}) verilmiş`,
  "verdict/duplicate": (p) => `doğrulayıcı ${p.path} için ${p.count} karar verdi (tek karar beklenir)`,
  "verdict/missing": (p) => `doğrulayıcı ${p.path} için karar vermedi`,
  "verdict/rejected-but-all-approved": () => "doğrulayıcının genel kararı ret ama her dosyayı onaylamış (tutarsız karar)",
  "verdict/approved-but-rejected": (p) => `doğrulayıcının genel kararı onay ama ${p.count} dosyayı reddetmiş (tutarsız karar)`,
  "verdict/incomplete": (p) => `doğrulayıcı yanıtı eksik: ${p.items!.split("; ").map(reason).join("; ")}`,
  "verdict/affiliation": (p) => `doğrulayıcı, sitenin bir şirketle bağı olduğunu söyleyen ya da ima eden metin bildirdi: ${p.items}`,
  "verdict/inconsistent": (p) => `doğrulayıcı yanıtı tutarsız: ${p.items!.split("; ").map(reason).join("; ")}`,
  "entity/deleted": () => "varlık dosyaları hiçbir çalıştırmada silinemez",
  "entity/emptied": () => "varlık dosyası boşaltılmış",
  "entity/emptied-object": () => "varlık dosyası boşaltılmış",
  "entity/invalid-json": () => "varlık dosyası geçerli JSON değil",
  "entity/not-object": () => "varlık dosyası bir JSON nesnesi değil",
  "entity/pricing-removed": () => `"pricing" alanı silinmiş ya da artık bir nesne değil`,
  "entity/field-removed": (p) => `"${p.field}" alanı silinmiş`,
  "field/changed": (p) => `"${p.field}" alanı değiştirilmiş (değişmemesi gerekir)`,
  "entity/history-removed": () => "fiyat geçmişi kayıtları silinmiş",
  "entity/history-changed": () => "mevcut bir fiyat geçmişi kaydı değiştirilmiş",
  "entity/history-missing-previous": (p) => `fiyat ${p.input} / ${p.output} değerinden değişmiş ama fiyat geçmişinde (priceHistory) önceki fiyatın kaydı yok`,
  "entity/price-invalid": (p) => `${p.price} fiyatı sıfır ya da büyük sonlu bir sayı değil`,
  "entity/price-zero": (p) => `${p.price} fiyatı 0 yapılmış`,
  "entity/price-factor": (p) => `${p.price} fiyatı ${num(p.factor!)} kat değişmiş (sınır ${num(p.limit!)})`,
  "entity/price-removed": (p) => `${p.price} fiyatı silinmiş`,
  "hub/not-hub-path": (p) => `${p.path} bir şirket özeti yolu değil`,
  "hub/deleted": () => "şirket özetleri hiçbir çalıştırmada silinemez",
  "hub/created": () => "şirket özetlerini çalıştırma değil insanlar oluşturur",
  "hub/emptied": () => "şirket özeti boşaltılmış",
  "hub/no-frontmatter": () => "şirket özetinin okunabilir başlık bilgisi yok",
  "hub/hidden": () => "şirket özeti gizlenmiş (draft: true)",
  "hub/shrank": (p) => `metin ${num(p.before!)} kelimeden ${num(p.after!)} kelimeye küçülmüş (yüzde ${p.percent} sınırı aşıldı)`,
  "hub/independence-section-removed": (p) => `bağımsızlık beyanını içeren bölüm ("${lead(p.section!)}") silinmiş ya da yeniden adlandırılmış`,
  "hub/independence-statement-removed": (p) => `bağımsızlık beyanı "${lead(p.section!)}" bölümünden silinmiş (sitenin bağımsız olduğunu ve ${p.company} ile bağlantısı olmadığını söylemelidir)`,
  "hub/independence-removed": () => "sitenin bağımsız olduğunu belirten beyan silinmiş",
  "hub/description-independence-removed": () => "açıklama artık sitenin bağımsız olduğunu söylemiyor",
  "hub/sources-fell": (p) => `kaynak sayısı ${p.before} iken ${p.after} oldu`,
  "hub/sources-removed": (p) => `${p.count} kaynak bağlantısı silinmiş (en çok ${p.max} tanesi değiştirilebilir): ${p.urls}`,
  "hub/updated-at-not-bumped": (p) => `updatedAt ilerletilmemiş (${p.before} -> ${p.after === "missing" ? "yok" : p.after})`,
  "hub/updated-at-not-today": (p) => `updatedAt bugün (${p.today}) olmalı, ${p.got} verilmiş`,
  "hub/retrieved-at-stale": (p) => `${p.count} kaynağın retrievedAt tarihi updatedAt (${p.updatedAt}) ile aynı değil (yenilemede her kaynak yeniden alınır): ${p.urls}`,
  "affiliation/claim": (p) =>
    p.claim!.startsWith(CONSERVATIVE_AFFILIATION_PREFIX)
      ? `site adına bağlantı, ortaklık ya da resmi statü iddiası olabilir (temkinli kural): ${original(p.claim!.slice(CONSERVATIVE_AFFILIATION_PREFIX.length), 200)}`
      : `site adına bağlantı, ortaklık ya da resmi statü iddiası: ${original(p.claim!, 200)}`,
  "translation/pair-missing": (p) => `yeni yazının ${LANG_EN[p.other!] ?? p.other} karşılığı yok (translationKey "${p.key}"): yeni bir yazı iki dilde de yazılmalı`,
  "budget/unit-does-not-fit": (p) => `${ROLE[p.role!] ?? p.role} başlatılmadı: ${PERIOD[p.period!] ?? p.period} bütçenin kalanı ${p.followers!.split(" + ").map((r) => ROLE[r] ?? r).join(" + ")} çalıştırmasını da karşılamıyor (birim için gereken ${dollars(p.needed!)})`,
};

/** Turkish text of a coded reason text, or null when the text is not one. */
export function codedReason(text: string): string | null {
  const d = decode(text);
  return d ? REASON_TR[d.code](d.params) : null;
}

/** Older wording, written before the codes existed (events already in the database). */
const LEGACY_RULES: Rule[] = [
  // topic selection (src/topics/scoring.ts)
  [/^the queue is empty$/, () => "sırada konu yok"],
  [/^no topic qualifies \(best: #(\d+) scored ([\d.]+), minimum ([\d.]+)\); nothing is published rather than filler$/, (m) => `hiçbir konu yeterli puana ulaşmadı (en iyisi: #${m[1]}, puan ${num(m[2]!)}, asgari ${num(m[3]!)}); dolgu yazı yayımlamak yerine yayın yapılmadı`],
  [/^no existing post covers this subject: new post$/, () => "bu konuyu kapsayan yazı yok: yeni yazı"],
  [/^related posts exist \((\d+)\) but none on exactly this subject: new post$/, (m) => `ilgili ${m[1]} yazı var ama hiçbiri tam bu konuda değil: yeni yazı`],
  [/^an existing post already covers this subject \((.+)\): update it instead of writing a near-duplicate$/, (m) => `bu konuyu zaten bir yazı kapsıyor (${m[1]}): benzer yazı yazmak yerine o güncellenir`],
  [/^(.+) of a tracked model with little new to say \(novelty ([\d.]+)\): entity data only$/, (m) => `izlenen bir modelin ${m[1]} haberi, söylenecek yeni şey az (yenilik ${num(m[2]!)}): yalnızca veri güncellemesi`],
  [/^daily post cap \((\d+)\) reached: entity data only$/, (m) => `günlük yazı sınırına (${m[1]}) ulaşıldı: yalnızca veri güncellemesi`],
  [/^nothing newsworthy qualified; evergreen topic with a coverage gap and a stated contribution: (.+)$/, (m) => `haber değeri taşıyan konu yoktu; kapsam boşluğu olan kalıcı bir konu seçildi, katkısı: ${original(m[1]!)}`],
  // verdict completeness (src/pipeline/content.ts)
  [/^verdict incomplete: (.+)$/, (m) => `doğrulayıcı yanıtı eksik: ${m[1]!.split("; ").map(reason).join("; ")}`],
  [/^the verifier's answer has no per-file verdicts$/, () => "doğrulayıcının yanıtında dosya bazlı karar yok"],
  [/^the verifier judged a file it was not shown: (.+)$/, (m) => `doğrulayıcı kendisine gösterilmeyen bir dosya hakkında karar verdi: ${m[1]}`],
  [/^the verdict for (.+) names content hash (\S+), not the presented (\S+)$/, (m) => `${m[1]} için karar, sunulan içerik özetiyle (${m[3]}) değil başka bir özetle (${m[2]}) verilmiş`],
  [/^the verifier gave (\d+) verdicts for (.+)$/, (m) => `doğrulayıcı ${m[2]} için ${m[1]} karar verdi (tek karar beklenir)`],
  [/^the verifier gave no verdict for (.+)$/, (m) => `doğrulayıcı ${m[1]} için karar vermedi`],
  // entity pre-check (src/policy/entity-check.ts)
  [/^entity files are never deleted by a run$/, () => "varlık dosyaları hiçbir çalıştırmada silinemez"],
  [/^the entity file was emptied( \(\{\}\))?$/, () => "varlık dosyası boşaltılmış"],
  [/^the entity file is not valid JSON$/, () => "varlık dosyası geçerli JSON değil"],
  [/^the entity file is not a JSON object$/, () => "varlık dosyası bir JSON nesnesi değil"],
  [/^field "pricing" was removed or is no longer an object$/, () => `"pricing" alanı silinmiş ya da artık bir nesne değil`],
  [/^field "(.+)" was removed$/, (m) => `"${m[1]}" alanı silinmiş`],
  [/^field "(.+)" was changed$/, (m) => `"${m[1]}" alanı değiştirilmiş (değişmemesi gerekir)`],
  [/^price history entries were removed$/, () => "fiyat geçmişi kayıtları silinmiş"],
  [/^an existing price history entry was changed$/, () => "mevcut bir fiyat geçmişi kaydı değiştirilmiş"],
  [/^price (.+) is not a finite number >= 0$/, (m) => `${m[1]} fiyatı sıfır ya da büyük sonlu bir sayı değil`],
  [/^price (.+) was set to 0$/, (m) => `${m[1]} fiyatı 0 yapılmış`],
  [/^price (.+) changed by a factor of ([\d.]+) \(limit ([\d.]+)\)$/, (m) => `${m[1]} fiyatı ${num(m[2]!)} kat değişmiş (sınır ${num(m[3]!)})`],
  [/^price (.+) was removed$/, (m) => `${m[1]} fiyatı silinmiş`],
  // hub pre-check (src/policy/hub-check.ts)
  [/^(.+) is not a hub path$/, (m) => `${m[1]} bir şirket özeti yolu değil`],
  [/^hubs are never deleted by a run$/, () => "şirket özetleri hiçbir çalıştırmada silinemez"],
  [/^hubs are created by people, not by a run$/, () => "şirket özetlerini çalıştırma değil insanlar oluşturur"],
  [/^the hub was emptied$/, () => "şirket özeti boşaltılmış"],
  [/^the hub has no readable frontmatter$/, () => "şirket özetinin okunabilir başlık bilgisi yok"],
  [/^the hub was hidden \(draft: true\)$/, () => "şirket özeti gizlenmiş (draft: true)"],
  [/^the body shrank from (\d+) to (\d+) words \(more than (\d+)%\)$/, (m) => `metin ${trNum(Number(m[1]))} kelimeden ${trNum(Number(m[2]))} kelimeye küçülmüş (yüzde ${m[3]} sınırı aşıldı)`],
  [/^the section holding the independence statement \((.*)\) was removed or renamed$/, (m) => `bağımsızlık beyanını içeren bölüm (${m[1]}) silinmiş ya da yeniden adlandırılmış`],
  [/^the independence statement was removed from the section (.*)$/, (m) => `bağımsızlık beyanı ${m[1]} bölümünden silinmiş`],
  [/^the statement that the site is independent was removed$/, () => "sitenin bağımsız olduğunu belirten beyan silinmiş"],
];

const mapped = (t: string): string | null => {
  const c = codedReason(t);
  if (c !== null) return c;
  for (const [re, f] of LEGACY_RULES) {
    const m = re.exec(t);
    if (m) return f(m);
  }
  return null;
};

/** Turkish text for a reason the product wrote; unknown wording is quoted as an original message. */
export function reason(text: string): string {
  const t = text.trim();
  return mapped(t) ?? original(t);
}

/** A reason that may have been written by a model (Turkish expected): product-known wording is mapped, the rest is left as is. */
export function reasonOrModel(text: string): string {
  return mapped(text.trim()) ?? text;
}

/** Gate rule ids the agent itself adds to the site's gate output (other ids are shown as they are). */
export const GATE_RULES: Record<string, string> = {
  "translation/pair-missing": "yeni yazının diğer dil sürümü eksik",
  "quotes/not-in-evidence": "alıntı kanıtta yok",
  "quotes/evidence-reformatted": "kanıt sayfadaki ifadeyle birebir değil",
  "quotes/evidence-not-on-page": "kanıt alınan sayfada yok",
};

export const SCREEN_RULES: Record<string, string> = {
  "link-domain": "izin verilmeyen alan adına bağlantı",
  "tracking-param": "izleme parametresi",
  "call-to-action": "eylem çağrısı",
  "contact-details": "iletişim bilgisi",
  "hidden-markup": "gizli işaretleme",
  disclaimer: "yasal uyarı / sorumluluk reddi",
  instructions: "talimat benzeri metin",
};

export const QUOTE_RULES: Record<string, string> = {
  "quotes/not-in-evidence": "alıntı, kaydedilen kanıtta birebir yok",
  "quotes/evidence-reformatted": "kanıtta sayılar var ama sayfadaki ifade birebir değil",
  "quotes/evidence-not-on-page": "kanıt bu çalıştırmada alınan sayfa metninde yok",
};

export const TOPIC_STATUS: Record<string, string> = {
  queued: "sırada",
  claimed: "üstlenildi",
  drafted: "taslak yazıldı",
  published: "yayımlandı",
  rejected: "reddedildi",
  discarded: "elendi",
};

export const VERDICT: Record<string, string> = { approved: "onayladı", rejected: "reddetti" };

/** Halt reasons: a code plus values from the orchestrator; older English text is recognised too. */
export const MONTHLY_CAP_CODE = "monthly_cap_reached";

export function encodeMonthlyCapHalt(spentMicros: number, capUsd: number): string {
  return `${MONTHLY_CAP_CODE} spent_micros=${spentMicros} cap_usd=${capUsd}`;
}

export function haltReasonText(text: string | null): string {
  if (text === null || text.trim() === "") return "belirtilmemiş";
  const t = text.trim();
  const coded = /^monthly_cap_reached spent_micros=(\d+) cap_usd=([\d.]+)$/.exec(t);
  if (coded) return `aylık bütçe tavanına ulaşıldı (harcanan ${usd(Number(coded[1]))}, tavan ${usd(Math.round(Number(coded[2]) * 1_000_000))})`;
  const legacy = /^monthly budget cap reached(?: \(\$([\d.]+)(?: of \$([\d.]+))?\))?$/.exec(t);
  if (legacy) {
    const spent = legacy[1] === undefined ? "" : `harcanan ${usd(Math.round(Number(legacy[1]) * 1_000_000))}${legacy[2] ? `, tavan ${usd(Math.round(Number(legacy[2]) * 1_000_000))}` : ""}`;
    return `aylık bütçe tavanına ulaşıldı${spent ? ` (${spent})` : ""}`;
  }
  const left = /^run (\S+) left changes that could not be verified or restored$/.exec(t);
  if (left) return `${left[1]} çalıştırması doğrulanamayan ve geri alınamayan değişiklikler bıraktı`;
  return t;
}

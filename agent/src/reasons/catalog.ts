/**
 * Stable reason codes for the reasons the product itself writes (topic selection, verdict
 * completeness, entity and hub pre-checks, affiliation findings, gate rules the agent adds,
 * budget refusals). Each code has one English template; producers call say(code, params) and
 * get the English text that goes to the audit log, the run record and the models. The Turkish
 * reports decode a stored text back to its code and parameters with the SAME template
 * (decode()), and map the code to Turkish (src/reports/reasons.ts, REASON_TR, which must have
 * an entry for every code: test/reasons-codes.test.ts fails otherwise).
 *
 * Because the English text and the decoder come from one template, rewording a reason here
 * cannot silently break the Turkish report; a producer that writes free text instead of
 * calling say() is caught by the same test (its output does not decode).
 *
 * Placeholders are {name}; a value must not contain the literal text that follows its
 * placeholder in the template (paths, numbers and quoted claims do not).
 */

export const REASON_EN = {
  // topic selection (src/topics/scoring.ts)
  "topic/queue-empty": "the queue is empty",
  "topic/none-qualifies": "no topic qualifies (best: #{id} scored {score}, minimum {min}); nothing is published rather than filler",
  "topic/new-uncovered": "no existing post covers this subject: new post",
  "topic/new-related": "related posts exist ({count}) but none on exactly this subject: new post",
  "topic/update-existing": "an existing post already covers this subject ({key}): update it instead of writing a near-duplicate",
  "topic/entity-only-low-novelty": "{kind} of a tracked model with little new to say (novelty {novelty}): entity data only",
  "topic/entity-only-daily-cap": "daily post cap ({cap}) reached: entity data only",
  "topic/daily-cap-reached": "daily post cap reached ({published} of {cap})",
  "topic/evergreen": "nothing newsworthy qualified; evergreen topic with a coverage gap and a stated contribution: {contribution}",
  "topic/claimed-elsewhere": "topic {id} was claimed elsewhere",
  "topic/expired": "expired: older than {days} days and never reached the minimum score",
  // hub refresh selection (src/pipeline/content.ts)
  "hub/source-changed": "a tracked source for {company} changed materially since the hub's updatedAt ({updatedAt})",
  "hub/stale": "the {company} hub's updatedAt ({updatedAt}) is older than the refresh age",
  // verdict completeness and consistency (src/pipeline/content.ts)
  "verdict/no-file-verdicts": "the verifier's answer has no per-file verdicts",
  "verdict/unknown-file": "the verifier judged a file it was not shown: {path}",
  "verdict/hash-mismatch": "the verdict for {path} names content hash {got}, not the presented {want}",
  "verdict/duplicate": "the verifier gave {count} verdicts for {path}",
  "verdict/missing": "the verifier gave no verdict for {path}",
  "verdict/rejected-but-all-approved": "the verifier's overall verdict is rejected but it approved every file (inconsistent verdict)",
  "verdict/approved-but-rejected": "the verifier's overall verdict is approved but it rejected {count} file(s) (inconsistent verdict)",
  "verdict/incomplete": "verdict incomplete: {items}",
  "verdict/affiliation": "the verifier reports text that states or implies a relationship between the site and a covered company: {items}",
  "verdict/inconsistent": "verdict inconsistent: {items}",
  // entity pre-check (src/policy/entity-check.ts)
  "entity/deleted": "entity files are never deleted by a run",
  "entity/emptied": "the entity file was emptied",
  "entity/emptied-object": "the entity file was emptied ({})",
  "entity/invalid-json": "the entity file is not valid JSON",
  "entity/not-object": "the entity file is not a JSON object",
  "entity/pricing-removed": 'field "pricing" was removed or is no longer an object',
  "entity/field-removed": 'field "{field}" was removed',
  "field/changed": 'field "{field}" was changed',
  "entity/history-removed": "price history entries were removed",
  "entity/history-changed": "an existing price history entry was changed",
  "entity/history-missing-previous": "the price changed from {input} / {output} but priceHistory has no entry with the previous price (add it, with its date and source, before the new price's entry)",
  "entity/price-invalid": "price {price} is not a finite number >= 0",
  "entity/price-zero": "price {price} was set to 0",
  "entity/price-factor": "price {price} changed by a factor of {factor} (limit {limit})",
  "entity/price-removed": "price {price} was removed",
  // hub pre-check (src/policy/hub-check.ts)
  "hub/not-hub-path": "{path} is not a hub path",
  "hub/deleted": "hubs are never deleted by a run",
  "hub/created": "hubs are created by people, not by a run",
  "hub/emptied": "the hub was emptied",
  "hub/no-frontmatter": "the hub has no readable frontmatter",
  "hub/hidden": "the hub was hidden (draft: true)",
  "hub/shrank": "the body shrank from {before} to {after} words (more than {percent}%)",
  "hub/independence-section-removed": 'the section holding the independence statement ("{section}") was removed or renamed',
  "hub/independence-statement-removed": 'the independence statement was removed from the section "{section}" (it must say the site is independent and not affiliated with {company})',
  "hub/independence-removed": "the statement that the site is independent was removed",
  "hub/description-independence-removed": "the description no longer says the site is independent",
  "hub/sources-fell": "sources fell from {before} to {after}",
  "hub/sources-removed": "{count} source URL(s) were removed (at most {max} may be replaced): {urls}",
  "hub/updated-at-not-bumped": "updatedAt was not bumped ({before} -> {after})",
  "hub/updated-at-not-today": "updatedAt must be today ({today}), got {got}",
  "hub/retrieved-at-stale": "{count} source(s) have a retrievedAt different from updatedAt {updatedAt} (every source is re-fetched in a refresh): {urls}",
  // affiliation (src/policy/affiliation.ts via hub-check and the screen)
  "affiliation/claim": 'claims affiliation or official status: "{claim}"',
  // gate rules the agent adds to the site's gate output (src/pipeline/content.ts)
  "translation/pair-missing": 'this new post has no {other} counterpart with translationKey "{key}": both languages are required for a new post',
  // budget (src/orchestrator.ts)
  "budget/unit-does-not-fit": "{role} refused: the {period} budget left cannot also cover {followers} ({needed} needed for the unit)",
} as const;

export type ReasonCode = keyof typeof REASON_EN;
export type ReasonParams = Record<string, string | number>;

const PLACEHOLDER = /\{([a-z][A-Za-z]*)\}/g;

/** The placeholder names of a template, in order. */
export function placeholders(code: ReasonCode): string[] {
  return [...REASON_EN[code].matchAll(PLACEHOLDER)].map((m) => m[1]!);
}

/** The English text of a coded reason (what producers store and show to models). */
export function say(code: ReasonCode, params: ReasonParams = {}): string {
  return REASON_EN[code].replace(PLACEHOLDER, (_, name: string) => {
    if (!(name in params)) throw new Error(`reason ${code}: missing parameter ${name}`);
    return String(params[name]);
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DECODERS: Array<{ code: ReasonCode; re: RegExp; names: string[] }> = (Object.keys(REASON_EN) as ReasonCode[]).map((code) => {
  const t = REASON_EN[code];
  const names: string[] = [];
  let src = "";
  let last = 0;
  for (const m of t.matchAll(PLACEHOLDER)) {
    src += escapeRe(t.slice(last, m.index)) + "([\\s\\S]*?)";
    names.push(m[1]!);
    last = m.index! + m[0].length;
  }
  src += escapeRe(t.slice(last));
  return { code, re: new RegExp(`^${src}$`), names };
});
// Most specific first: templates with more literal text win over generic ones ("{path} is not a hub path").
DECODERS.sort((a, b) => REASON_EN[b.code].replace(PLACEHOLDER, "").length - REASON_EN[a.code].replace(PLACEHOLDER, "").length);

/** The code and parameters of a text written by say(), or null for any other text. */
export function decode(text: string): { code: ReasonCode; params: Record<string, string> } | null {
  const t = text.trim();
  for (const d of DECODERS) {
    const m = d.re.exec(t);
    if (m) return { code: d.code, params: Object.fromEntries(d.names.map((n, i) => [n, m[i + 1]!])) };
  }
  return null;
}

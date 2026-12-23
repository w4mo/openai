import type { PostCtx, QualityIssue, World } from "../types";

/**
 * Rule family 11: hidden text. The same rule as the agent's injection screen
 * (agent/src/policy/text-normalise.ts), here in the gate that blocks the build:
 *
 *  - invisible characters, by Unicode property rather than a hand list: every
 *    Default_Ignorable_Code_Point (soft hyphen, combining grapheme joiner, zero-width space
 *    and joiners, word joiner, invisible operators, variation selectors, tag characters
 *    U+E0000-E0FFF, BOM, Hangul fillers ...) and every Bidi_Control. They render as nothing
 *    (or reorder text) but a model reading the page sees them, and they split keywords so
 *    deterministic checks miss them. Checked in the source and in the decoded text (a
 *    character reference such as `&shy;` or `&#x200B;` decodes to one);
 *  - homoglyphs: a word that mixes Latin letters with Cyrillic or Greek ones ("оfficial"
 *    with a Cyrillic о) reads as the Latin word to a person and a model but not to a check.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;

function invisibleIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(INVISIBLE)) {
    out.add(`U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
    if (out.size >= 5) break;
  }
  return [...out];
}

function mixedScriptWords(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.replace(INVISIBLE, "").normalize("NFKC").matchAll(/[\p{L}\p{M}]+/gu)) {
    const w = m[0];
    if (/\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w)) out.add(w);
    if (out.size >= 5) break;
  }
  return [...out];
}

const HINT_INVISIBLE =
  "Delete the invisible characters (retype the words around them). Text on this site is plain: no zero-width, soft-hyphen, joiner, tag, variation-selector or direction-control characters, written or as character references.";
const HINT_MIXED = "Retype the word in Latin letters. A word must not mix Latin with Cyrillic or Greek look-alike letters.";

/** Every string value of an object (frontmatter or entity data), with its dotted field path. */
function strings(v: unknown, field: string, out: Array<{ field: string; text: string }> = [], depth = 0): Array<{ field: string; text: string }> {
  if (depth > 8) return out;
  if (typeof v === "string") out.push({ field, text: v });
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, field ? `${field}.${i}` : String(i), out, depth + 1));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) strings(x, field ? `${field}.${k}` : k, out, depth + 1);
  return out;
}

const NOT_TEXT = new Set(["body", "filePath", "slug", "lang", "wordCount", "readingTimeMinutes", "componentsUsed", "bodyLineOffset"]);

export function hiddenTextRules({ post, a, report }: PostCtx): void {
  // Body source, line by line (file line = body line + offset).
  post.body.split("\n").forEach((line, i) => {
    const found = invisibleIn(line);
    if (found.length) {
      report({ ruleId: "content/hidden-characters", severity: "error", line: i + 1 + post.bodyLineOffset, field: "body", message: `invisible or direction-control characters in the body (${found.join(", ")})`, hint: HINT_INVISIBLE });
    }
    const mixed = mixedScriptWords(line);
    if (mixed.length) {
      report({ ruleId: "content/hidden-characters", severity: "error", line: i + 1 + post.bodyLineOffset, field: "body", message: `words mixing Latin with Cyrillic or Greek letters: ${mixed.map((w) => `"${w}"`).join(", ")}`, hint: HINT_MIXED });
    }
  });
  // Decoded body text (character references resolved by the Markdown parser).
  for (const b of a.blocks) {
    const found = invisibleIn(b.text);
    if (found.length && !invisibleIn(post.body).length) {
      report({ ruleId: "content/hidden-characters", severity: "error", line: b.line || undefined, field: "body", message: `a character reference in the body decodes to an invisible character (${found.join(", ")})`, hint: HINT_INVISIBLE });
      break;
    }
  }
  // Frontmatter strings (YAML escapes already decoded).
  const fm = Object.fromEntries(Object.entries(post).filter(([k]) => !NOT_TEXT.has(k)));
  for (const { field, text } of strings(fm, "")) {
    const found = invisibleIn(text);
    const mixed = mixedScriptWords(text);
    if (found.length) report({ ruleId: "content/hidden-characters", severity: "error", field, message: `invisible or direction-control characters in \`${field}\` (${found.join(", ")})`, hint: HINT_INVISIBLE });
    if (mixed.length) report({ ruleId: "content/hidden-characters", severity: "error", field, message: `words mixing Latin with Cyrillic or Greek letters in \`${field}\`: ${mixed.map((w) => `"${w}"`).join(", ")}`, hint: HINT_MIXED });
  }
}

/** Every entity data file the gate loads (models, companies, topics, comparisons) with its display path. */
export function entityFiles(world: World): Array<{ file: string; item: unknown }> {
  return [
    ...world.models.map((m) => ({ file: world.fileOfModel(m.id), item: m as unknown })),
    ...world.companies.map((c) => ({ file: world.fileOfCompany(c.id), item: c as unknown })),
    ...world.topics.map((t) => ({ file: world.fileOfTopic(t.slug), item: t as unknown })),
    ...world.comparisons.map((c) => ({ file: world.fileOfComparison(c.id), item: c as unknown })),
  ];
}

/** Every string value of an entity file, with its dotted field path. */
export const entityStrings = (item: unknown) => strings(item, "");

/** The same rule on entity data (models, companies, topics, comparisons). */
export function hiddenEntityRules(world: World, emit: (issue: QualityIssue) => void): void {
  for (const { file, item } of entityFiles(world)) {
    for (const { field, text } of strings(item, "")) {
      const found = invisibleIn(text);
      const mixed = mixedScriptWords(text);
      if (found.length) emit({ ruleId: "content/hidden-characters", severity: "error", file, field, message: `invisible or direction-control characters in \`${field}\` (${found.join(", ")})`, hint: HINT_INVISIBLE });
      if (mixed.length) emit({ ruleId: "content/hidden-characters", severity: "error", file, field, message: `words mixing Latin with Cyrillic or Greek letters in \`${field}\`: ${mixed.map((w) => `"${w}"`).join(", ")}`, hint: HINT_MIXED });
    }
  }
}

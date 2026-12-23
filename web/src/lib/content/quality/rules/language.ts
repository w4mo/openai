import type { Lang } from "../../langs";
import type { Post } from "../../repository";
import type { BodyAnalysis } from "../analyze";
import { DATA, extractMoney, extractScaledNumbers, words } from "../text";
import type { PostCtx, QualityIssue, World } from "../types";

const EN_SET = new Set(DATA.en.functionWords);
const TR_SET = new Set(DATA.tr.functionWords);
const BOTH = new Set([...EN_SET].filter((w) => TR_SET.has(w)));
const TR_LETTERS = /[çğıöşüÇĞİÖŞÜ]/gu;

export interface LangScore {
  tokens: number;
  en: number;
  tr: number;
  trLetters: number;
}

/** Share of function words of each language in a text (cheap language guess). */
export function scoreLanguage(text: string): LangScore {
  const toks = words(text.toLowerCase().replace(/i̇/g, "i"));
  let en = 0;
  let tr = 0;
  for (const t of toks) {
    if (BOTH.has(t)) continue;
    if (EN_SET.has(t)) en++;
    else if (TR_SET.has(t)) tr++;
  }
  return { tokens: toks.length, en, tr, trLetters: (text.match(TR_LETTERS) ?? []).length };
}

/** Problem description if a body is clearly not in `lang`; null if fine. */
export function bodyLanguageProblem(text: string, lang: Lang, minForeign: number, dominance: number): string | null {
  const s = scoreLanguage(text);
  if (s.tokens < 40) return null;
  const enShare = s.en / s.tokens;
  const trShare = s.tr / s.tokens;
  const [own, foreign, foreignName] = lang === "en" ? [enShare, trShare, "Turkish"] : [trShare, enShare, "English"];
  if (foreign >= minForeign && foreign > own * dominance) {
    return `reads as ${foreignName} (${(foreign * 100).toFixed(0)}% ${foreignName} function words vs ${(own * 100).toFixed(0)}% ${lang === "en" ? "English" : "Turkish"})`;
  }
  return null;
}

/** Problem description if a short field (title, description, summary item) is in the wrong language; null if fine. */
export function fieldLanguageProblem(text: string, lang: Lang): string | null {
  const s = scoreLanguage(text);
  if (lang === "en") {
    if (s.tr >= 2 && s.tr > s.en) return "contains Turkish function words and few English ones";
    if (s.trLetters >= 2 && s.tr >= 1 && s.tr >= s.en) return "contains Turkish letters and words";
  } else if (s.trLetters === 0 && s.en >= 2 && s.en > s.tr) {
    return "has English function words and no Turkish letters";
  }
  return null;
}

/** Rule family 6a: language integrity of one post. */
export function languageRules({ post, a, cfg, report }: PostCtx): void {
  const l = cfg.language;
  const problem = bodyLanguageProblem(a.proseText, post.lang, l.minForeignShare, l.dominanceFactor);
  if (problem) {
    report({
      ruleId: "language/body-mismatch",
      severity: "error",
      field: "body",
      message: `post is declared \`${post.lang}\` but its body ${problem}`,
      hint: `Write the whole body in ${post.lang === "en" ? "English" : "Turkish"}. A translation must be a real translation, not a copy of the other language's text; check the file is in posts/${post.lang}/ and lang is correct.`,
    });
  }
  const fields: [string, string][] = [
    ["title", post.title],
    ["description", post.description],
    ...post.summary.map((s, i): [string, string] => [`summary.${i}`, s]),
  ];
  if (post.seoTitle) fields.push(["seoTitle", post.seoTitle]);
  for (const [field, text] of fields) {
    const p = fieldLanguageProblem(text, post.lang);
    if (p) {
      report({
        ruleId: "language/field-mismatch",
        severity: "error",
        field,
        message: `${field} of a \`${post.lang}\` post ${p}: "${text.slice(0, 80)}"`,
        hint: `Write ${field} in ${post.lang === "en" ? "English" : "Turkish"}.`,
      });
    }
  }
}

/* ----------------------------- translation pairs ---------------------------- */

const sameSet = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v) => y.includes(v));
const fmtList = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "(none)");

/** Numbers (language-neutral) in all tables of a post. */
export function tableNumbers(a: BodyAnalysis): Map<number, number> {
  const counts = new Map<number, number>();
  for (const t of a.tables) {
    for (const cell of t.rows.flat()) for (const n of extractScaledNumbers(cell)) counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return counts;
}

/** Currency amounts in the prose of a post (paragraphs, list items, headings, callouts; not tables), as a set. */
export function proseMoney(a: BodyAnalysis): Set<number> {
  const out = new Set<number>();
  for (const b of a.blocks) {
    if (b.kind === "tableRow") continue;
    for (const m of extractMoney(b.text)) out.add(Number(m.value.toFixed(6)));
  }
  return out;
}

/** Rule family 6b: the en and tr version of one translationKey must state the same facts. */
export function translationRules(world: World, emit: (issue: QualityIssue) => void): void {
  const byKey = new Map<string, { en?: Post; tr?: Post }>();
  for (const p of world.posts) {
    const e = byKey.get(p.translationKey) ?? {};
    e[p.lang] = p;
    byKey.set(p.translationKey, e);
  }
  for (const [key, { en, tr }] of byKey) {
    if (!en || !tr) continue;
    const enFile = world.fileOfPost(en);
    const trFile = world.fileOfPost(tr);
    const out = (ruleId: string, severity: "error" | "warning", message: string, hint: string, field?: string) =>
      emit({ ruleId, severity, file: trFile, field, message: `translation pair \`${key}\`: ${message} (en: ${enFile})`, hint, related: [enFile] });

    if (en.type !== tr.type) out("translation/type-mismatch", "error", `type differs: en \`${en.type}\`, tr \`${tr.type}\``, "Both versions must have the same `type`.", "type");
    if (!sameSet(en.companies, tr.companies)) out("translation/companies-mismatch", "error", `companies differ: en [${fmtList(en.companies)}], tr [${fmtList(tr.companies)}]`, "Make `companies` identical in both files.", "companies");
    if (!sameSet(en.models, tr.models)) out("translation/models-mismatch", "error", `models differ: en [${fmtList(en.models)}], tr [${fmtList(tr.models)}]`, "Make `models` identical in both files.", "models");
    if (!sameSet(en.topics, tr.topics)) out("translation/topics-mismatch", "warning", `topics differ: en [${fmtList(en.topics)}], tr [${fmtList(tr.topics)}]`, "Use the same topics in both files.", "topics");

    const enUrls = en.sources.map((s) => s.url);
    const trUrls = tr.sources.map((s) => s.url);
    if (!sameSet(enUrls, trUrls)) {
      const missing = enUrls.filter((u) => !trUrls.includes(u));
      const extra = trUrls.filter((u) => !enUrls.includes(u));
      out(
        "translation/sources-mismatch",
        "error",
        `source URLs differ (missing in tr: ${fmtList(missing)}; only in tr: ${fmtList(extra)})`,
        "Both versions must cite exactly the same sources. Copy the `sources` block from the English file.",
        "sources",
      );
    }

    const ea = world.analysis(en);
    const ta = world.analysis(tr);
    const en2 = tableNumbers(ea);
    const tr2 = tableNumbers(ta);
    const onlyEn = [...en2.keys()].filter((n) => !tr2.has(n));
    const onlyTr = [...tr2.keys()].filter((n) => !en2.has(n));
    if (onlyEn.length || onlyTr.length) {
      out(
        "translation/table-numbers-mismatch",
        "error",
        `numbers in tables differ: only in en [${onlyEn.slice(0, 12).join(", ")}], only in tr [${onlyTr.slice(0, 12).join(", ")}]`,
        "The Turkish version must state the same facts. Compare the tables cell by cell and correct the one that deviates from the sources (Turkish uses a decimal comma: 0,10 equals 0.10).",
        "body",
      );
    }

    // Prose amounts too: a worked example or a quoted rate must give the Turkish reader the same figure.
    const mEn = proseMoney(ea);
    const mTr = proseMoney(ta);
    const moneyOnlyEn = [...mEn].filter((n) => !mTr.has(n));
    const moneyOnlyTr = [...mTr].filter((n) => !mEn.has(n));
    if (moneyOnlyEn.length || moneyOnlyTr.length) {
      out(
        "translation/prose-money-mismatch",
        "error",
        `currency amounts in the text differ: only in en [${moneyOnlyEn.slice(0, 12).join(", ")}], only in tr [${moneyOnlyTr.slice(0, 12).join(", ")}]`,
        "Both versions must state the same amounts. Find the sentence with the differing figure and correct the one that deviates from the sources (Turkish writes 0,10 $ for $0.10; both are the same amount).",
        "body",
      );
    }

    const hEn = ea.headings.filter((h) => h.depth === 2).length;
    const hTr = ta.headings.filter((h) => h.depth === 2).length;
    const tol = Math.max(world.config.language.sectionTolerance.min, Math.round(world.config.language.sectionTolerance.fraction * Math.max(hEn, hTr)));
    if (Math.abs(hEn - hTr) > tol) {
      out("translation/section-count", "warning", `section count differs: en ${hEn}, tr ${hTr} (tolerance ${tol})`, "Translate every section; do not drop or add sections in one language.", "body");
    }
  }
}

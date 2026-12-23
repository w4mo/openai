import { DATA, has, lower, matchAll, patternRe, splitSentences } from "../text";
import type { PostCtx } from "../types";

/** Spans of text inside quotation marks. */
function quotedSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const re = /"[^"\n]{3,}"|“[^”\n]{3,}”|«[^»\n]{3,}»|„[^“”\n]{3,}[“”]/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) spans.push([m.index, m.index + m[0].length]);
  return spans;
}
const inSpans = (spans: [number, number][], i: number) => spans.some(([s, e]) => i >= s && i < e);

/** Rule family 4: claims the site promised not to make. */
export function claimRules({ post, a, report }: PostCtx): void {
  const data = DATA[post.lang];
  const sup = patternRe(`sup-${post.lang}`, data.superlatives);
  const supOk = patternRe(`supok-${post.lang}`, data.superlativeExempt);
  const attr = patternRe(`attr-${post.lang}`, data.attribution);
  const verdict = patternRe(`verdict-${post.lang}`, data.verdict);
  const verdictNo = patternRe(`verdictno-${post.lang}`, data.verdictNegation);
  const first = patternRe(`first-${post.lang}`, data.firstPerson);

  for (const b of a.blocks) {
    if (b.inQuote) continue; // a block quotation is the source's voice, not ours
    for (const s of splitSentences(b.text)) {
      const text = lower(s.text, post.lang);
      const spans = quotedSpans(s.text);

      for (const hit of matchAll(first, text)) {
        if (inSpans(spans, hit.index)) continue;
        report({
          ruleId: "claims/first-person-experience",
          severity: "error",
          line: b.line,
          field: "body",
          message: `first-person experience claim ("${hit.text}"): "${s.text.trim().slice(0, 110)}". An AI-written post cannot truthfully say it tested or used anything`,
          hint: "Rewrite as what the source says (\"According to <vendor>'s page ...\", \"The pricing page lists ...\"). Remove any claim of hands-on testing; the site's Methodology promises none.",
        });
        break;
      }

      if (post.type === "comparison") {
        const vs = matchAll(verdict, text).filter((h) => !inSpans(spans, h.index));
        if (vs.length > 0 && !has(verdictNo, text)) {
          report({
            ruleId: "claims/winner-verdict",
            severity: "error",
            line: b.line,
            field: "body",
            message: `verdict language in a comparison ("${vs[0]!.text}"): "${s.text.trim().slice(0, 110)}". Comparisons on this site declare no winners`,
            hint: "State differences as facts per attribute (price, context window, release date) and let the reader decide. Remove 'winner', 'wins', 'better choice'. Say which option is cheaper or larger, never which is better.",
          });
        }
      }

      const hits = matchAll(sup, text).filter((h) => !inSpans(spans, h.index) && !matchAll(supOk, text).some((e) => h.index >= e.index && h.index < e.index + e.text.length));
      if (hits.length > 0 && !b.hasCitation && !has(attr, text)) {
        report({
          ruleId: "claims/unsupported-superlative",
          severity: "warning",
          line: b.line,
          field: "body",
          message: `quality/benchmark superlative ("${hits[0]!.text}") with no citation in the same paragraph: "${s.text.trim().slice(0, 110)}"`,
          hint: "Methodology: no benchmark claim without its primary source. Link the benchmark or vendor page in this paragraph and attribute the claim (\"<Vendor> describes it as ...\"), quote it, or delete the claim.",
        });
      }
    }
  }
}

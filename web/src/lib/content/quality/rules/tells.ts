import { DATA, compilePatterns, has, lower, matchAll, patternRe } from "../text";
import type { PostCtx } from "../types";

const EMOJI = /[☀-➿⭐⬆✅❌\u{1F000}-\u{1FAFF}]/u;

/** Rule family 5: AI-writing tells and filler. Individual hits are warnings; high density is an error. */
export function tellRules({ post, a, cfg, report }: PostCtx): void {
  const data = DATA[post.lang];
  const t = cfg.tells;
  let count = 0;
  const hit = (line: number, ruleId: string, message: string, hint: string) => {
    count++;
    report({ ruleId, severity: "warning", line, field: "body", message, hint });
  };

  // One compiled regex per phrase so each hit can be labelled and anchored.
  const compiled = data.tells.map((tp) => ({ tp, re: compilePatterns([tp.pattern]) }));
  const rhetorical = patternRe(`rh-${post.lang}`, data.rhetoricalHeadings);

  for (const b of a.blocks) {
    if (b.inQuote) continue;
    const text = lower(b.text, post.lang);

    for (const { tp, re } of compiled) {
      for (const m of matchAll(re, text)) {
        if (tp.anchor === "start") {
          const before = text.slice(0, m.index).replace(/[\s*_"“(]+$/u, "");
          if (before !== "" && !/[.!?:]$/.test(before)) continue;
        }
        hit(
          b.line,
          "tells/phrase",
          `stock phrase: ${tp.label} ("${b.text.slice(Math.max(0, m.index - 10), m.index + m.text.length + 20).trim()}")`,
          "Delete the filler or say the concrete thing directly: lead with the finding, drop 'worth noting' and closers that restate the post.",
        );
      }
    }

    if (b.kind === "heading" && /\?\s*$/.test(b.text) && has(rhetorical, text)) {
      hit(
        b.line,
        "tells/rhetorical-heading",
        `rhetorical question heading: "${b.text}"`,
        "Rename the heading to the topic it covers (a noun phrase), or to a real question a reader would search for, such as 'What is a token?'.",
      );
    }

    if (EMOJI.test(b.text)) {
      hit(b.line, "tells/emoji", `emoji in body text: "${b.text.slice(0, 60)}"`, "Remove emoji; this site's tone is plain and factual.");
    }

    if (b.kind !== "heading") {
      const ex = (b.text.match(/!(?=\s|$)/g) ?? []).length;
      if (ex > t.exclamationsAllowed) {
        hit(b.line, "tells/exclamation", `${ex} exclamation mark(s) in body text`, "Use full stops. Exclamation marks read as marketing copy.");
      }
    }
  }

  const spans = a.strongSpans.length;
  const boldLimit = Math.max(t.boldMinSpans, Math.round(a.proseWords * t.boldSpansPerWord));
  if (spans > boldLimit) {
    count++;
    report({
      ruleId: "tells/excess-bold",
      severity: "warning",
      field: "body",
      message: `${spans} bold spans in ${a.proseWords} words (limit ${boldLimit})`,
      hint: "Keep bold for defined terms and list lead-ins. Remove emphasis from ordinary sentences.",
    });
  }

  const per1000 = (count / Math.max(a.proseWords, 1)) * 1000;
  if (count >= t.minCountForError && per1000 >= t.errorPerThousandWords) {
    report({
      ruleId: "tells/density",
      severity: "error",
      field: "body",
      message: `${count} AI-writing tells in ${a.proseWords} words (${per1000.toFixed(1)} per 1,000; limit ${t.errorPerThousandWords})`,
      hint: "The text reads as unedited LLM output. Rewrite it in plain, specific sentences: facts, figures and sources, no stock openers, closers or emphasis.",
    });
  }
}

import { asciiFold } from "../text";
import type { PostCtx } from "../types";

const norm = (s: string) =>
  asciiFold(s)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Rule family 1: structure (length, sections, heading levels, lead, summary, empty sections). */
export function structureRules({ post, a, cfg, report }: PostCtx): void {
  const c = cfg.words;
  const min = Math.round(c.min[post.type] * c.langFactor[post.lang]);
  const words = post.wordCount;
  if (words < min) {
    report({
      ruleId: "structure/word-count-min",
      severity: "error",
      field: "body",
      message: `body has ${words} words; a ${post.type} post needs at least ${min} (${post.lang})`,
      hint: `Add substance, not filler: another sourced section, a worked example, or a table the reader cannot get from one source page. If the topic really fits fewer than ${min} words, do not publish it as a ${post.type}.`,
    });
  } else if (words > c.hardMax) {
    report({
      ruleId: "structure/word-count-max",
      severity: "error",
      field: "body",
      message: `body has ${words} words, above the hard maximum of ${c.hardMax}`,
      hint: `Cut to the findings a reader needs (target under ${c.warnMax} words) or split into two focused posts with their own sources.`,
    });
  } else if (words > c.warnMax) {
    report({
      ruleId: "structure/word-count-long",
      severity: "warning",
      field: "body",
      message: `body has ${words} words, above ${c.warnMax}; long posts are usually padded`,
      hint: "Remove repetition and sections that restate the table or the summary.",
    });
  }

  const h2 = a.headings.filter((h) => h.depth === 2);
  if (h2.length < cfg.structure.minH2) {
    report({
      ruleId: "structure/sections-min",
      severity: "error",
      field: "body",
      message: `body has ${h2.length} \`##\` section(s); at least ${cfg.structure.minH2} are required`,
      hint: "Split the body under descriptive `##` headings (what it is, the data, what it does not establish).",
    });
  }

  let prev = 1; // the page title is the h1
  for (const h of a.headings) {
    if (h.depth > prev + 1) {
      report({
        ruleId: "structure/heading-skip",
        severity: "error",
        line: h.line,
        field: "body",
        message: `heading "${h.text}" jumps from level ${prev} to ${h.depth}`,
        hint: `Use ${"#".repeat(prev + 1)} here, or add the missing intermediate heading. Levels may only go down one at a time.`,
      });
    }
    prev = h.depth;
  }

  if (!a.lead) {
    report({
      ruleId: "structure/lead-missing",
      severity: "error",
      field: "body",
      message: "no paragraph before the first heading; the body must open with a lead that states the point",
      hint: "Start the body with 1 to 3 sentences that answer the question the title asks (answer first), before any `##` heading.",
    });
  } else if (a.lead.words < cfg.structure.minLeadWords || a.lead.words > cfg.structure.maxLeadWords) {
    report({
      ruleId: "structure/lead-length",
      severity: "warning",
      line: a.lead.line,
      field: "body",
      message: `lead paragraph has ${a.lead.words} words; aim for ${cfg.structure.minLeadWords} to ${cfg.structure.maxLeadWords}`,
      hint: "Make the first paragraph a complete answer to the title in two or three sentences; move background to the first section.",
    });
  }

  // Summary bullets copied verbatim into the body are padding: the summary is shown above the body already.
  const bodyNorm = a.blocks.map((b) => norm(b.text));
  post.summary.forEach((item, i) => {
    const n = norm(item);
    if (n.split(" ").length < 6) return;
    if (bodyNorm.some((b) => b.includes(n))) {
      report({
        ruleId: "structure/summary-duplicated",
        severity: "warning",
        field: `summary.${i}`,
        message: `summary item ${i + 1} appears verbatim in the body`,
        hint: "Reword the summary bullet as a takeaway (what it means), or remove the repeated sentence from the body.",
      });
    }
  });

  a.sections.forEach((s, i) => {
    const next = a.sections[i + 1];
    const hasChild = s.hasSubsection || (next !== undefined && next.heading.depth > s.heading.depth);
    if (s.contentNodes === 0 && !hasChild) {
      report({
        ruleId: "structure/empty-section",
        severity: "error",
        line: s.heading.line,
        field: "body",
        message: `section "${s.heading.text}" has no content`,
        hint: "Write the section or delete the heading.",
      });
    }
  });
}

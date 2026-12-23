import { unsupportedOgChars } from "../../../og/glyphs";
import { contentTokens } from "../text";
import type { PostCtx } from "../types";

/** Rule family 8: metadata for search (title, seoTitle, description, slug, summary). */
export function metadataRules({ post, cfg, report }: PostCtx): void {
  const m = cfg.metadata;

  if (post.title.length < m.titleMin) {
    report({
      ruleId: "meta/title-short",
      severity: "warning",
      field: "title",
      message: `title is ${post.title.length} characters; under ${m.titleMin} rarely says what the post covers`,
      hint: "Name the subject and the angle (what is compared, which vendor, which date).",
    });
  }
  // The site appends " | Model Ledger" to the <title> only when the result fits 60 characters, so a title of
  // 47 to 60 characters loses the brand but is not cut off. A title above 60 would be truncated in results.
  if (!post.seoTitle && post.title.length > m.titleSeoRequired) {
    report({
      ruleId: "meta/seo-title-required",
      severity: "error",
      field: "seoTitle",
      message: `title is ${post.title.length} characters (over ${m.titleSeoRequired}) and there is no seoTitle`,
      hint: `Add a \`seoTitle\` of at most ${m.titleSeoRequired} characters that keeps the main keywords at the front.`,
    });
  }

  // The share image is drawn with Latin-script fonts only (Turkish letters included). Emoji, Hebrew, Arabic,
  // CJK and similar characters are dropped from the image text, so the image would say less than the title.
  for (const field of ["title", "seoTitle"] as const) {
    const value = post[field];
    if (!value) continue;
    const bad = unsupportedOgChars(value);
    if (bad.length > 0) {
      report({
        ruleId: "meta/title-unsupported-characters",
        severity: "warning",
        field,
        message: `${field} contains characters outside the supported scripts (Latin incl. Turkish): ${bad.slice(0, 8).map((c) => `"${c}" U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(", ")}`,
        hint: "Share images, which show the title, cannot draw these characters and omit them. Remove emoji and non-Latin characters from the title, or accept that the image shows a shorter title.",
      });
    }
  }

  const d = post.description.length;
  if (d < m.descriptionErrorMin || d > m.descriptionMax) {
    report({
      ruleId: "meta/description-length",
      severity: "error",
      field: "description",
      message: `description is ${d} characters; it must be ${m.descriptionIdealMin} to ${m.descriptionMax} (hard limits ${m.descriptionErrorMin} to ${m.descriptionMax})`,
      hint: d > m.descriptionMax ? `Cut ${d - m.descriptionMax} characters; search results cut descriptions near ${m.descriptionMax}.` : `Add ${m.descriptionIdealMin - d} or more characters: say what the post establishes and for which date.`,
    });
  } else if (d < m.descriptionIdealMin) {
    report({
      ruleId: "meta/description-short",
      severity: "warning",
      field: "description",
      message: `description is ${d} characters; ${m.descriptionIdealMin} to ${m.descriptionMax} uses the space search results give`,
      hint: "Add the key fact or the date range the post covers.",
    });
  }

  if (post.slug.length > m.slugMax) {
    report({
      ruleId: "meta/slug-length",
      severity: "warning",
      field: "slug",
      message: `slug is ${post.slug.length} characters; keep it under ${m.slugMax}`,
      hint: "Shorten the file name to the 4 to 7 words that matter, keeping the main keywords.",
    });
  }
  const titleTokens = new Set(contentTokens(post.title));
  const slugTokens = contentTokens(post.slug);
  const shared = slugTokens.filter((t) => titleTokens.has(t)).length;
  if (shared < Math.min(m.slugMinSharedWithTitle, slugTokens.length, titleTokens.size)) {
    report({
      ruleId: "meta/slug-title-mismatch",
      severity: "warning",
      field: "slug",
      message: `slug shares ${shared} meaningful word(s) with the title; expected at least ${m.slugMinSharedWithTitle}`,
      hint: "Name the file after the title's main words (transliterate Turkish letters: ş to s, ı to i).",
    });
  }

  post.summary.forEach((item, i) => {
    if (item.length < m.summaryItemMin) {
      report({
        ruleId: "meta/summary-item-short",
        severity: "error",
        field: `summary.${i}`,
        message: `summary item ${i + 1} is ${item.length} characters; at least ${m.summaryItemMin} are required`,
        hint: "Write each summary bullet as a complete takeaway sentence with the key figure or fact.",
      });
    } else if (item.length > m.summaryItemWarnMax) {
      report({
        ruleId: "meta/summary-item-long",
        severity: "warning",
        field: `summary.${i}`,
        message: `summary item ${i + 1} is ${item.length} characters; keep bullets under ${m.summaryItemWarnMax}`,
        hint: "Split the bullet or cut the detail that the body already gives.",
      });
    }
  });
}

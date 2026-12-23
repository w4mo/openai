/**
 * Text that ends up in commit messages and events is built only from fixed
 * words plus values passed through these functions. Nothing is ever interpolated
 * into a command line (git gets argument arrays), but history is public, so the
 * messages are kept to a boring, single-line ASCII shape anyway.
 */

/** Lowercase ASCII slug: [a-z0-9-], no leading/trailing dash, at most 60 chars, never empty. */
export function sanitizeSlug(raw: string): string {
  const s = raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || "post";
}

/** One printable-ASCII line: control characters and newlines become spaces, leading dashes are dropped. */
export function sanitizeLine(raw: string, max = 200): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-\s]+/, "")
    .slice(0, max)
    .trim();
}

const RUN_ID = /^[A-Za-z0-9-]{8,64}$/;
export const isSafeRunId = (id: string): boolean => RUN_ID.test(id);

export interface ContentCommitInfo {
  runId: string;
  slugs: readonly string[];
  sourcesCount: number;
}

export function buildContentCommitMessage(info: ContentCommitInfo): string {
  const slugs = [...new Set(info.slugs.map(sanitizeSlug))].sort();
  const shown = slugs.slice(0, 3).join(", ");
  const more = slugs.length > 3 ? ` +${slugs.length - 3} more` : "";
  const sources = Number.isSafeInteger(info.sourcesCount) && info.sourcesCount >= 0 ? info.sourcesCount : 0;
  return [
    `content: publish ${shown}${more}`,
    "",
    "Agent-Role: writer",
    `Agent-Run: ${isSafeRunId(info.runId) ? info.runId : "invalid"}`,
    `Posts: ${slugs.join(",")}`,
    `Sources: ${sources}`,
  ].join("\n");
}

export function buildRevertMessage(sha: string, reason: string, runId: string | null): string {
  const lines = [`revert: ${sha.slice(0, 12)}`, "", `Reason: ${sanitizeLine(reason, 200) || "unspecified"}`];
  if (runId && isSafeRunId(runId)) lines.push(`Agent-Run: ${runId}`);
  return lines.join("\n");
}

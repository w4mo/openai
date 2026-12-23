/**
 * A compact line diff for the verifier: the unchanged prefix and suffix are elided and the
 * changed middle is shown as removed (-) and added (+) lines. Deterministic and linear in
 * the file size (no LCS), capped in length; the verifier can Read the full file.
 */
export function compactDiff(rel: string, before: string | null, after: string | null, maxChars = 20_000): string {
  const header = `--- ${before === null ? "/dev/null (new file)" : `a/${rel}`}\n+++ ${after === null ? "/dev/null (deleted)" : `b/${rel}`}\n`;
  const a = before === null ? [] : before.split("\n");
  const b = after === null ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const lines = [
    `@@ lines ${start + 1}-${endA} (before) / ${start + 1}-${endB} (after); ${start} unchanged line(s) above, ${a.length - endA} below @@`,
    ...a.slice(start, endA).map((l) => `-${l}`),
    ...b.slice(start, endB).map((l) => `+${l}`),
  ];
  const body = lines.join("\n");
  return header + (body.length > maxChars ? `${body.slice(0, maxChars)}\n[diff truncated at ${maxChars} characters; Read the file for the rest]` : body);
}

/**
 * JSON for an inline `<script type="application/ld+json">`. Plain
 * `JSON.stringify` is not safe there: a string containing `</script>` (or
 * `<!--`) would end the element early and let content inject markup. So
 * every `<`, `>` and `&` is written as a `\uXXXX` escape (still the same JSON
 * value), and U+2028/U+2029 too, which some JavaScript parsers treat as line
 * terminators. The output never contains those raw characters.
 */
const UNSAFE = /[<>&\u2028\u2029]/g;

export function serializeJsonLd(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("serializeJsonLd: value is not JSON-serialisable");
  return json.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

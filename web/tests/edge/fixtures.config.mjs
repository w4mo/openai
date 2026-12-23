// Shared by tests/edge/build-fixtures.mjs (builds) and the edge specs (assertions).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { edgePort } from "../support/ports.mjs";

export const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** Everything the edge suite writes lives here (git-ignored via `/build`). Never `out/`. */
export const EDGE_DIR = path.join(WEB_DIR, "build", "edge");
export const MANIFEST = path.join(EDGE_DIR, "manifest.json");
export const FIXTURES_DIR = path.join(WEB_DIR, "tests", "fixtures");

/** Fixture trees that must build; each is served on its own port (TEST_PORT + 11 + i) for the browser checks. */
export const SUCCESS_FIXTURES = [
  {
    name: "edge-cases",
    port: edgePort(0),
    covers:
      "single-language posts (en-only and tr-only), thin model (no price/date/context), company with no models or posts, " +
      "empty comparison registry, extreme text (110-char title, 170-char description, long word, long URL, 9-column tables, " +
      "Turkish characters in titles/headings/ids, escaped braces and HTML-looking text), draft post, an English-only company hub overview (timeline + price history)",
  },
  { name: "models-compare", port: edgePort(1), covers: 'a `kind: "models"` comparison; a language tree with zero posts' },
  { name: "volume", port: edgePort(2), generate: "volume", covers: "60 generated posts per language" },
];

/**
 * Content that must FAIL the build. Each case = tests/fixtures/content/fail-base
 * (a valid tree) + the files in tests/fixtures/failures/<name>/, so the only
 * error can come from the overlay. `file` must appear in the build output
 * together with `message`.
 */
export const FAILURE_CASES = [
  { name: "mdx-import", file: "posts/en/has-import.mdx", message: "`import`/`export` statements are not allowed in posts" },
  { name: "mdx-export", file: "posts/en/has-export.mdx", message: "`import`/`export` statements are not allowed in posts" },
  { name: "mdx-expression", file: "posts/en/has-expression.mdx", message: "JavaScript expressions are not allowed in posts" },
  { name: "mdx-unknown-component", file: "posts/en/has-unknown-component.mdx", message: "JSX element <PriceChart> is not allowed" },
  { name: "mdx-event-handler", file: "posts/en/has-event-handler.mdx", message: "attribute `onClick` is not allowed on <mark>" },
  { name: "mdx-javascript-link", file: "posts/en/has-javascript-link.mdx", message: "unsafe URL `javascript:alert(1)`" },
  { name: "unknown-company", file: "posts/en/unknown-company.mdx", message: "unknown company `nosuchco`" },
  { name: "future-date", file: "posts/en/future-date.mdx", message: "must not be in the future (after today in Europe/Istanbul)" },
  // Post slugs come from file names, so two posts cannot share a slug in one
  // language folder; the slug-uniqueness rule applies to entities (model slug)
  // and the per-language translationKey.
  { name: "duplicate-model-slug", file: "entities/models/orbit-copy.json", message: "duplicate slug `orbit-2`" },
  { name: "duplicate-translation-key", file: "posts/en/another-valid-base-post.mdx", message: "duplicate translationKey `valid-base-post` in en" },
  { name: "wrong-lang", file: "posts/tr/wrong-lang-folder.mdx", message: "is `en` but the file is in posts/tr/" },
  { name: "too-few-sources", file: "posts/en/too-few-sources.mdx", message: "must list at least 2 sources" },
  { name: "entity-id-mismatch", file: "entities/models/orbit-3.json", message: "must equal the file name (`orbit-3`), got `orbit-three`" },
  // Internal links are validated against the pages the export will emit; the
  // ERROR line carries `file:line` (line 29 of the overlay file).
  { name: "broken-internal-link", file: "posts/en/has-broken-link.mdx:29", message: "broken internal link `/blog/no-such-post/`" },
];

/**
 * Content that must FAIL `npm run content:check` (the quality gate, not the build).
 * Each case = tests/fixtures/content/quality-base (a pair of posts that passes every
 * rule) + the files in tests/fixtures/failures/<name>/. The check must exit non-zero
 * and print an "ERROR <file>...: <message> (rule: <rule>)" line.
 */
export const QUALITY_FAILURE_CASES = [
  { name: "quality-price-contradiction", file: "posts/en/orbit-2-vs-mini-prices.mdx", rule: "sourcing/price-contradiction", message: "contradicts" },
  { name: "quality-translation-number-mismatch", file: "posts/tr/orbit-2-mini-fiyat-karsilastirmasi.mdx", rule: "translation/table-numbers-mismatch", message: "numbers in tables differ" },
  { name: "quality-wrong-language-body", file: "posts/tr/orbit-2-mini-fiyat-karsilastirmasi.mdx", rule: "language/body-mismatch", message: "reads as English" },
  { name: "quality-near-duplicate", file: "posts/en/orbit-2-mini-price-notes.mdx", rule: "duplication/near-duplicate", message: "near-duplicate of" },
  { name: "quality-verdict-language", file: "posts/en/orbit-2-vs-mini-prices.mdx", rule: "claims/winner-verdict", message: "verdict language in a comparison" },
  { name: "quality-first-person-claim", file: "posts/en/orbit-2-vs-mini-prices.mdx", rule: "claims/first-person-experience", message: "first-person experience claim" },
  { name: "quality-no-original-contribution", file: "posts/en/orbit-2-vs-mini-prices.mdx", rule: "originality/missing", message: "no original contribution found" },
  { name: "quality-too-short", file: "posts/en/orbit-2-vs-mini-prices.mdx", rule: "structure/word-count-min", message: "needs at least 500" },
];

export const outDirOf = (name) => path.join(EDGE_DIR, "out", name);
export const contentDirOf = (name) => path.join(EDGE_DIR, "content", name);
export const logOf = (name) => path.join(EDGE_DIR, "logs", `${name}.log`);

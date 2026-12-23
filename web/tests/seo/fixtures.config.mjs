// Shared by tests/seo/build-fixtures.mjs (builds) and the SEO specs (assertions).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seoPort } from "../support/ports.mjs";

export const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** Everything the SEO suite writes lives here (git-ignored via `/build`). Never `out/`. */
export const SEO_DIR = path.join(WEB_DIR, "build", "seo");
export const MANIFEST = path.join(SEO_DIR, "manifest.json");
export const FIXTURES_DIR = path.join(WEB_DIR, "tests", "fixtures");

/**
 * Fixture trees that must build. `base` is copied from tests/fixtures/content
 * (`entitiesOnly`: its entities/ folder only), then `generate` (a writer from
 * tests/fixtures/generators/seo.mjs) adds the case files.
 */
export const SEO_FIXTURES = [
  { name: "seo-hostile", port: seoPort(0), base: "edge-cases", generate: "writeHostilePosts" },
  { name: "seo-pagination", port: seoPort(1), base: "edge-cases", entitiesOnly: true, generate: "writePaginationPosts" },
  { name: "seo-autolink", port: seoPort(2), base: "edge-cases", entitiesOnly: true, generate: "writeAutolinkContent" },
];

/** Trees that must FAIL the build (fail-base + generated overlay). */
export const SEO_FAILURES = [{ name: "seo-link-failures", base: "fail-base", generate: "writeLinkFailures" }];

export const outDirOf = (name) => path.join(SEO_DIR, "out", name);
export const contentDirOf = (name) => path.join(SEO_DIR, "content", name);
export const logOf = (name) => path.join(SEO_DIR, "logs", `${name}.log`);

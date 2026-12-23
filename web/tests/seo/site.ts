/**
 * Sites the SEO specs run against: the real export (out/) and the SEO fixture
 * builds, each served by its own static server (playwright.seo.config.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { originOf, SEO_PORT } from "../support/ports.mjs";
import { MANIFEST, SEO_FAILURES, SEO_FIXTURES, WEB_DIR } from "./fixtures.config.mjs";

/** The origin every page refers to (canonical, hreflang, sitemap); same default as the app. */
export const SITE_ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://openai.com.tr").replace(/\/+$/, "");

export type BuildResult = { name: string; contentDir: string; outDir: string; exitCode: number; durationMs: number; log: string; tail: string };
export type FailureResult = { name: string; contentDir: string; exitCode: number; output: string; log: string };
type Manifest = { fixtures: BuildResult[]; failures: FailureResult[] };

if (!fs.existsSync(MANIFEST)) throw new Error(`${MANIFEST} is missing: run \`node tests/seo/build-fixtures.mjs\` first (npm run test:seo does).`);
export const manifest: Manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));

export type Site = { name: string; base: string; outDir: string; contentDir: string; build?: BuildResult };

export const REAL: Site = {
  name: "real export",
  base: originOf(SEO_PORT),
  outDir: path.join(WEB_DIR, "out"),
  contentDir: process.env.CONTENT_DIR ? path.resolve(WEB_DIR, process.env.CONTENT_DIR) : path.resolve(WEB_DIR, "../content"),
};

export function fixtureSite(name: string): Site {
  const fx = SEO_FIXTURES.find((f) => f.name === name);
  const build = manifest.fixtures.find((f) => f.name === name);
  if (!fx || !build) throw new Error(`SEO fixture ${name} is not configured or not in the manifest`);
  return { name: `fixture ${name}`, base: originOf(fx.port), outDir: build.outDir, contentDir: build.contentDir, build };
}

export const SITES: Site[] = [REAL, ...SEO_FIXTURES.map((f) => fixtureSite(f.name))];
export { SEO_FAILURES };

export const readOut = (site: Site, rel: string) => fs.readFileSync(path.join(site.outDir, rel), "utf8");

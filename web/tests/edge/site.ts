import fs from "node:fs";
import { originOf } from "../support/ports.mjs";
import { discoverPages, type SitePage } from "../support/site";
import { FAILURE_CASES, MANIFEST, QUALITY_FAILURE_CASES, SUCCESS_FIXTURES } from "./fixtures.config.mjs";

export type FixtureBuild = {
  name: string;
  port: number;
  contentDir: string;
  outDir: string;
  exitCode: number;
  durationMs: number;
  log: string;
  tail: string;
  placeholdersBeforePrune: string[];
  pruneExit: number | null;
  finalize404Exit: number | null;
  ogExit: number | null;
  placeholdersAfterPrune: string[];
};
export type FailureBuild = { name: string; contentDir: string; exitCode: number; durationMs: number; log: string; output: string };
/** Result of `npm run content:check` (quality gate) on a quality-base + overlay tree. */
export type QualityFailure = { name: string; contentDir: string; exitCode: number; durationMs: number; output: string };
export type QualityBaseResult = { exitCode: number; output: string };
export type QualityVolumeResult = { posts: number; exitCode: number; wallMs: number; gateMs: number | null; errors: number; warnings: number };
export type Manifest = {
  realOutBefore: string | null;
  realOutAfter: string | null;
  fixtures: FixtureBuild[];
  failures: FailureBuild[];
  qualityBase?: QualityBaseResult;
  qualityFailures?: QualityFailure[];
  qualityVolume?: QualityVolumeResult;
};

if (!fs.existsSync(MANIFEST)) {
  throw new Error(`${MANIFEST} is missing: run \`node tests/edge/build-fixtures.mjs\` first (npm run test:edge does).`);
}
export const manifest: Manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
export { FAILURE_CASES, QUALITY_FAILURE_CASES, SUCCESS_FIXTURES };

export function fixture(name: string) {
  const build = manifest.fixtures.find((f) => f.name === name);
  if (!build) throw new Error(`fixture ${name} is not in the manifest`);
  // The port is re-derived from TEST_PORT now, so a manifest built under a
  // different TEST_PORT still targets the servers this run starts.
  const port = SUCCESS_FIXTURES.find((f) => f.name === name)!.port;
  const origin = originOf(port);
  const pages: SitePage[] = build.exitCode === 0 ? discoverPages(build.outDir) : [];
  return { build, origin, pages, ok: build.exitCode === 0 };
}

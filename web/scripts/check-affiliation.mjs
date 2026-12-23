// The affiliation rule over the BUILT site (5.R1): a claim that this site is owned by, part of,
// paid by, official for or the Turkish website of OpenAI (or any covered company) is the worst
// failure this project has, and a claim can enter through a component, a dictionary or a JSON
// file under src/ without ever passing the content gate (which reads content/ only).
//
//   tsx scripts/check-affiliation.mjs [outDir]
//
// Reads every exported HTML page (all text nodes, hidden ones included, <title>, the meta
// description, Open Graph / Twitter tags, every JSON-LD string value, alt/title/aria-label
// attributes), the RSS feeds and llms.txt, and runs the FULL affiliation rule set on each text
// (the titles of the sources list and of JSON-LD citations through sourceTitleClaims: a covered
// company's own page title, such as OpenAI's "The next phase of our partnership with Microsoft",
// is the company's voice)
// (src/lib/content/quality/shared/: byte-identical copies of the agent's page-text.ts and
// affiliation-rules.ts, so the build, the auditor's code gate and its post-deploy health check
// read a page the same way). Any finding is an error: exit 1. Run by `postbuild` (so the
// production image build fails) and by check:html. Needs tsx (the shared modules are
// TypeScript).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affiliationClaims, sourceTitleClaims } from "../src/lib/content/quality/shared/affiliation-rules.ts";
import { feedTexts, pageText } from "../src/lib/content/quality/shared/page-text.ts";

function walk(dir, rel = "", out = []) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (r === "_next" || r === "og") continue;
      walk(dir, r, out);
    } else if (e.isFile() && (/\.html$/.test(e.name) || /(?:^|\/)(?:feed\.xml|llms\.txt)$/.test(r))) out.push(r);
  }
  return out;
}

/** Affiliation findings of an export: [{ file, claim }]. */
export function checkAffiliation(outDir) {
  const errors = [];
  for (const rel of walk(outDir).sort()) {
    const text = fs.readFileSync(path.join(outDir, rel), "utf8");
    const page = rel.endsWith(".html") ? pageText(text) : null;
    const texts = page ? page.claimTexts : rel.endsWith(".xml") ? feedTexts(text) : [text];
    const seen = new Set();
    const add = (claim) => {
      if (seen.has(claim)) return;
      seen.add(claim);
      errors.push({ file: rel, claim });
    };
    for (const t of texts) for (const claim of affiliationClaims(t)) add(claim);
    // The sources list (and JSON-LD citations): a covered company's own page title is the company's voice.
    for (const s of page?.sourceItems ?? []) for (const claim of sourceTitleClaims(s.title, s.href, s.publisher)) add(claim);
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] ?? "out");
  if (!fs.existsSync(outDir)) {
    console.error(`check-affiliation: ${outDir} does not exist; run \`npm run build\` first`);
    process.exit(1);
  }
  const errors = checkAffiliation(outDir);
  for (const e of errors) console.error(`${e.file}\n  error  content/affiliation-claim  possible claim of affiliation with, endorsement by or official status for a covered company: "${e.claim}"`);
  console.log(`check-affiliation: ${walk(outDir).length} file(s), ${errors.length} error(s)`);
  process.exit(errors.length ? 1 : 0);
}

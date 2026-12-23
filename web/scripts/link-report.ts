// Prints the internal links (manual and automatic) of every post:
//   npx tsx scripts/link-report.ts [contentDir]
import { getContentRoot } from "../src/lib/content/config";
import { listInternalLinks } from "../src/lib/content/internal-links";
import { readContent } from "../src/lib/content/repository";

const snapshot = readContent({ root: process.argv[2] ?? getContentRoot() });
for (const post of snapshot.posts) {
  const links = listInternalLinks(post, snapshot);
  console.log(`${post.lang}/${post.slug}: ${links.length} internal link(s)`);
  for (const l of links) console.log(`  ${l.auto ? "auto  " : "manual"} ${l.path}${l.line ? ` (line ${l.line})` : ""}`);
}

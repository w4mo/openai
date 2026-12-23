// Loads every page of a RUNNING site (normally the production container) in a
// real browser and fails on any CSP violation, console error, page error or
// failed same-origin request. The HTTP smoke script (scripts/smoke-container.sh)
// checks headers; only a browser can tell whether the CSP actually blocks
// something the page needs (inline bootstrap scripts, styles, fonts, RSC
// prefetches).
//
//   node tests/scripts/browser-csp.mjs http://127.0.0.1:8091
//
// Pages: every <loc> of /sitemap.xml plus the 404 documents and a noindex
// model page when present. After load, every same-origin link is hovered
// so Next's on-hover prefetches run under the CSP too.
// Exit code 1 on any finding.
import { chromium } from "@playwright/test";

const base = (process.argv[2] ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const res = await fetch(`${base}/sitemap.xml`);
if (!res.ok) {
  console.error(`browser-csp: ${base}/sitemap.xml -> ${res.status}`);
  process.exit(1);
}
const xml = await res.text();
const paths = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname))];
paths.push("/this-page-does-not-exist/", "/tr/bu-sayfa-yok/");

const browser = await chromium.launch();
const context = await browser.newContext();
// Collect CSP violations from inside the page (they do not always reach the console).
await context.addInitScript(() => {
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) =>
    window.__csp.push(`${e.violatedDirective} blocked ${e.blockedURI || "inline"} (${e.sourceFile || ""}:${e.lineNumber || 0})`),
  );
});

const findings = [];
let requests = 0;
for (const p of paths) {
  const page = await context.newPage();
  const local = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/status of 404/.test(m.text())) local.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => local.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => {
    if (r.url().startsWith(base)) local.push(`request failed: ${r.url()} ${r.failure()?.errorText ?? ""}`);
  });
  page.on("response", (r) => {
    requests++;
    // The 404 documents answer 404 on purpose; anything else same-origin must succeed.
    if (r.url().startsWith(base) && r.status() >= 400 && r.request().resourceType() !== "document") local.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.goto(base + p, { waitUntil: "networkidle" });
  // Hover same-origin links (Next prefetches on hover/viewport) and let prefetches settle.
  const links = await page.locator('a[href^="/"]').all();
  for (const l of links.slice(0, 40)) await l.hover({ timeout: 1000 }).catch(() => {});
  await page.waitForLoadState("networkidle");
  for (const v of await page.evaluate(() => window.__csp)) local.push(`CSP: ${v}`);
  if (local.length) findings.push([p, local]);
  await page.close();
}
await browser.close();

for (const [p, list] of findings) {
  console.log(`\n${p}`);
  for (const f of list) console.log(`  ${f}`);
}
console.log(`\nbrowser-csp: ${paths.length} page(s), ${requests} response(s), ${findings.reduce((n, [, l]) => n + l.length, 0)} finding(s) on ${findings.length} page(s)`);
process.exit(findings.length ? 1 : 0);

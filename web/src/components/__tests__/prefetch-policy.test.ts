import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Prefetch policy (see the comment in SiteHeader.tsx): only header links prefetch in the viewport. */
const SRC = path.resolve(__dirname, "../..");
const ALLOWED = new Set([path.join("components", "SiteHeader.tsx")]);

function tsxFiles(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "__tests__") tsxFiles(abs, acc);
    } else if (e.name.endsWith(".tsx")) acc.push(abs);
  }
  return acc;
}

describe("link prefetch policy", () => {
  it("every next/link <Link> outside the site header sets prefetch={false}", () => {
    const offenders: string[] = [];
    let links = 0;
    for (const file of tsxFiles(SRC)) {
      const rel = path.relative(SRC, file);
      const src = fs.readFileSync(file, "utf8");
      if (!/from "next\/link"/.test(src) || ALLOWED.has(rel)) continue;
      for (const m of src.matchAll(/<Link\b([^>]*)>/g)) {
        links++;
        if (!/\bprefetch=\{false\}/.test(m[1])) offenders.push(`${rel}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(links).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });
});

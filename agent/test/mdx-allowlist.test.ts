import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_MDX_COMPONENTS, ALLOWED_MDX_INTRINSIC_ELEMENTS, FIGURE_COMPONENTS } from "../src/pipeline/mdx-allowlist.js";
import { mdxView } from "../src/pipeline/mdx-view.js";
import { screenDraft, type ScreenFile } from "../src/pipeline/screen.js";
import { officialDomains, readContentIndex } from "../src/topics/content-index.js";

const REPO = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");
const list = (src: string, name: string) => {
  const m = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(src);
  if (!m) throw new Error(`${name} not found`);
  return [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};

describe("MDX allowlist (agent copy of the site's)", () => {
  it("matches web/src/lib/content/mdx-safety.ts and figures/spec.ts", () => {
    const safety = read("web/src/lib/content/mdx-safety.ts");
    const spec = read("web/src/lib/content/figures/spec.ts");
    expect([...FIGURE_COMPONENTS]).toEqual([...list(spec, "ENTITY_FIGURES"), ...list(spec, "DATA_FIGURES")]);
    expect(safety).toMatch(/ALLOWED_MDX_COMPONENTS = \["KeyTakeaways", "DataTable", "Callout", \.\.\.FIGURE_COMPONENTS\]/);
    expect([...ALLOWED_MDX_COMPONENTS]).toEqual(["KeyTakeaways", "DataTable", "Callout", ...FIGURE_COMPONENTS]);
    expect([...ALLOWED_MDX_INTRINSIC_ELEMENTS]).toEqual(list(safety, "ALLOWED_MDX_INTRINSIC_ELEMENTS"));
  });

  it("the writer prompt documents every figure component", () => {
    const writer = read("agent/src/roles/text/writer.md");
    for (const name of FIGURE_COMPONENTS) expect(writer).toContain(`<${name}`);
  });
});

const OFFICIAL = officialDomains(readContentIndex(REPO));
const FM = `---\ntitle: "T"\nsources:\n  - title: "OpenAI API pricing"\n    url: "https://developers.openai.com/api/docs/pricing"\n    retrievedAt: 2026-12-22\n  - title: "Paper"\n    url: "https://arxiv.org/abs/2612.00001"\n    retrievedAt: 2026-12-22\n---\n`;
const post = (body: string): ScreenFile => ({ path: "content/posts/en/x.mdx", before: null, after: FM + body });
const findings = (body: string) => screenDraft([post(body)], { officialDomains: OFFICIAL });

describe("figures in agent-written MDX", () => {
  const table = "\n\n| Model | Score |\n| --- | ---: |\n| A | 71.2 |\n| B | 64.0 |\n\n";

  it("entity and data figures with declared sources pass the screen", () => {
    expect(findings('Lead.\n\n<PriceBars models="gpt-6-3-astra,gpt-6-luna" />\n')).toEqual([]);
    expect(findings(`<BarChart caption="Scores on a benchmark." unit="score" source="https://arxiv.org/abs/2612.00001">${table}</BarChart>\n`)).toEqual([]);
  });

  it("a figure source outside the post's sources and the official domains is a link-domain finding", () => {
    const f = findings(`<BarChart caption="Scores." unit="score" source="https://arxiv.org/abs/2612.00001 https://evil.example/x">${table}</BarChart>\n`);
    expect(f.map((x) => x.rule)).toEqual(["link-domain"]);
    expect(f[0]!.detail).toMatch(/evil\.example/);
  });

  it("any other component is hidden markup, even one that looks like a figure", () => {
    expect(findings('<PriceChart models="a,b" />\n').map((x) => [x.rule, x.detail])).toEqual([["hidden-markup", "JSX element <PriceChart> is not an allowed component"]]);
    expect(findings('<Tracker id="x" />\n').map((x) => x.rule)).toContain("hidden-markup");
  });

  it("mdxView reads figure sources as links and records JSX names", () => {
    const v = mdxView('<BarChart caption="c" unit="score" source="https://a.test/x https://b.test/y">\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n</BarChart>\n');
    expect(v.links).toEqual(["https://a.test/x", "https://b.test/y"]);
    expect(v.jsx).toEqual(["BarChart"]);
  });
});

import { createProcessor } from "@mdx-js/mdx";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import {
  buildMatchers,
  findEntityMatches,
  rehypeEntityLinks,
  type EntityLinkOptions,
  type LinkableEntity,
} from "../entity-links";

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

const E = (key: string, name: string, href: string, aliases: string[] = []): LinkableEntity => ({ key, name, href, aliases });

const OPENAI = E("company:openai", "OpenAI", "/openai/");
const ANTHROPIC = E("company:anthropic", "Anthropic", "/anthropic/");
const ASTRA = E("model:gpt-6-3-astra", "GPT-6.3 Astra", "/models/gpt-6-3-astra/", ["GPT-6.3"]);
const GPT6 = E("model:gpt-6", "GPT-6", "/models/gpt-6/");
const CLAUDE = E("model:claude", "Claude", "/models/claude/");
const SIRKET = E("company:sirket", "Şirket AI", "/sirket-ai/");
const ALL = [OPENAI, ANTHROPIC, ASTRA, GPT6, CLAUDE, SIRKET];

const opts = (entities = ALL, frontmatter: string[] = [], selfPath?: string): EntityLinkOptions => ({
  entities,
  frontmatter: new Set(frontmatter),
  selfPath,
});

/**
 * Runs the MDX pipeline (parse, GFM, remark-rehype, the entity linker) and
 * renders the hast as text where each automatic link is `[text](href)`.
 */
function render(body: string, options: EntityLinkOptions = opts()): string {
  let tree: Node | undefined;
  const capture = () => (t: Node) => {
    tree = t;
  };
  const p = createProcessor({ format: "mdx", remarkPlugins: [remarkGfm], rehypePlugins: [[rehypeEntityLinks, options], capture] });
  p.runSync(p.parse(body) as never);
  const out = (n: Node): string => {
    if (n.type === "text") return n.value ?? "";
    const inner = (n.children ?? []).map(out).join("");
    if (n.type === "element" && n.tagName === "a" && n.properties?.dataEntityLink !== undefined) return `[${inner}](${n.properties.href})`;
    return inner;
  };
  return out(tree!).replace(/\s+/g, " ").trim();
}

const autoLinks = (body: string, options?: EntityLinkOptions) => [...render(body, options).matchAll(/\[([^\]]*)\]\(([^)]*)\)/g)].map((m) => `${m[1]}->${m[2]}`);

describe("findEntityMatches (pure)", () => {
  const matchers = buildMatchers(opts(ALL, ["model:gpt-6-3-astra"]));

  it("whole words, case-sensitive", () => {
    const linked = new Set<string>();
    expect(findEntityMatches("openai and OpenAIX and xOpenAI", matchers, linked)).toEqual([]);
    expect(findEntityMatches("We like OpenAI.", matchers, linked).map((m) => m.key)).toEqual(["company:openai"]);
  });

  it("longest match wins and consumes the text", () => {
    const linked = new Set<string>();
    const m = findEntityMatches("GPT-6.3 Astra beats GPT-6", matchers, linked);
    expect(m.map((x) => x.key)).toEqual(["model:gpt-6-3-astra", "model:gpt-6"]);
    expect(m[0]).toMatchObject({ start: 0, end: 13 });
  });

  it("does not match a name glued to a version or compound", () => {
    const linked = new Set<string>();
    expect(findEntityMatches("GPT-6.2 and GPT-6-mini and GPT-6x", buildMatchers(opts([GPT6])), linked)).toEqual([]);
    expect(findEntityMatches("GPT-6.", buildMatchers(opts([GPT6])), new Set()).length).toBe(1);
  });

  it("first mention only, and an already-linked entity is skipped", () => {
    const linked = new Set<string>(["company:openai"]);
    expect(findEntityMatches("OpenAI, OpenAI and Anthropic, Anthropic", matchers, linked).map((m) => m.key)).toEqual(["company:anthropic"]);
  });

  it("drops surfaces claimed by two entities", () => {
    const dup = buildMatchers(opts([E("model:a", "Nova", "/models/a/"), E("model:b", "Nova", "/models/b/")]));
    expect(dup).toEqual([]);
  });
});

describe("rehypeEntityLinks in the MDX pipeline", () => {
  it("links the first mention of each entity, once", () => {
    expect(render("OpenAI and Anthropic. Then OpenAI again and Anthropic again.")).toBe(
      "[OpenAI](/openai/) and [Anthropic](/anthropic/). Then OpenAI again and Anthropic again.",
    );
  });

  it("entity absent: body unchanged", () => {
    expect(render("Nothing to see here, only Gemini and Llama.")).toBe("Nothing to see here, only Gemini and Llama.");
    expect(render("OpenAI is here.", opts([]))).toBe("OpenAI is here.");
  });

  it("longest match: GPT-6.3 Astra before GPT-6, and GPT-6 never inside GPT-6.3", () => {
    expect(render("GPT-6.3 Astra is new. GPT-6.3 costs more than GPT-6.")).toBe(
      "[GPT-6.3 Astra](/models/gpt-6-3-astra/) is new. GPT-6.3 costs more than [GPT-6](/models/gpt-6/).",
    );
  });

  it("aliases only for entities in the frontmatter", () => {
    expect(autoLinks("GPT-6.3 is fast.")).toEqual([]);
    expect(autoLinks("GPT-6.3 is fast.", opts(ALL, ["model:gpt-6-3-astra"]))).toEqual(["GPT-6.3->/models/gpt-6-3-astra/"]);
  });

  it("punctuation around names", () => {
    expect(autoLinks("(OpenAI), “Anthropic”: GPT-6!")).toEqual(["OpenAI->/openai/", "Anthropic->/anthropic/", "GPT-6->/models/gpt-6/"]);
    expect(autoLinks("OpenAI-hosted models and non-OpenAI ones")).toEqual([]);
  });

  it("Turkish apostrophe suffixes link the name only (straight and curly)", () => {
    expect(render("OpenAI'ın modelleri ve Claude'un fiyatı.")).toBe("[OpenAI](/openai/)'ın modelleri ve [Claude](/models/claude/)'un fiyatı.");
    expect(render("Anthropic’in yaklaşımı")).toBe("[Anthropic](/anthropic/)’in yaklaşımı");
    expect(render("OpenAI's API")).toBe("[OpenAI](/openai/)'s API");
  });

  it("Unicode letters count as word characters", () => {
    expect(render("Şirket AI'nın raporu")).toBe("[Şirket AI](/sirket-ai/)'nın raporu");
    expect(autoLinks("BüyükŞirket AI ve ŞOpenAI ve OpenAIğ")).toEqual([]);
  });

  it("never inside existing links; a manual link to the entity page suppresses the auto-link", () => {
    expect(render("[OpenAI docs](https://openai.com) and OpenAI.")).toBe("OpenAI docs and [OpenAI](/openai/).");
    expect(autoLinks("See [the OpenAI page](/openai/). OpenAI again.")).toEqual([]);
  });

  it("never in code, headings, table header cells", () => {
    const body = [
      "## OpenAI and Anthropic",
      "",
      "Use `OpenAI` here.",
      "",
      "```",
      "OpenAI",
      "```",
      "",
      "| OpenAI | Price |",
      "| --- | --- |",
      "| Anthropic | $1 |",
      "",
      "Then OpenAI.",
    ].join("\n");
    expect(autoLinks(body)).toEqual(["Anthropic->/anthropic/", "OpenAI->/openai/"]);
    expect(render(body)).toContain("[Anthropic](/anthropic/) $1");
  });

  it("never inside KeyTakeaways, abbr, kbd or footnotes; Callout content is linked", () => {
    const body = [
      '<KeyTakeaways items={["OpenAI"]} />',
      "",
      "<abbr>OpenAI</abbr> <kbd>Anthropic</kbd> and a note.[^1]",
      "",
      "<Callout>Anthropic said so.</Callout>",
      "",
      "[^1]: OpenAI, retrieved today.",
    ].join("\n");
    expect(autoLinks(body)).toEqual(["Anthropic->/anthropic/"]);
  });

  it("never links the page itself", () => {
    expect(autoLinks("OpenAI and Anthropic", opts(ALL, [], "/openai/"))).toEqual(["Anthropic->/anthropic/"]);
  });

  it("mentions split across formatting are not joined", () => {
    expect(autoLinks("GPT-6.3 **Astra** and **OpenAI**")).toEqual(["OpenAI->/openai/"]);
  });
});

describe("findEntityMatches: the start check outside the regex finds what the former lookbehind regex found", () => {
  const W = "[\\p{L}\\p{N}\\p{M}_]";
  const lookbehindMatches = (text: string, matchers: ReturnType<typeof buildMatchers>) => {
    const alts = [...matchers]
      .map((m) => m.surface)
      .sort((a, b) => b.length - a.length || a.localeCompare(b))
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(?<!${W}|${W}[.\\-])(?:${alts.join("|")})(?!${W}|[.\\-]${W})`, "gu");
    return [...text.matchAll(re)].map((m) => [m.index, m[0]] as const);
  };
  it.each([
    "OpenAI and xOpenAI, x.OpenAI, x-OpenAI, -OpenAI, .OpenAI and (OpenAI)",
    "GPT-6.3 Astra, GPT-6.3, GPT-6, GPT-6x, aGPT-6, 9GPT-6, GPT-6.",
    "Şirket AI ve ŞŞirket AI, Claude'un, éClaude, _Claude, Claude_",
    "🙂OpenAI 𝐀OpenAI OpenAI🙂",
  ])("%s", (text) => {
    const matchers = buildMatchers(opts(ALL, ["model:gpt-6-3-astra"]));
    const ours = findEntityMatches(text, matchers, new Set());
    // The first mention per key, as the former regex produced it.
    const seen = new Set<string>();
    const expected = lookbehindMatches(text, matchers).filter(([, s]) => {
      const key = matchers.find((m) => m.surface === s)!.key;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    expect(ours.map((m) => [m.start, text.slice(m.start, m.end)])).toEqual(expected);
  });
});

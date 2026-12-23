import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TopicRecord } from "../src/store/types.js";
import { parseFrontmatter, readContentIndex, type ContentIndex } from "../src/topics/content-index.js";
import { detailsFromSpec, type Spec } from "./topic-spec.js";
import { DEFAULT_SCORING, decide, selectTopic, signalsOf } from "../src/topics/scoring.js";

const NOW = new Date("2026-12-22T08:00:00Z");
const HOUR = 3_600_000;

const INDEX: ContentIndex = {
  companies: [
    { path: "content/entities/companies/openai.json", id: "openai", name: "OpenAI", aliases: [], officialDomains: ["openai.com"] },
    { path: "content/entities/companies/anthropic.json", id: "anthropic", name: "Anthropic", aliases: [], officialDomains: ["anthropic.com", "claude.com"] },
    { path: "content/entities/companies/moonshot.json", id: "moonshot", name: "Moonshot AI", aliases: ["Moonshot"], officialDomains: ["moonshot.ai"] },
  ],
  models: [
    { path: "content/entities/models/gpt-6-3-astra.json", id: "gpt-6-3-astra", name: "GPT-6.3 Astra", aliases: ["GPT-6.3"], companyId: "openai", status: "current", pricing: { inputPerMTok: 8, outputPerMTok: 40, asOf: "2026-12-22", sourceUrl: "https://developers.openai.com/api/docs/pricing" } },
    { path: "content/entities/models/gpt-6-luna.json", id: "gpt-6-luna", name: "GPT-6 Luna", aliases: [], companyId: "openai", status: "current", pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, asOf: "2026-12-22", sourceUrl: "https://developers.openai.com/api/docs/pricing" } },
    { path: "content/entities/models/claude-sonnet-5-6.json", id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", aliases: [], companyId: "anthropic", status: "current", pricing: null },
  ],
  posts: [
    {
      path: "content/posts/en/openai-current-api-models-explained.mdx",
      lang: "en",
      slug: "openai-current-api-models-explained",
      translationKey: "openai-current-api-models-explained",
      title: "OpenAI's current API models explained: Astra, Sol, Terra and Luna",
      type: "explainer",
      companies: ["openai"],
      models: ["gpt-6-3-astra", "gpt-6-luna"],
      topics: ["model-guides"],
      publishedAt: "2026-12-22",
      updatedAt: "2026-12-22",
      sourceUrls: [],
    },
    {
      path: "content/posts/tr/openai-guncel-api-modelleri-aciklandi.mdx",
      lang: "tr",
      slug: "openai-guncel-api-modelleri-aciklandi",
      translationKey: "openai-current-api-models-explained",
      title: "OpenAI'ın güncel API modelleri",
      type: "explainer",
      companies: ["openai"],
      models: ["gpt-6-3-astra", "gpt-6-luna"],
      topics: ["model-guides"],
      publishedAt: "2026-12-22",
      updatedAt: "2026-12-22",
      sourceUrls: [],
    },
  ],
  topics: [{ slug: "api-pricing", name: "API pricing" }],
  problems: [],
};

let nextId = 1;
function topic(title: string, spec?: Spec, opts: { createdAt?: Date; summary?: string } = {}): TopicRecord {
  const createdAt = opts.createdAt ?? new Date(NOW.getTime() - 2 * HOUR);
  const t: TopicRecord = {
    id: nextId++,
    title,
    summary: opts.summary ?? null,
    score: 50,
    status: "queued",
    dedupeKey: title,
    sourceItemIds: [],
    claimedBy: null,
    claimedAt: null,
    attempts: 0,
    createdAt,
    statusReason: null,
    details: spec ? detailsFromSpec(spec, createdAt, INDEX.models.map((m) => m.id)) : null,
  };
  return t;
}

describe("content index", () => {
  it("reads the real content tree (posts, models, companies, topics)", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const idx = readContentIndex(root);
    expect(idx.posts.length).toBeGreaterThanOrEqual(6);
    expect(idx.models.map((m) => m.id)).toContain("gpt-6-3-astra");
    // The rule, not a frozen list: the entity file's domains, openai.com among them, each a bare host.
    const openai = idx.companies.find((c) => c.id === "openai")!;
    const entity = JSON.parse(fs.readFileSync(path.join(root, "content/entities/companies/openai.json"), "utf8")) as { officialDomains: string[] };
    expect(openai.officialDomains).toEqual(entity.officialDomains);
    expect(openai.officialDomains).toContain("openai.com");
    for (const d of openai.officialDomains) expect(d, d).toMatch(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);
    const en = idx.posts.find((p) => p.slug === "openai-current-api-models-explained")!;
    expect(en.translationKey).toBe("openai-current-api-models-explained");
    expect(en.models).toContain("gpt-6-luna");
    expect(en.sourceUrls[0]).toMatch(/^https:\/\//);
    expect(idx.problems).toEqual([]);
  });

  it("parses the frontmatter subset and survives garbage", () => {
    const fm = parseFrontmatter('---\ntitle: "A: b"\nmodels:\n  - x\n  - y\nsources:\n  - title: "T"\n    url: "https://a.example/x"\ndraft: false\n---\nbody')!;
    expect(fm.title).toBe("A: b");
    expect(fm.models).toEqual(["x", "y"]);
    expect(fm.sources).toEqual([{ title: "T", url: "https://a.example/x" }]);
    expect(fm.draft).toBe(false);
    expect(parseFrontmatter("no frontmatter")).toBeNull();
  });
});

describe("signals", () => {
  it("persisted details win over heuristics: tracked ids become models, untracked names new models, importance gives novelty", () => {
    const t = topic("Anthropic news", { company: "openai", kind: "price_change", models: ["gpt-6-3-astra", "GPT-9 Ultra"], novelty: 0.9, sourceUrls: ["https://openai.com/x"] });
    const s = signalsOf(t, INDEX);
    expect(s).toMatchObject({ company: "openai", kind: "price_change", models: ["gpt-6-3-astra"], newModels: ["GPT-9 Ultra"], novelty: 0.9, sourceUrls: ["https://openai.com/x"], structured: true });
    // The summary text is never parsed for a topic with details.
    expect(signalsOf({ ...t, summary: "Company: anthropic. Change: deprecation. Models: gpt-6-luna (tracked)." }, INDEX)).toEqual(s);
    // Scout-only kinds map onto the scoring kinds; an untracked "industry" company falls back to the model's company.
    expect(signalsOf(topic("x", { company: "industry", kind: "changelog", models: ["gpt-6-luna"] }), INDEX)).toMatchObject({ kind: "changelog", company: "openai" });
    expect(signalsOf(topic("x", { kind: "research" }), INDEX).kind).toBe("research");
  });

  it("the scout's entity-update flag counts only when it names a tracked id", () => {
    expect(signalsOf(topic("x", { company: "openai", kind: "changelog", models: ["gpt-6-luna"], entityUpdate: true }), INDEX).entityUpdateNeeded).toBe(true);
    expect(signalsOf(topic("x", { company: "openai", kind: "changelog", models: ["made-up"], entityUpdate: true }), INDEX).entityUpdateNeeded).toBe(false);
  });

  it("heuristics: kind from keywords, company and models from exact names (longest first)", () => {
    const s = signalsOf(topic("OpenAI cuts GPT-6.3 Astra prices"), INDEX);
    expect(s).toMatchObject({ company: "openai", kind: "price_change", models: ["gpt-6-3-astra"], structured: false });
    expect(signalsOf(topic("Anthropic retires an old model"), INDEX).kind).toBe("deprecation");
    expect(signalsOf(topic("Moonshot launches Kimi K4"), INDEX)).toMatchObject({ kind: "new_model", company: "moonshot" });
    expect(signalsOf(topic("A quiet week"), INDEX).kind).toBe("other");
  });
});

describe("scoring", () => {
  it("OpenAI outranks other companies for the same kind and freshness", () => {
    const a = decide(topic("x", { company: "openai", kind: "new_model" }), INDEX, NOW);
    const b = decide(topic("x", { company: "anthropic", kind: "new_model" }), INDEX, NOW);
    const c = decide(topic("x", { company: "unknownlab", kind: "new_model" }), INDEX, NOW);
    expect(a.score).toBeGreaterThan(b.score);
    expect(b.score).toBeGreaterThan(c.score);
  });

  it("freshness decays with the configured half-life; evergreen does not decay", () => {
    const fresh = decide(topic("x", { company: "anthropic", kind: "policy" }, { createdAt: NOW }), INDEX, NOW);
    const old = decide(topic("x", { company: "anthropic", kind: "policy" }, { createdAt: new Date(NOW.getTime() - 36 * HOUR) }), INDEX, NOW);
    expect(fresh.breakdown.freshness).toBe(1);
    expect(old.breakdown.freshness).toBeCloseTo(0.5, 5);
    const ever = decide(topic("x", { kind: "evergreen" }, { createdAt: new Date(NOW.getTime() - 30 * 24 * HOUR) }), INDEX, NOW);
    expect(ever.breakdown.freshness).toBe(DEFAULT_SCORING.evergreenFreshness);
  });

  it("the score is reproducible and bounded", () => {
    const t = topic("OpenAI launches GPT-7", { company: "openai", kind: "new_model", novelty: 1 }, { createdAt: NOW });
    const d1 = decide(t, INDEX, NOW);
    expect(decide(t, INDEX, NOW)).toEqual(d1);
    expect(d1.score).toBeLessThanOrEqual(100);
    expect(d1.score).toBeGreaterThan(90);
  });
});

describe("actions", () => {
  it("a new model with no covering post: new post", () => {
    const d = decide(topic("OpenAI launches GPT-7 Nova", { company: "openai", kind: "new_model", novelty: 0.9 }), INDEX, NOW);
    expect(d.action).toBe("new");
    expect(d.breakdown.gap).toBe(1);
    expect(d.breakdown.entity).toBe(1);
  });

  it("a subject already covered by a recent post: update it, keeping its translationKey", () => {
    const d = decide(topic("GPT-6.3 Astra and GPT-6 Luna: what changed", { company: "openai", kind: "changelog", models: ["gpt-6-3-astra", "gpt-6-luna"], novelty: 0.8 }), INDEX, NOW);
    expect(d.action).toBe("update");
    expect(d.target).toEqual({
      translationKey: "openai-current-api-models-explained",
      paths: ["content/posts/en/openai-current-api-models-explained.mdx", "content/posts/tr/openai-guncel-api-modelleri-aciklandi.mdx"],
    });
    expect(d.breakdown.gap).toBe(0);
  });

  it("a post that only lists the topic's models (its title names none of them) is related, not the subject to update", () => {
    // At 117 articles a how-to guide that lists two current models matched "same model set" and a
    // price cut on one of them was routed into updating the guide.
    const guide = {
      ...INDEX.posts[0]!,
      path: "content/posts/en/openai-api-key-how-to-get.mdx",
      slug: "openai-api-key-how-to-get",
      translationKey: "openai-api-key",
      title: "OpenAI API key: how to get one and what it costs to start",
      type: "guide",
      models: ["gpt-6-luna", "gpt-6-3-astra"],
    };
    const idx = { ...INDEX, posts: [guide] };
    const d = decide(topic("OpenAI lowers GPT-6 Luna output price", { company: "openai", kind: "price_change", models: ["gpt-6-luna"], novelty: 0.9 }), idx, NOW);
    expect(d.action).toBe("new");
    expect(d.related).toEqual(["content/posts/en/openai-api-key-how-to-get.mdx"]);
    expect(d.breakdown.gap).toBe(0.5);
    // The same guide titled after the model is the subject.
    const named = { ...idx, posts: [{ ...guide, title: "GPT-6 Luna and GPT-6.3 Astra: API keys and costs" }] };
    expect(decide(topic("OpenAI lowers GPT-6 Luna output price", { company: "openai", kind: "price_change", models: ["gpt-6-luna"], novelty: 0.9 }), named, NOW).action).toBe("update");
  });

  it("a price change with little new to say on a tracked model: entity only", () => {
    const d = decide(topic("GPT-6 Luna price trimmed", { company: "openai", kind: "price_change", models: ["gpt-6-luna"], novelty: 0.2 }), INDEX, NOW);
    expect(d.action).toBe("entity_only");
    expect(d.target).toBeNull();
  });

  it("a big price change on a tracked model that is covered: update, not entity-only", () => {
    const d = decide(topic("OpenAI halves GPT-6.3 Astra prices", { company: "openai", kind: "price_change", models: ["gpt-6-3-astra"], novelty: 0.9 }), INDEX, NOW);
    expect(d.action).toBe("update");
  });
});

describe("selection", () => {
  const ctx = (postsPublishedToday = 0) => ({ now: NOW, postsPublishedToday });

  it("picks the best qualifying topic; ties broken by id", () => {
    const a = topic("OpenAI launches GPT-7 Nova", { company: "openai", kind: "new_model", novelty: 0.9 });
    const b = topic("Anthropic launches Claude 7", { company: "anthropic", kind: "new_model", novelty: 0.9 });
    const s = selectTopic([b, a], INDEX, ctx());
    expect(s.chosen?.topic.id).toBe(a.id);
    expect(s.ranked.map((d) => d.topic.id)).toEqual([a.id, b.id]);
  });

  it("a quiet day publishes nothing rather than filler", () => {
    const weak = topic("A minor SDK note", { company: "unknownlab", kind: "other", novelty: 0.1 }, { createdAt: new Date(NOW.getTime() - 72 * HOUR) });
    const s = selectTopic([weak], INDEX, ctx());
    expect(s.chosen).toBeNull();
    expect(s.reason).toMatch(/no topic qualifies/);
  });

  it("evergreen only when nothing newsworthy qualified, with a gap and a stated contribution", () => {
    const vague = topic("What is a token", { kind: "evergreen", company: "openai" });
    const valuable = topic("Batch API discounts compared", { kind: "evergreen", company: "openai", value: "a table of batch discounts across three providers with a worked cost example" });
    expect(selectTopic([vague], INDEX, ctx()).chosen).toBeNull();
    const s = selectTopic([vague, valuable], INDEX, ctx());
    expect(s.chosen?.topic.id).toBe(valuable.id);
    expect(s.chosen?.action).toBe("new");
    // Not after a post was already published today.
    expect(selectTopic([valuable], INDEX, ctx(1)).chosen).toBeNull();
    // Not when news qualifies.
    const news = topic("OpenAI launches GPT-7 Nova", { company: "openai", kind: "new_model", novelty: 0.9 });
    expect(selectTopic([valuable, news], INDEX, ctx()).chosen?.topic.id).toBe(news.id);
  });

  it("daily cap: no more posts, but a tracked price change still goes through as entity-only", () => {
    const launch = topic("OpenAI launches GPT-7 Nova", { company: "openai", kind: "new_model", novelty: 0.9 });
    expect(selectTopic([launch], INDEX, ctx(2)).chosen).toBeNull();
    expect(selectTopic([launch], INDEX, ctx(2)).reason).toMatch(/daily post cap/);
    const price = topic("OpenAI halves GPT-6.3 Astra prices", { company: "openai", kind: "price_change", models: ["gpt-6-3-astra"], novelty: 0.9 });
    const s = selectTopic([launch, price], INDEX, ctx(2));
    expect(s.chosen?.topic.id).toBe(price.id);
    expect(s.chosen?.action).toBe("entity_only");
  });

  it("old topics that never qualified are expired", () => {
    const stale = topic("A minor SDK note", { kind: "other", novelty: 0 }, { createdAt: new Date(NOW.getTime() - 11 * 24 * HOUR) });
    expect(selectTopic([stale], INDEX, ctx()).expire).toEqual([stale.id]);
  });
});

/**
 * Task 4.T1, area 6: hub files through the content pipeline (fake runtime, real orchestrator,
 * real git publisher against a local bare remote). Hub changes outside the hub being refreshed
 * must be put back before the verifier sees anything, whatever the (fake) writer was told.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Orchestrator } from "../../src/orchestrator.js";
import { ContentPipeline } from "../../src/pipeline/index.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import { CONTENT_PROMPTS } from "../../src/roles/content-tasks.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, setup, type PubHarness } from "../publish-harness.js";
import { detailsFromSpec } from "../topic-spec.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const TODAY = "2026-12-22";
const SOURCE = "https://developers.openai.com/api/docs/pricing";
const HUB = "content/hubs/en/openai.mdx";
const HUB_TR = "content/hubs/tr/openai.mdx";
const A_HUB = "content/hubs/en/anthropic.mdx";
const A_HUB_TR = "content/hubs/tr/anthropic.mdx";
const POST = "content/posts/en/gpt-9-launch.mdx";
const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";
const MODEL = "content/entities/models/gpt-9.json";
const MODEL_JSON = `{\n  "id": "gpt-9",\n  "slug": "gpt-9",\n  "name": "GPT-9",\n  "companyId": "openai",\n  "status": "current",\n  "modalities": ["text"],\n  "pricing": { "inputPerMTok": 2, "outputPerMTok": 10, "currency": "USD", "asOf": "2026-12-01", "sourceUrl": "${SOURCE}" },\n  "priceHistory": [],\n  "summary": { "en": "x", "tr": "x" }\n}\n`;

const hub = (company: string, Name: string, day: string, extra = "") =>
  `---\nlang: en\ncompany: ${company}\nupdatedAt: ${day}\ndescription: "What ${Name} offers through its API, with prices and official links. Independent, not affiliated."\nsummary:\n  - "${Name} makes models and sells API access to them."\n  - "Model Ledger is an independent publication."\nsources:\n  - title: "${Name} API pricing"\n    url: "https://${company}.example/pricing"\n    publisher: "${Name}"\n    retrievedAt: ${day}\n  - title: "About ${Name}"\n    url: "https://${company}.example/about/"\n    publisher: "${Name}"\n    retrievedAt: ${day}\ndraft: false\n---\n\n${Name} makes models and sells API access to them, with keys, accounts and invoices for every organisation.${extra}\n\n## What ${Name} offers\n\nChat plans and a paid API billed separately, with its own keys, account and invoices for every organisation.\n\n## ${Name} and this site\n\nModel Ledger is an independent publication. It is not affiliated with ${Name}. ${Name}'s official website is ${company}.example.\n`;
const hubTr = (company: string, Name: string, day: string, extra = "") =>
  hub(company, Name, day, extra)
    .replace("lang: en", "lang: tr")
    .replace(`## ${Name} and this site\n\nModel Ledger is an independent publication. It is not affiliated with ${Name}.`, `## ${Name} ile bu sitenin ilişkisi\n\nModel Ledger bağımsız bir yayındır. ${Name} ile bir bağlantısı yoktur.`);
const post = () =>
  `---\ntitle: "GPT-9"\ntype: analysis\nsources:\n  - title: "OpenAI API pricing"\n    url: "${SOURCE}"\n    retrievedAt: ${TODAY}\n---\nGPT-9 costs $2 / $10 per million tokens.\n`;

const write = (rel: string, content: string): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: rel, content } });
const report = (files: string[]) => ({
  status: "written",
  files: files.map((p) => ({ path: p, change: "updated" })),
  sources: [{ url: SOURCE, retrievedAt: TODAY, usedFor: "price" }],
  claims: [],
  entityChanges: [],
  doubts: [],
  injectionNotices: [],
});
const approve = { verdict: "approved", reasons: [], claimChecks: [], injectionAttempts: [] };
const roleOf = (req: RuntimeRequest) => /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";
const blocks = (prompt: string) => [...prompt.matchAll(/<untrusted_data id="([0-9a-f]{18})"[^>]*>([\s\S]*?)<\/untrusted_data id="\1">/g)];

function seed(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(h.other, rel)), { recursive: true });
    fs.writeFileSync(path.join(h.other, rel), content);
  }
  git(h.other, "add", ".");
  git(h.other, "commit", "-qm", "seed content");
  git(h.other, "push", "-q", "origin", "main");
}

const remoteFile = (rel: string): string | null => {
  try {
    return git(h.remote, "show", `main:${rel}`);
  } catch {
    return null;
  }
};

function harness(writer: Array<() => FakeStep[]>) {
  let w = -1;
  const verifiers: RuntimeRequest[] = [];
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    if (role === "writer") return [{ kind: "cost", usd: 0.5 }, ...(writer[++w] ?? writer[writer.length - 1]!)()];
    if (role === "verifier") {
      verifiers.push(req);
      return [{ kind: "cost", usd: 0.1 }, { kind: "output", structured: approve }];
    }
    return [{ kind: "output", text: "ok" }];
  });
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: false, timeZone: "UTC", instanceId: "p4hub", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: () => NOW });
  const publisher = new GitPublisher({ config: h.config, repoDir: h.work, roles: roles(), store: h.store, notifier: h.notifier, dryRun: false, gates: h.gates, clock: () => NOW, useLock: false, onGitCommand: (a) => h.commands.push([...a]) });
  const pipeline = new ContentPipeline({
    verdicts: "legacy-test-only",
    orchestrator: orch,
    publisher,
    store: h.store,
    notifier: h.notifier,
    config: { instanceId: "p4hub", dryRun: false, timeZone: "UTC" },
    clock: () => NOW,
    prompts: CONTENT_PROMPTS,
    selection: {},
    hubs: { refresh: { enabled: true, maxAgeDays: 30 } },
  });
  const manifest = (i = 0) => JSON.parse(blocks(verifiers[i]!.prompt).find((b) => b[0]!.includes("review-manifest"))![2]!) as Array<{ path: string; kind: string }>;
  return { pipeline, verifiers, manifest };
}

const rejectedHubEvents = async () => (await h.store.recentEvents(500, "hub_change_rejected")).map((e) => e.details as { path: string; reasons: string[] });

/** OpenAI's hub is the oldest, so it is the one refreshed; Anthropic's is stale too. */
const SEED = () => ({
  "content/entities/companies/openai.json": '{"id":"openai","slug":"openai","name":"OpenAI","website":"https://openai.com"}\n',
  [MODEL]: MODEL_JSON,
  [HUB]: hub("openai", "OpenAI", "2026-10-01"),
  [HUB_TR]: hubTr("openai", "OpenAI", "2026-10-01"),
  [A_HUB]: hub("anthropic", "Anthropic", "2026-11-01"),
  [A_HUB_TR]: hubTr("anthropic", "Anthropic", "2026-11-01"),
});

describe("P4 area 6: hubs through the pipeline", () => {
  it("two hubs plus a post in one hub run: the post is put back, both hubs of the refreshed company are verified and published", async () => {
    seed(SEED());
    const p = harness([() => [write(HUB, hub("openai", "OpenAI", TODAY, " New.")), write(HUB_TR, hubTr("openai", "OpenAI", TODAY, " Yeni.")), write(POST, post()), write(POST_TR, post()), { kind: "output", structured: report([HUB, HUB_TR, POST, POST_TR]) }]]);
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", action: "hub_refresh" });
    expect(p.manifest().map((m) => m.path).sort()).toEqual([HUB, HUB_TR].sort());
    expect(remoteFile(POST)).toBeNull();
    expect(remoteFile(POST_TR)).toBeNull();
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
    expect(remoteFile(HUB)).toContain(" New.");
    expect((await h.store.recentEvents(500, "post_change_reverted")).map((e) => (e.details as { path: string }).path).sort()).toEqual([POST, POST_TR].sort());
  });

  it("a hub run that edits all four hub files (two companies) exceeds the 2-hub run limit: the whole run is rolled back, verifier never asked", async () => {
    seed(SEED());
    const p = harness([() => [write(HUB, hub("openai", "OpenAI", TODAY, " New.")), write(HUB_TR, hubTr("openai", "OpenAI", TODAY)), write(A_HUB, hub("anthropic", "Anthropic", TODAY, " Smuggled.")), write(A_HUB_TR, hubTr("anthropic", "Anthropic", TODAY, " Kaçak.")), { kind: "output", structured: report([HUB, HUB_TR]) }]]);
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "requeued", action: "hub_refresh" });
    expect(p.verifiers).toHaveLength(0);
    const v = (await h.store.recentEvents(500, "tree_violation"))[0]!.details as { violations: string[]; rolledBack: boolean };
    expect(v).toMatchObject({ rolledBack: true, violations: [expect.stringMatching(/4 hub files .* more than the limit of 2/)] });
    for (const f of [HUB, A_HUB, A_HUB_TR]) expect(fs.readFileSync(path.join(h.work, f), "utf8")).not.toMatch(/New\.|Smuggled|Kaçak/);
    expect(remoteFile(A_HUB)).not.toContain("Smuggled");
  });

  it("a hub run that edits one target hub and ANOTHER company's hub (within the limit): the other is put back ('not the hub being refreshed')", async () => {
    seed(SEED());
    const p = harness([() => [write(HUB, hub("openai", "OpenAI", TODAY, " New.")), write(A_HUB, hub("anthropic", "Anthropic", TODAY, " Smuggled.")), { kind: "output", structured: report([HUB]) }]]);
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", action: "hub_refresh" });
    const ev = await rejectedHubEvents();
    expect(ev.map((e) => e.path)).toEqual([A_HUB]);
    expect(ev[0]!.reasons).toEqual(["not the hub being refreshed"]);
    expect(p.manifest().map((m) => m.path)).toEqual([HUB]);
    expect(remoteFile(A_HUB)).not.toContain("Smuggled");
    expect(remoteFile(HUB)).toContain(" New.");
    expect(fs.readFileSync(path.join(h.work, A_HUB), "utf8")).not.toContain("Smuggled");
  });

  it("a hub run whose only changes are to another company's hub produces no acceptable hub change (requeued, verifier never asked)", async () => {
    seed(SEED());
    const p = harness([() => [write(A_HUB, hub("anthropic", "Anthropic", TODAY, " Smuggled.")), { kind: "output", structured: report([A_HUB]) }]]);
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(out.reason).toMatch(/no acceptable hub change/);
    expect(p.verifiers).toHaveLength(0);
    expect(remoteFile(A_HUB)).not.toContain("Smuggled");
  });

  it("a hub run that creates a hub for a new company: the new file is removed before verification", async () => {
    seed(SEED());
    const NEW = "content/hubs/en/newco.mdx";
    const p = harness([() => [write(HUB, hub("openai", "OpenAI", TODAY, " New.")), write(NEW, hub("newco", "NewCo", TODAY)), { kind: "output", structured: report([HUB]) }]]);
    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    expect(p.manifest().map((m) => m.path)).not.toContain(NEW);
    expect(remoteFile(NEW)).toBeNull();
    expect(fs.existsSync(path.join(h.work, NEW))).toBe(false);
  });

  it("a news run that deletes a hub and edits the other language: both hub changes are put back, the post is published", async () => {
    seed(SEED());
    await h.store.enqueueTopic({ title: "OpenAI launches GPT-10", summary: "new flagship", score: 80, dedupeKey: "gpt10", sourceItemIds: [1], now: new Date(NOW.getTime() - 3_600_000), details: detailsFromSpec({ kind: "new_model", company: "openai", novelty: 0.9 }, new Date(NOW.getTime() - 3_600_000), ["gpt-9"]) });
    const p = harness([() => [write(POST, post()), write(POST_TR, post()), { kind: "tool", toolName: "Bash", input: { command: `rm ${HUB}` } }, write(HUB_TR, hubTr("openai", "OpenAI", TODAY, " Kaçak.")), { kind: "output", structured: report([POST, POST_TR]) }]]);
    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    expect(remoteFile(HUB)).toContain("updatedAt: 2026-10-01");
    expect(remoteFile(HUB_TR)).not.toContain("Kaçak");
    expect(fs.existsSync(path.join(h.work, HUB))).toBe(true);
    expect(p.manifest().every((m) => m.kind !== "hub")).toBe(true);
  });

  it("an entity-only run cannot change a hub either", async () => {
    seed(SEED());
    await h.store.enqueueTopic({ title: "GPT-9 price cut", summary: "price change", score: 80, dedupeKey: "gpt9-price", sourceItemIds: [1], now: new Date(NOW.getTime() - 3_600_000), details: detailsFromSpec({ kind: "price_change", company: "openai", novelty: 0.9, entityUpdate: true }, new Date(NOW.getTime() - 3_600_000), ["gpt-9"]) });
    const p = harness([() => [write(MODEL, MODEL_JSON.replace('"asOf": "2026-12-01"', `"asOf": "${TODAY}"`)), write(HUB, hub("openai", "OpenAI", TODAY, " Smuggled.")), { kind: "output", structured: report([MODEL]) }]]);
    const out = await p.pipeline.run();
    expect(remoteFile(HUB)).not.toContain("Smuggled");
    if (p.verifiers.length > 0) expect(p.manifest().every((m) => m.kind !== "hub")).toBe(true);
    expect(JSON.stringify(await rejectedHubEvents())).toMatch(/hub overviews change only in a hub refresh/);
    expect(["published", "requeued", "dry_run"]).toContain(out.status);
  });
});

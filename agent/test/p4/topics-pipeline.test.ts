/**
 * P4 (task 4.T1), area 2 at the pipeline level: a queue of only below-threshold topics falls
 * through to the hub refresh (or does nothing), and the hub refresh runs at most once a day.
 * Real orchestrator, real git publisher against a local bare remote, fake roles.
 * Tests titled P4-nn and marked `it.fails` document a known defect.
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
import type { TopicDetails } from "../../src/topics/details.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, setup, type PubHarness } from "../publish-harness.js";
import { detailsFromSpec } from "../topic-spec.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const HUB = (lang: "en" | "tr", company: string, day: string) =>
  `---\nlang: ${lang}\ncompany: ${company}\nupdatedAt: ${day}\ndescription: "Hub."\nsources:\n  - title: "Pricing"\n    url: "https://${company}.example.com/pricing"\n    retrievedAt: ${day}\ndraft: false\n---\n\nAbout ${company}.\n`;

function seed(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(h.other, rel)), { recursive: true });
    fs.writeFileSync(path.join(h.other, rel), content);
  }
  git(h.other, "add", ".");
  git(h.other, "commit", "-qm", "seed hubs");
  git(h.other, "push", "-q", "origin", "main");
}

const abandon = { status: "abandoned", abandonReason: "nothing material changed", files: [], sources: [], claims: [], entityChanges: [], doubts: [], injectionNotices: [] };
const roleOf = (req: RuntimeRequest) => /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";

function harness(clock: { now: Date }, opts: { hubs?: boolean } = {}) {
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    requests.push({ role, req });
    if (role === "writer") return [{ kind: "cost", usd: 0.2 }, { kind: "output", structured: abandon }] as FakeStep[];
    return [{ kind: "cost", usd: 0.1 }, { kind: "output", structured: { verdict: "approved", reasons: [] } }] as FakeStep[];
  });
  const now = () => clock.now;
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: false, timeZone: "UTC", instanceId: "p4", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: now });
  const publisher = new GitPublisher({ config: h.config, repoDir: h.work, roles: roles(), store: h.store, notifier: h.notifier, dryRun: false, gates: h.gates, clock: now, useLock: false });
  const pipeline = new ContentPipeline({
    verdicts: "legacy-test-only",
    orchestrator: orch,
    publisher,
    store: h.store,
    notifier: h.notifier,
    config: { instanceId: "p4", dryRun: false, timeZone: "UTC" },
    clock: now,
    prompts: CONTENT_PROMPTS,
    selection: {},
    hubs: opts.hubs === false ? null : { refresh: { enabled: true, maxAgeDays: 30 } },
  });
  return { pipeline, writers: () => requests.filter((r) => r.role === "writer") };
}

async function lowTopic(title: string, at: Date) {
  return (await h.store.enqueueTopic({ title, summary: "minor", score: 10, dedupeKey: title, sourceItemIds: [], now: at, details: detailsFromSpec({ kind: "other", company: "somebody", novelty: 0.1 }, at, []) }))!;
}

const hubSelections = async () => (await h.store.recentEvents(500, "topic_selected")).filter((e) => (e.details as { action?: string }).action === "hub_refresh");

describe("P4 pipeline: below-threshold queue", () => {
  it("only below-threshold topics: the pipeline falls through to a hub refresh and leaves the news topics queued and unclaimed", async () => {
    seed({ "content/hubs/en/openai.mdx": HUB("en", "openai", "2026-10-01"), "content/hubs/tr/openai.mdx": HUB("tr", "openai", "2026-10-01") });
    const clock = { now: new Date("2026-12-22T10:00:00Z") };
    const a = await lowTopic("minor thing A", new Date("2026-12-22T08:00:00Z"));
    const b = await lowTopic("minor thing B", new Date("2026-12-22T09:00:00Z"));
    const p = harness(clock);
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "abandoned", action: "hub_refresh" });
    expect(await hubSelections()).toHaveLength(1);
    for (const t of [a, b]) expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 0, claimedBy: null });
  });

  it("only below-threshold topics and no hub due (or hubs off): nothing runs, no model call, nothing claimed", async () => {
    const clock = { now: new Date("2026-12-22T10:00:00Z") };
    const a = await lowTopic("minor thing A", new Date("2026-12-22T08:00:00Z"));
    for (const hubs of [true, false]) {
      const p = harness(clock, { hubs });
      const out = await p.pipeline.run();
      expect(out.status).toBe("no_topic");
      expect(out.reason).toMatch(/no topic qualifies/);
      expect(p.writers()).toHaveLength(0);
      expect(await h.store.getTopic(a.id)).toMatchObject({ status: "queued", attempts: 0 });
    }
  });
});

describe("P4 pipeline: hub refresh at most once a day", () => {
  const hubDetails = (company: string, at: Date): TopicDetails => ({
    ...detailsFromSpec({}, at, []),
    origin: "hub_refresh",
    company,
    changeKind: "hub_refresh",
    hub: { company, reason: "stale", updatedAt: "2026-10-01", changedSources: [] },
  });

  it("a hub refresh abandoned today blocks a second one the same day, and the next day another may start", async () => {
    seed({ "content/hubs/en/openai.mdx": HUB("en", "openai", "2026-10-01"), "content/hubs/en/anthropic.mdx": HUB("en", "anthropic", "2026-10-01") });
    const clock = { now: new Date("2026-12-22T10:00:00Z") };
    const p = harness(clock);
    expect(await p.pipeline.run()).toMatchObject({ status: "abandoned", action: "hub_refresh" });
    clock.now = new Date("2026-12-22T16:00:00Z");
    expect((await p.pipeline.run()).status).toBe("no_topic");
    expect(p.writers()).toHaveLength(1);
    clock.now = new Date("2026-12-23T10:00:00Z");
    expect(await p.pipeline.run()).toMatchObject({ action: "hub_refresh" });
    expect(p.writers()).toHaveLength(2);
  });

  it("P4-08 a hub refresh carried over from yesterday and finished today still counts: no second hub refresh starts today", async () => {
    // selectHubRefresh() counts only hub topics CREATED today. A refresh queued yesterday (e.g.
    // released by a shutdown) is resumed and finished today; the next run then starts a new
    // one the same day: two hub refresh writer runs in one day.
    seed({ "content/hubs/en/openai.mdx": HUB("en", "openai", "2026-10-01"), "content/hubs/en/anthropic.mdx": HUB("en", "anthropic", "2026-10-01") });
    const yesterday = new Date("2026-12-21T22:00:00Z");
    await h.store.enqueueTopic({ title: "Hub refresh: openai", summary: "stale", score: 0, dedupeKey: "hub|openai|2026-12-21", sourceItemIds: [], now: yesterday, details: hubDetails("openai", yesterday) });
    const clock = { now: new Date("2026-12-22T09:00:00Z") };
    const p = harness(clock);
    expect(await p.pipeline.run()).toMatchObject({ status: "abandoned", action: "hub_refresh" }); // the resumed one
    clock.now = new Date("2026-12-22T15:00:00Z");
    const second = await p.pipeline.run();
    expect(second.status).toBe("no_topic");
    expect(p.writers()).toHaveLength(1);
  });
});

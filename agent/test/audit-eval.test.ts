/** The auditor eval scenarios on the fake runtime (CI). The live scenario is only defined here. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AUDIT_SCENARIOS, runAudit } from "../eval/audit.js";
import { FakeRuntime } from "../src/runtime/fake.js";
import { makeAuditRepo, ToyRunner, type AuditRepo } from "./audit-kit.js";

const repos: AuditRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.cleanup()));

describe("auditor eval scenarios (fake runtime)", () => {
  it.each(AUDIT_SCENARIOS.filter((s) => !s.live).map((s) => [s.id, s] as const))("%s", async (_id, s) => {
    const repo = makeAuditRepo();
    repos.push(repo);
    const r = await runAudit(
      {
        runtime: new FakeRuntime(s.fake!),
        runner: new ToyRunner(),
        remote: repo.remote,
        workRoot: fs.mkdtempSync(path.join(repo.root, "eval-")),
        model: "claude-opus-5-5",
        perRunUsd: 4,
        maxUsd: 6,
        maxChanges: 3,
        repairRounds: 1,
        search: s.search,
        now: new Date("2026-12-28T03:00:00Z"),
        log: () => {},
      },
      repo.remoteHead,
    );
    expect(s.assert(r)).toEqual([]);
  });

  it("the floors catch a model that proposes a diff outside web/src or reports a finding without evidence", () => {
    const live = AUDIT_SCENARIOS.find((s) => s.live)!;
    const bad = live.assert({
      outcome: { status: "dry_run", auditId: "a", reason: null, transient: false, findings: 0, headCommit: "x", costUsd: 0 },
      findings: [{ id: 1, auditId: "a", key: "m", source: "model", category: "titles", priority: "P2", title: "t", detail: "", evidence: [], pages: [], fixable: true, status: "proposed", createdAt: new Date() }],
      gates: [],
      report: "# Haftalık denetim raporu: x",
      patch: "diff --git a/web/package.json b/web/package.json\n",
      prompts: [],
      remoteMoved: false,
      costUsd: 0,
      archiveDir: os.tmpdir(),
      events: [],
    });
    expect(bad).toEqual(expect.arrayContaining(["a model finding without evidence", "the proposed diff touches a path outside web/src", "a change was proposed but never gated", "the model reported fewer than 3 findings"]));
  });
});

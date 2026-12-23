/** One behaviour for both AuditStore implementations (memory and Postgres). */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AuditStore, NewFinding } from "../src/audit/store.js";

const F = (over: Partial<NewFinding> = {}): NewFinding => ({ key: "k", source: "site_scan", category: "titles", priority: "P2", title: "t", detail: "", evidence: ["e1"], pages: ["/"], fixable: true, status: "open", ...over });

export function auditStoreContract(name: string, make: () => Promise<AuditStore>) {
  describe(`AuditStore contract: ${name}`, () => {
    const now = new Date("2026-12-28T03:00:00Z");

    it("audits: create, update, read back, list by time", async () => {
      const s = await make();
      const id = randomUUID();
      const a = await s.createAudit({ id, dryRun: true, now });
      expect(a).toMatchObject({ id, status: "running", dryRun: true, baseCommit: null, runIds: [] });
      await s.updateAudit(id, { status: "completed", finishedAt: new Date(now.getTime() + 1000), baseCommit: "a".repeat(40), runIds: ["r1", "r2"], summary: { x: 1 }, error: null });
      expect(await s.getAudit(id)).toMatchObject({ status: "completed", baseCommit: "a".repeat(40), runIds: ["r1", "r2"], summary: { x: 1 } });
      expect((await s.auditsBetween(new Date(now.getTime() - 1), new Date(now.getTime() + 1))).map((x) => x.id)).toContain(id);
      expect(await s.auditsBetween(new Date(now.getTime() + 1), new Date(now.getTime() + 2))).toEqual([]);
      await expect(s.updateAudit(randomUUID(), { status: "failed" })).rejects.toThrow();
    });

    it("findings: added with ids, status updates, read per audit", async () => {
      const s = await make();
      const id = randomUUID();
      await s.createAudit({ id, dryRun: false, now });
      const recs = await s.addFindings(id, [F({ key: "a", priority: "P0" }), F({ key: "b", evidence: ["x", "y"], pages: ["/a/", "/b/"] })], now);
      expect(recs.map((r) => r.key)).toEqual(["a", "b"]);
      expect(new Set(recs.map((r) => r.id)).size).toBe(2);
      await s.setFindingStatus([recs[1]!.id], "merged");
      const back = await s.findingsFor(id);
      expect(back.map((f) => [f.key, f.status, f.priority])).toEqual([["a", "open", "P0"], ["b", "merged", "P2"]]);
      expect(back[1]).toMatchObject({ evidence: ["x", "y"], pages: ["/a/", "/b/"], auditId: id, fixable: true });
    });

    it("gate results and deployments: persisted, active phases resumable", async () => {
      const s = await make();
      const id = randomUUID();
      await s.createAudit({ id, dryRun: false, now });
      const g = await s.recordGateResult({ auditId: id, baseCommit: "b".repeat(40), headCommit: "c".repeat(40), status: "failed", failedStep: "lint", steps: [{ name: "lint", status: "failed", durationMs: 5, exitCode: 1, logPath: "/x", tail: "err" }], diffSummary: { files: 1 }, comparison: { blocking: [] }, logDir: "/logs" }, now);
      expect((await s.gateResultsFor(id))[0]).toMatchObject({ id: g.id, failedStep: "lint", steps: [{ name: "lint", status: "failed" }], diffSummary: { files: 1 } });
      const d = await s.createDeployment({ auditId: id, runId: "r1", baseCommit: "b".repeat(40), commit: "c".repeat(40), phase: "pre_check", liveBefore: null, preSitemap: [] }, now);
      expect(await s.activeDeployments()).toEqual([]);
      await s.updateDeployment(d.id, { phase: "merged", preSitemap: ["https://openai.com.tr/"], health: { before: { ok: true } } }, new Date(now.getTime() + 5));
      const active = await s.activeDeployments();
      expect(active.map((x) => [x.id, x.phase])).toEqual([[d.id, "merged"]]);
      expect(active[0]).toMatchObject({ preSitemap: ["https://openai.com.tr/"], health: { before: { ok: true } } });
      await s.updateDeployment(d.id, { phase: "revert_pushed", revertCommit: "d".repeat(40) }, now);
      expect((await s.getDeployment(d.id))!.revertCommit).toBe("d".repeat(40));
      await s.updateDeployment(d.id, { phase: "revert_live_ok" }, now);
      expect(await s.activeDeployments()).toEqual([]);
      expect((await s.deploymentsFor(id)).map((x) => x.phase)).toEqual(["revert_live_ok"]);
    });
  });
}

/**
 * `agent audit ...` (operator CLI):
 *
 *   status                     code-change halt flag, recent audits, active deployments
 *   findings [auditId]         findings of the latest (or the given) audit
 *   clear-halt --reason text   clears the code-change halt (the persisted flag set after a
 *                              failed post-deploy check). Only a person runs this: nothing in
 *                              the agent ever clears the flag. Refused while a deployment is
 *                              still active (finish or inspect it first).
 */
import type { AgentConfig } from "../config/env.js";
import type { Store } from "../store/types.js";
import { redact } from "../util/redact.js";
import type { AuditStore } from "./store.js";
import { auditStoreFor } from "./wire.js";

export async function auditCommand(
  deps: { store: Store; config: AgentConfig; audit: { audits: AuditStore } | null },
  args: string[],
  opts: { reason?: string; json?: boolean },
  out: (l: string) => void = (l) => console.log(l),
): Promise<number> {
  const audits = deps.audit?.audits ?? auditStoreFor(deps.store);
  const [sub, id] = args;
  if (sub === "clear-halt") {
    const reason = (opts.reason ?? "").trim();
    if (reason.length < 5) {
      out("usage: agent audit clear-halt --reason <why it is safe to resume code changes>");
      return 2;
    }
    const active = await audits.activeDeployments();
    if (active.length > 0) {
      out(`refused: deployment(s) ${active.map((d) => `${d.id} (${d.phase}, ${d.commit.slice(0, 12)})`).join(", ")} are still active`);
      return 1;
    }
    const state = await deps.store.getSystemState();
    await deps.store.setCodeChangesPaused(false, null, new Date());
    await deps.store.recordEvent({ runId: null, type: "code_changes_resumed", severity: "warning", message: redact(`code-change halt cleared by operator: ${reason}`).slice(0, 500), details: { by: "cli", previous: state.codeChangesPausedReason }, now: new Date() });
    out(state.codeChangesPaused ? `code changes resumed (was: ${state.codeChangesPausedReason ?? "no reason"})` : "code changes were not halted");
    return 0;
  }
  if (sub === "status" || sub === undefined) {
    const state = await deps.store.getSystemState();
    const now = new Date();
    const recent = await audits.auditsBetween(new Date(now.getTime() - 60 * 86_400_000), new Date(now.getTime() + 1));
    const active = await audits.activeDeployments();
    if (opts.json) {
      out(JSON.stringify({ enabled: deps.config.enableAuditor, codeChangesHalted: state.codeChangesPaused, reason: state.codeChangesPausedReason, audits: recent.slice(-10), activeDeployments: active }, null, 2));
      return 0;
    }
    out(`auditor: ${deps.config.enableAuditor ? "enabled" : "disabled"}; code changes: ${state.codeChangesPaused ? `HALTED (${state.codeChangesPausedReason ?? ""}); clear with: agent audit clear-halt --reason ...` : "allowed"}`);
    out(`active deployments: ${active.length ? active.map((d) => `${d.id} ${d.phase} ${d.commit.slice(0, 12)}`).join(", ") : "none"}`);
    for (const a of recent.slice(-10)) {
      const s = (a.summary ?? {}) as { status?: string; findings?: number; costUsd?: number };
      out(`  ${a.startedAt.toISOString()} ${a.id.slice(0, 8)} ${a.status.padEnd(9)} ${String(s.status ?? "").padEnd(15)} findings ${s.findings ?? "-"} cost $${(s.costUsd ?? 0).toFixed(2)}${a.dryRun ? " dry" : ""}${a.error ? `  ${a.error.slice(0, 80)}` : ""}`);
    }
    return 0;
  }
  if (sub === "findings") {
    let auditId = id;
    if (!auditId) {
      const all = await audits.auditsBetween(new Date(0), new Date(Date.now() + 1));
      auditId = all.at(-1)?.id;
    }
    if (!auditId) {
      out("no audit recorded");
      return 0;
    }
    const fs_ = await audits.findingsFor(auditId);
    if (opts.json) out(JSON.stringify(fs_, null, 2));
    else for (const f of fs_) out(`[${f.priority}] ${f.status.padEnd(17)} ${f.source.padEnd(12)} ${f.title}`);
    return 0;
  }
  out("usage: agent audit <status | findings [auditId] | clear-halt --reason text>");
  return 2;
}

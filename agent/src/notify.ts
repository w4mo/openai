/**
 * Notifications for the operator. Console now; email/Telegram implement the same
 * interface later. Notifiers must never throw into the orchestrator.
 */
import { redact } from "./util/redact.js";

export type NotifyEvent =
  | { type: "daily_cap_reached"; role: string; spentUsd: number; capUsd: number }
  | { type: "monthly_cap_reached"; spentUsd: number; capUsd: number }
  | { type: "run_budget_exceeded"; runId: string; role: string; costUsd: number; capUsd: number }
  | { type: "run_violation"; runId: string; role: string; paths: string[]; restored: boolean }
  | { type: "run_failed"; runId: string; role: string; error: string }
  | { type: "system_halted"; reason: string }
  | { type: "job_failed"; job: string; error: string }
  | { type: "publish_failed"; runId: string | null; role: string; reason: string }
  | { type: "code_change_reverted"; runId: string | null; sha: string; revertSha: string | null; reason: string }
  | { type: "api_unreachable"; role: string; reason: "network" | "auth"; consecutive: number; error: string }
  | { type: "topic_abandoned"; topicId: number; title: string; attempts: number; reason: string }
  | { type: "draft_rejected"; topicId: number; title: string; reasons: string[] }
  // Auditor (code pipeline)
  | { type: "code_changes_halted"; commit: string; reason: string }
  | { type: "audit_revert_failed"; commit: string; reason: string }
  | { type: "site_unhealthy"; phase: "before_merge" | "after_revert"; commit: string | null; failures: string[] }
  | { type: "audit_completed"; auditId: string; status: string; findings: number; p0: number; change: string | null; dryRun: boolean };

export interface Notifier {
  notify(event: NotifyEvent): Promise<void>;
}

export class ConsoleNotifier implements Notifier {
  constructor(private readonly write: (line: string) => void = (l) => console.error(l)) {}

  async notify(event: NotifyEvent): Promise<void> {
    this.write(redact(`[notify] ${event.type} ${JSON.stringify(event)}`));
  }
}

/** Collects events; used by tests. */
export class MemoryNotifier implements Notifier {
  readonly events: NotifyEvent[] = [];
  async notify(event: NotifyEvent): Promise<void> {
    this.events.push(event);
  }
}

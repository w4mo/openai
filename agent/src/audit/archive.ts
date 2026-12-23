/**
 * Audit archive: every audit run's evidence kept outside the clones (dry run: what it WOULD
 * have merged). One directory per audit:
 *
 *   <dir>/audit/<date>-<id8>/summary.json       status, commits, costs, gate and deploy outcome
 *   <dir>/audit/<date>-<id8>/findings.json      every finding (deterministic + model)
 *   <dir>/audit/<date>-<id8>/model-output.json  the model's structured output (each round)
 *   <dir>/audit/<date>-<id8>/change.patch       the diff it proposed (git diff base..head)
 *   <dir>/audit/<date>-<id8>/gate.json          gate steps, diff policy and comparison
 *   <dir>/audit/<date>-<id8>/report.md          the Turkish weekly report
 * Nothing here is committed, served or read by a model.
 */
import fs from "node:fs";
import path from "node:path";
import { redact } from "../util/redact.js";

export class AuditArchive {
  constructor(readonly dir: string) {}

  folder(date: string, auditId: string): string {
    const d = path.join(this.dir, "audit", `${date}-${auditId.slice(0, 8)}`);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  write(date: string, auditId: string, name: string, content: unknown): string {
    if (!/^[a-z0-9][a-z0-9._-]{0,60}$/.test(name)) throw new Error(`bad archive file name ${name}`);
    const file = path.join(this.folder(date, auditId), name);
    fs.writeFileSync(file, redact(typeof content === "string" ? content : JSON.stringify(content, null, 2)));
    return file;
  }
}

/**
 * CLI commands for the source registry and the scout.
 *
 *   agent sources list                       registered sources, state and last check
 *   agent sources check <id> [--dry-run]     fetch one source now (ignores its schedule); no model call
 *   agent sources sync                       load data/sources.json into the database (idempotent)
 *   agent sources enable|disable <id>        operator switch; sync never re-enables a disabled source
 *   agent scout [--dry-run] [--no-llm]       one scout pass; --dry-run writes nothing and shows what would be queued
 */
import { SafeFetcher } from "../sources/fetcher.js";
import { RobotsCache } from "../sources/robots.js";
import { checkSource } from "../sources/detect.js";
import { loadRegistry, syncRegistry } from "../sources/registry.js";
import { sourceStateFor } from "../sources/state.js";
import type { Store } from "../store/types.js";
import { redact } from "../util/redact.js";
import { runScout, type ScoutDeps } from "./run.js";

const iso = (d: Date | null): string => (d ? d.toISOString().slice(0, 16).replace("T", " ") : "-");

export async function sourcesCommand(deps: { store: Store }, args: string[], opts: { dryRun: boolean }): Promise<number> {
  const { store } = deps;
  const state = sourceStateFor(store);
  const [sub, id] = args;
  if (sub === "sync") {
    const s = await syncRegistry(store, loadRegistry(), state);
    console.log(`sources sync: ${s.added.length} added, ${s.updated.length} updated, ${s.disabled.length} disabled, ${s.reenabled.length} re-enabled, ${s.unchanged} unchanged`);
    for (const [label, list] of [["added", s.added], ["updated", s.updated], ["disabled", s.disabled], ["re-enabled", s.reenabled]] as const) {
      if (list.length) console.log(`  ${label}: ${list.join(", ")}`);
    }
    return 0;
  }
  const metas = new Map((await state.listMeta()).map((m) => [m.registryId, m]));
  const sources = await store.listSources();
  const byId = new Map(sources.map((s) => [s.id, s]));
  if (sub === "list" || sub === undefined) {
    if (metas.size === 0) console.log("no sources registered; run `agent sources sync`");
    for (const m of [...metas.values()].sort((a, b) => a.sourceId - b.sourceId)) {
      const s = byId.get(m.sourceId);
      if (!s) continue;
      const status = !s.enabled ? `disabled${m.disabledReason ? ` (${m.disabledReason})` : ""}` : s.consecutiveFailures > 0 ? `failing x${s.consecutiveFailures}` : s.lastSuccessAt ? "ok" : "new";
      console.log(
        `${m.registryId.padEnd(34)} ${m.company.padEnd(10)} ${m.category.padEnd(14)} ${m.method.padEnd(5)} ${m.priority.padEnd(6)} ${status.padEnd(18)} last ${iso(s.lastCheckedAt)}  next ${iso(m.nextCheckAt)}${s.lastError ? `  ${redact(s.lastError).slice(0, 80)}` : ""}`,
      );
    }
    return 0;
  }
  if (sub === "enable" || sub === "disable") {
    const m = id ? metas.get(id) : undefined;
    if (!m) {
      console.error(`usage: agent sources ${sub} <registry id> (see \`agent sources list\`)`);
      return 2;
    }
    await store.setSourceEnabled(m.sourceId, sub === "enable");
    await state.patchFetchState(m.sourceId, { disabledReason: sub === "enable" ? null : "operator" });
    console.log(`${m.registryId}: ${sub}d`);
    return 0;
  }
  if (sub === "check") {
    const m = id ? metas.get(id) : undefined;
    const s = m ? byId.get(m.sourceId) : undefined;
    if (!m || !s) {
      console.error("usage: agent sources check <registry id> [--dry-run]");
      return 2;
    }
    const fetcher = new SafeFetcher();
    const r = await checkSource({ fetcher, robots: new RobotsCache(fetcher), store, state, now: () => new Date() }, s, m, { dryRun: opts.dryRun });
    console.log(redact(JSON.stringify({ source: m.registryId, url: s.url, finalUrl: r.finalUrl, ...r.detail, error: r.error, dryRun: opts.dryRun }, null, 2)));
    if (r.change?.diff) {
      const d = r.change.diff;
      console.log(`diff: +${d.addedTotal} -${d.removedTotal}${d.truncated ? " (truncated)" : ""}${d.bulk ? " (bulk)" : ""}`);
      for (const l of d.removed.slice(0, 20)) console.log(`- ${l.slice(0, 200)}`);
      for (const l of d.added.slice(0, 20)) console.log(`+ ${l.slice(0, 200)}`);
    }
    for (const i of r.change?.items ?? []) console.log(`new entry: ${i.title} (${i.link})`);
    return r.detail.outcome === "failed" ? 1 : 0;
  }
  console.error("usage: agent sources <list | check <id> [--dry-run] | sync | enable <id> | disable <id>>");
  return 2;
}

export async function scoutCommand(deps: ScoutDeps, opts: { dryRun: boolean; noLlm?: boolean; force?: boolean }): Promise<number> {
  const r = await runScout(deps, opts);
  const tag = opts.dryRun ? "[dry run: nothing written] " : "";
  console.log(`${tag}scan: ${r.scan.checked} checked of ${r.scan.due} due (${r.scan.enabledSources} enabled, ${r.scan.deferred} deferred)`);
  for (const c of r.scan.results) {
    const d = c.detail;
    console.log(`  ${c.registryId.padEnd(34)} ${d.outcome.padEnd(12)} http ${String(d.httpStatus ?? "-").padEnd(4)} ${String(d.bytes ?? "-").padStart(8)} B ${String(d.durationMs).padStart(5)} ms${c.error ? `  ${redact(c.error).slice(0, 100)}` : ""}`);
  }
  console.log(`changes waiting for the model: ${r.pendingAtStart}; model calls: ${r.llmCalls}${opts.noLlm ? " (skipped, --no-llm)" : ""}; cost $${r.costUsd.toFixed(4)}`);
  for (const o of r.outcomes) {
    console.log(`  ${o.action.action.toUpperCase().padEnd(14)} [${o.candidate.score}] ${o.candidate.company} / ${o.candidate.changeKind}: ${o.candidate.title}`);
    for (const f of o.candidate.facts) console.log(`      "${f.quote.slice(0, 160)}"  ${f.sourceUrl}`);
    console.log(`      key ${o.action.key}`);
  }
  for (const d of r.dropped) console.log(`  dropped: ${d.title}: ${d.reason}`);
  for (const n of r.notes) console.log(`  note: ${redact(n)}`);
  for (const e of r.errors) console.error(`  error: ${redact(e)}`);
  console.log(`still pending: ${r.pendingLeft}`);
  return r.errors.length > 0 ? 1 : 0;
}

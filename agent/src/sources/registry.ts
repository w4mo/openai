/**
 * Source registry: the typed seed file (agent/data/sources.json) and its idempotent sync
 * into the `sources` table (+ source_state).
 *
 * Rules: upsert by URL; a source that is disabled in the database stays disabled (sync never
 * turns a source on, except one the sync itself switched off because it left the file and
 * has now returned); removing a source from the file disables it, nothing is deleted;
 * `enabled: false` in the file disables. Running sync twice changes nothing the second time.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Store } from "../store/types.js";
import { sourceStateFor, type RegistryFields, type SourceMeta, type SourceStateStore } from "./state.js";
import { canonicalUrl, RegistryFileSchema, type SourceDef } from "./types.js";

export const DEFAULT_REGISTRY_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/sources.json");

export class RegistryError extends Error {}

export function parseRegistry(json: string, origin = "sources.json"): SourceDef[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    throw new RegistryError(`${origin}: invalid JSON: ${(e as Error).message}`);
  }
  const parsed = RegistryFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RegistryError(`${origin}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data.sources;
}

export function loadRegistry(file = DEFAULT_REGISTRY_PATH): SourceDef[] {
  return parseRegistry(fs.readFileSync(file, "utf8"), file);
}

/** Company entity ids under content/entities/companies (for validation hints and the scout prompt). */
export function trackedCompanyIds(repoDir: string): string[] {
  const dir = path.join(repoDir, "content", "entities", "companies");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}

export interface SyncSummary {
  added: string[];
  updated: string[];
  disabled: string[];
  reenabled: string[];
  unchanged: number;
}

const fieldsOf = (d: SourceDef, inRegistry: boolean): RegistryFields => ({
  registryId: d.id,
  company: d.company,
  category: d.kind,
  method: d.method,
  priority: d.priority,
  frequency: d.frequency,
  notes: d.notes,
  inRegistry,
});

const sameFields = (m: SourceMeta, f: RegistryFields): boolean =>
  m.registryId === f.registryId && m.company === f.company && m.category === f.category && m.method === f.method && m.priority === f.priority && m.frequency === f.frequency && m.notes === f.notes && m.inRegistry === f.inRegistry;

export async function syncRegistry(store: Store, defs: readonly SourceDef[], state: SourceStateStore = sourceStateFor(store)): Promise<SyncSummary> {
  const summary: SyncSummary = { added: [], updated: [], disabled: [], reenabled: [], unchanged: 0 };
  const before = new Map((await state.listMeta()).map((m) => [m.sourceId, m]));
  const wanted = new Set<number>();

  for (const def of defs) {
    const url = canonicalUrl(def.url);
    const existingSource = (await store.listSources()).find((s) => s.url === url);
    // The same registry id pointing at a new URL: retire the old row first (its id is unique).
    for (const m of before.values()) {
      if (m.registryId === def.id && m.sourceId !== existingSource?.id) {
        await state.upsertMeta(m.sourceId, { ...m, registryId: `${def.id}~moved~${m.sourceId}`, inRegistry: false });
        if ((await store.listSources()).find((s) => s.id === m.sourceId)?.enabled) await store.setSourceEnabled(m.sourceId, false);
        await state.patchFetchState(m.sourceId, { disabledReason: "removed" });
        summary.disabled.push(m.registryId);
      }
    }
    const rec = await store.upsertSource({ kind: def.method === "feed" ? "rss" : "page", url, name: `${def.company}: ${def.id}` });
    wanted.add(rec.id);
    const fields = fieldsOf(def, true);
    const prev = before.get(rec.id);
    const isNew = !existingSource || !prev;
    if (!prev || !sameFields(prev, fields)) {
      await state.upsertMeta(rec.id, fields);
      if (isNew) summary.added.push(def.id);
      else summary.updated.push(def.id);
    } else summary.unchanged += 1;

    const enabledNow = existingSource ? existingSource.enabled : true;
    if (!def.enabled) {
      if (enabledNow) {
        await store.setSourceEnabled(rec.id, false);
        await state.patchFetchState(rec.id, { disabledReason: "operator" });
        summary.disabled.push(def.id);
      }
    } else if (!enabledNow && prev?.disabledReason === "removed") {
      await store.setSourceEnabled(rec.id, true);
      await state.patchFetchState(rec.id, { disabledReason: null });
      summary.reenabled.push(def.id);
    }
  }

  const sources = await store.listSources();
  for (const m of (await state.listMeta()).filter((x) => x.inRegistry && !wanted.has(x.sourceId))) {
    await state.upsertMeta(m.sourceId, { ...m, inRegistry: false });
    if (sources.find((s) => s.id === m.sourceId)?.enabled) {
      await store.setSourceEnabled(m.sourceId, false);
      await state.patchFetchState(m.sourceId, { disabledReason: "removed" });
      summary.disabled.push(m.registryId);
    }
  }
  return summary;
}

/**
 * Test shorthand for the persisted scout details (topics/details.ts): the scoring kind is
 * mapped back to the scout's change kind, novelty to the scout's importance level
 * (>= 0.75 high, >= 0.4 medium, else low), and models given by tracked id become tracked
 * entries (anything else an untracked name).
 */
import type { TopicDetails } from "../src/topics/details.js";

export interface Spec {
  company?: string;
  kind?: "new_model" | "price_change" | "deprecation" | "changelog" | "research" | "policy" | "evergreen" | "other";
  models?: string[];
  novelty?: number;
  value?: string;
  sourceUrls?: string[];
  entityUpdate?: boolean;
}

const SCOUT_KIND: Record<string, TopicDetails["changeKind"]> = { changelog: "capability_change", research: "research_release", policy: "policy_terms" };

export function detailsFromSpec(s: Spec, detectedAt: Date, trackedIds: readonly string[]): TopicDetails {
  const n = s.novelty ?? 0.5;
  const ids = new Set(trackedIds);
  const kind = s.kind ?? "other";
  return {
    origin: "scout",
    company: s.company ?? null,
    changeKind: SCOUT_KIND[kind] ?? (kind as TopicDetails["changeKind"]),
    brief: "",
    models: (s.models ?? []).map((m) => (ids.has(m) ? { entityId: m, name: m, isNew: false } : { entityId: null, name: m, isNew: true })),
    importance: { level: n >= 0.75 ? "high" : n >= 0.4 ? "medium" : "low", reasons: [] },
    entityUpdate: { needed: s.entityUpdate ?? false, entityIds: s.entityUpdate ? (s.models ?? []) : [], note: "" },
    sourceUrls: s.sourceUrls ?? [],
    detectedAt: detectedAt.toISOString(),
    ...(s.value ? { value: s.value } : {}),
  };
}

/**
 * Structured topic details: what the scout knew about a change when it queued the topic,
 * persisted next to the topic (topics_queue.company, .change_kind, .details; migration 005)
 * so that scoring and the writer's task builder read fields, never the rendered summary.
 *
 *   origin        "scout" (a detected change), "hub_refresh" (selection's hub upkeep) or
 *                 "manual" (operator / tests)
 *   company       lowercase company id, or null when unknown
 *   changeKind    the scout's kind of change (scout/schema.ts CHANGE_KINDS) or "hub_refresh"
 *   brief         the scout's plain one- or two-sentence summary (the stored `summary` column
 *                 additionally carries the fixed human-readable layout with evidence)
 *   models        models the change concerns: tracked entity id when it matched, else the
 *                 name as written on the page (isNew)
 *   importance    the scout's level and reasons
 *   entityUpdate  whether tracked entity data needs updating, and which ids
 *   sourceUrls    every source URL a verified fact cited (merged across scans)
 *   detectedAt    ISO time the change was first detected
 *   hub           hub refresh only: the company and why the refresh was chosen
 *
 * Everything here came from a model (except hub and origin): it is untrusted data. It is
 * validated on the way in and again on the way out of the store (parseTopicDetails), and
 * the writer receives it only inside an untrusted data block.
 */
import { z } from "zod";
import { CHANGE_KINDS as SCOUT_CHANGE_KINDS, IMPORTANCE_LEVELS } from "../scout/schema.js";

export const TOPIC_CHANGE_KINDS = [...SCOUT_CHANGE_KINDS, "hub_refresh", "evergreen"] as const;
export type TopicChangeKind = (typeof TOPIC_CHANGE_KINDS)[number];

const text = (max: number) => z.string().transform((s) => s.slice(0, max));

export const TopicDetailsSchema = z.object({
  origin: z.enum(["scout", "hub_refresh", "manual"]),
  company: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable(),
  changeKind: z.enum(TOPIC_CHANGE_KINDS),
  brief: text(600),
  models: z.array(z.object({ entityId: z.string().max(100).nullable(), name: text(80), isNew: z.boolean() })).max(12),
  importance: z.object({ level: z.enum(IMPORTANCE_LEVELS), reasons: z.array(text(200)).max(6) }),
  entityUpdate: z.object({ needed: z.boolean(), entityIds: z.array(z.string().max(100)).max(12), note: text(300) }),
  sourceUrls: z.array(z.string().max(500)).max(30),
  detectedAt: z.string().refine((s) => Number.isFinite(Date.parse(s)), "must be an ISO date"),
  /** Evergreen topics only: what the post would add that no single source provides. */
  value: text(400).optional(),
  hub: z
    .object({
      company: z.string().regex(/^[a-z0-9-]{1,40}$/),
      reason: z.enum(["source_changed", "stale"]),
      /** The hub's updatedAt when the refresh was chosen. */
      updatedAt: z.string().nullable(),
      /** Registry ids of the company's sources that changed materially (source_changed). */
      changedSources: z.array(z.string().max(100)).max(20),
    })
    .optional(),
});

export type TopicDetails = z.output<typeof TopicDetailsSchema>;

/** Validated details, or null when absent or malformed (a malformed row is treated as legacy). */
export function parseTopicDetails(raw: unknown): TopicDetails | null {
  if (raw === null || raw === undefined) return null;
  const v = typeof raw === "string" ? safeJson(raw) : raw;
  const r = TopicDetailsSchema.safeParse(v);
  return r.success ? r.data : null;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

const LEVEL_RANK = { low: 0, medium: 1, high: 2 } as const;

/** Details after merging a later observation of the same change into an earlier one. */
export function mergeTopicDetails(a: TopicDetails, b: TopicDetails): TopicDetails {
  const models = [...a.models];
  for (const m of b.models) {
    const key = m.entityId ?? m.name.toLowerCase();
    if (!models.some((x) => (x.entityId ?? x.name.toLowerCase()) === key)) models.push(m);
  }
  const importance = LEVEL_RANK[b.importance.level] > LEVEL_RANK[a.importance.level] ? b.importance : a.importance;
  return {
    ...a,
    company: a.company ?? b.company,
    models: models.slice(0, 12),
    importance,
    entityUpdate: {
      needed: a.entityUpdate.needed || b.entityUpdate.needed,
      entityIds: [...new Set([...a.entityUpdate.entityIds, ...b.entityUpdate.entityIds])].slice(0, 12),
      note: a.entityUpdate.note || b.entityUpdate.note,
    },
    sourceUrls: [...new Set([...a.sourceUrls, ...b.sourceUrls])].slice(0, 30),
    detectedAt: Date.parse(a.detectedAt) <= Date.parse(b.detectedAt) ? a.detectedAt : b.detectedAt,
  };
}

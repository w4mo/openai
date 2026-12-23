/**
 * Topic selection (task 4.2): a deterministic score over queued topics and a decision per
 * topic between three actions:
 *
 *   new          write a new post (EN + TR), plus any entity data the change requires
 *   update       update an existing post that already covers the subject (keep its slug and
 *                translationKey, bump updatedAt), plus entity data; chosen instead of a new
 *                post whenever writing one would cannibalise (the gate rejects near-duplicates)
 *   entity_only  change tracked entity data only (e.g. a price change with nothing more to say);
 *                still goes through the verifier like everything else
 *
 * score = 100 x novelty factor x (weighted sum of five signals in [0, 1]):
 *   importance   by kind of change (new model > price change > deprecation > policy > ...)
 *   company      configurable weight per company, OpenAI highest (the site's target query)
 *   freshness    exponential decay with a half-life since the change was detected
 *                (evergreen topics do not decay: they get a fixed value)
 *   entity       1 when tracked entity data must change (a price, a status, a new model of a
 *                tracked company), else 0
 *   gap          1 when no existing post covers the subject, 0.5 when only an older or
 *                broader one does, 0 when a post on exactly this subject exists
 * novelty factor = 0.5 + 0.5 x novelty (the scout's 0..1 estimate; 0.5 when unknown).
 *
 * Per day (in the configured time zone) at most `dailyPostCap` topics with a post are
 * published (spec: 1 to 2 a day). Entity-only updates do not count against it. Topics below
 * `minScore` are never written: a quiet day publishes nothing rather than filler. Evergreen
 * topics are considered only when nothing newsworthy qualifies and no post was published
 * that day, and only with a real gap and a stated original contribution (`value`).
 * Queued topics older than `maxAgeDays` that never qualified are expired.
 *
 * Signals come from the topic's persisted structured details (topics/details.ts: company,
 * change kind, models, importance, entity update, detection time) for every scout topic;
 * only legacy topics without details fall back to heuristics over title and summary.
 */
import type { TopicRecord } from "../store/types.js";
import type { TopicChangeKind } from "./details.js";
import type { ContentIndex, IndexedModel, IndexedPost } from "./content-index.js";
import { say } from "../reasons/catalog.js";

export const CHANGE_KINDS = ["new_model", "price_change", "deprecation", "changelog", "research", "policy", "evergreen", "other"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export type TopicAction = "new" | "update" | "entity_only" | "hub_refresh";

/** The scout's kinds of change (scout/schema.ts) mapped to the kinds scoring weighs. */
export const KIND_FROM_DETAILS: Record<TopicChangeKind, ChangeKind> = {
  new_model: "new_model",
  price_change: "price_change",
  deprecation: "deprecation",
  capability_change: "changelog",
  policy_terms: "policy",
  research_release: "research",
  outage_incident: "other",
  other: "other",
  evergreen: "evergreen",
  // Hub refreshes are selected separately (topics/hubs.ts); never ranked as news.
  hub_refresh: "other",
};

/** Novelty (0..1) from the scout's importance level. */
export const NOVELTY_FROM_IMPORTANCE = { low: 0.25, medium: 0.6, high: 0.9 } as const;

export interface TopicSignals {
  company: string | null;
  kind: ChangeKind;
  sourceUrls: string[];
  detectedAt: Date;
  novelty: number;
  /** Tracked model ids the topic concerns. */
  models: string[];
  /** Models named by the source that are not tracked yet (names as written). */
  newModels: string[];
  /** The scout said tracked entity data needs updating (and named a tracked id or company). */
  entityUpdateNeeded: boolean;
  value: string | null;
  /** True when signals came from the persisted structured details (false: legacy heuristics over the title). */
  structured: boolean;
}

export interface ScoringConfig {
  companyWeights: Record<string, number>;
  defaultCompanyWeight: number;
  kindImportance: Record<ChangeKind, number>;
  weights: { importance: number; company: number; freshness: number; entity: number; gap: number };
  freshnessHalfLifeHours: number;
  /** Freshness value used for evergreen topics (they do not decay). */
  evergreenFreshness: number;
  /** Below this nothing is written. */
  minScore: number;
  /** Evergreen topics need at least this score (and a gap and a value statement). */
  evergreenMinScore: number;
  dailyPostCap: number;
  /** Below this novelty a price change or deprecation of a tracked model is entity-only. */
  entityOnlyNoveltyBelow: number;
  /** An existing post on the same subject younger than this is updated, not duplicated. */
  cannibalDays: number;
  /** Queued topics older than this are expired. */
  maxAgeDays: number;
}

export const DEFAULT_SCORING: ScoringConfig = {
  companyWeights: { openai: 1, anthropic: 0.8, google: 0.75, moonshot: 0.55 },
  defaultCompanyWeight: 0.45,
  kindImportance: { new_model: 1, price_change: 0.9, deprecation: 0.75, policy: 0.55, changelog: 0.45, research: 0.4, evergreen: 0.4, other: 0.25 },
  weights: { importance: 0.3, company: 0.2, freshness: 0.2, entity: 0.15, gap: 0.15 },
  freshnessHalfLifeHours: 36,
  evergreenFreshness: 0.5,
  minScore: 45,
  evergreenMinScore: 40,
  dailyPostCap: 2,
  entityOnlyNoveltyBelow: 0.35,
  cannibalDays: 120,
  maxAgeDays: 10,
};

export interface ScoreBreakdown {
  importance: number;
  company: number;
  freshness: number;
  entity: number;
  gap: number;
  noveltyFactor: number;
}

export interface TopicDecision {
  topic: TopicRecord;
  signals: TopicSignals;
  score: number;
  breakdown: ScoreBreakdown;
  action: TopicAction;
  /** For "update": the translationKey of the post to update, and its files. */
  target: { translationKey: string; paths: string[] } | null;
  /** Posts on the same subject (any age), for the writer's context. */
  related: string[];
  why: string;
}

export interface Selection {
  /** The topic to work on now, or null. */
  chosen: TopicDecision | null;
  /** Why nothing was chosen (null when something was). */
  reason: string | null;
  /** Every queued topic, scored, best first. */
  ranked: TopicDecision[];
  /** Topic ids to expire (too old, never qualified). */
  expire: number[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

const KIND_PATTERNS: Array<[ChangeKind, RegExp]> = [
  ["deprecation", /\b(deprecat\w*|retir(e|es|ed|ement|ing)|sunset\w*|shut(ting)? down|end of life|discontinu\w*|kullanımdan kaldır\w*)/i],
  ["price_change", /\b(price|prices|pricing|cheaper|price cut|discount|per million tokens|fiyat\w*|indirim\w*|\$\d)/i],
  ["new_model", /\b(launch\w*|releas\w*|introduc\w*|unveil\w*|announc\w*|now available|new model|generally available|preview|duyur\w*|tanıt\w*|yayınla\w*)/i],
  ["policy", /\b(policy|policies|terms of (use|service)|usage polic\w*|safety framework|regulat\w*|politika\w*)/i],
  ["research", /\b(paper|research|study|arxiv|system card|technical report|makale|araştırma)/i],
  ["changelog", /\b(changelog|api update|sdk|endpoint|rate limit|parameter|deprecated parameter)/i],
];

/** Legacy topics only (no structured details): heuristics read the title and summary. */
function textOf(t: TopicRecord): string {
  return `${t.title}\n${t.summary ?? ""}`;
}

/** Exact, case-sensitive mention of a name (word-ish boundaries, as the site's auto-linker). */
export function mentions(text: string, name: string): boolean {
  if (!name) return false;
  let from = 0;
  for (;;) {
    const i = text.indexOf(name, from);
    if (i < 0) return false;
    const before = text[i - 1] ?? " ";
    const after = text[i + name.length] ?? " ";
    const glued = (c: string, next?: string) => /[\p{L}\p{N}_]/u.test(c) || ((c === "." || c === "-") && /[\p{L}\p{N}]/u.test(next ?? ""));
    if (!glued(before) && !glued(after, text[i + name.length + 1])) return true;
    from = i + 1;
  }
}

function modelIdsIn(text: string, idx: ContentIndex): string[] {
  const out = new Set<string>();
  // Longest names first, so "GPT-6.3 Astra" is not also counted as "GPT-6".
  const names = idx.models.flatMap((m) => [m.name, ...m.aliases].map((n) => ({ n, id: m.id }))).sort((a, b) => b.n.length - a.n.length);
  let rest = text;
  for (const { n, id } of names) {
    if (mentions(rest, n)) {
      out.add(id);
      rest = rest.split(n).join(" ");
    }
  }
  return [...out].sort();
}

function companyIn(text: string, idx: ContentIndex, models: readonly string[]): string | null {
  for (const c of idx.companies) if ([c.name, ...c.aliases].some((n) => mentions(text, n))) return c.id;
  const fromModel = idx.models.find((m) => models.includes(m.id))?.companyId;
  return fromModel || null;
}

/**
 * Signals for a topic. A topic with persisted details (every scout topic since migration 005)
 * is scored from those fields only; legacy topics without details fall back to heuristics
 * over title and summary.
 */
export function signalsOf(t: TopicRecord, idx: ContentIndex): TopicSignals {
  const d = t.details ?? null;
  if (d) {
    const tracked = new Set(idx.models.map((m) => m.id));
    const models = [...new Set(d.models.flatMap((m) => (m.entityId && tracked.has(m.entityId) ? [m.entityId] : [])))].sort();
    const newModels = [...new Set(d.models.filter((m) => !(m.entityId && tracked.has(m.entityId))).map((m) => m.name))];
    const company = d.company && d.company !== "industry" ? d.company : (idx.models.find((m) => models.includes(m.id))?.companyId ?? null);
    const known = (id: string) => tracked.has(id) || idx.companies.some((c) => c.id === id);
    const detected = new Date(d.detectedAt);
    return {
      company,
      kind: KIND_FROM_DETAILS[d.changeKind],
      sourceUrls: [...d.sourceUrls],
      detectedAt: Number.isNaN(detected.getTime()) ? t.createdAt : detected,
      novelty: NOVELTY_FROM_IMPORTANCE[d.importance.level],
      models,
      newModels,
      entityUpdateNeeded: d.entityUpdate.needed && d.entityUpdate.entityIds.some(known),
      value: d.value?.trim() ? d.value.trim() : null,
      structured: true,
    };
  }
  const text = textOf(t);
  const models = modelIdsIn(text, idx);
  return {
    company: companyIn(text, idx, models),
    kind: KIND_PATTERNS.find(([, re]) => re.test(text))?.[0] ?? "other",
    sourceUrls: [],
    detectedAt: t.createdAt,
    novelty: 0.5,
    models,
    newModels: [],
    entityUpdateNeeded: false,
    value: null,
    structured: false,
  };
}

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}.]+/u)
      .filter((w) => w.length > 2),
  );

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}

/**
 * Whether a title names one of the given models: its full name, an alias, or the last word of
 * the name that has letters ("Sol" for "GPT-6.2 Sol", "Opus" for "Claude Opus 5.6"), the way a
 * title lists a family ("Astra, Sol, Terra and Luna").
 */
function titleNamesOf(modelIds: readonly string[], idx: ContentIndex): (title: string) => boolean {
  const names = idx.models
    .filter((m) => modelIds.includes(m.id))
    .flatMap((m) => {
      const short = m.name.split(/\s+/).filter((w) => /\p{L}{3,}/u.test(w)).at(-1);
      return [m.name, ...m.aliases, ...(short ? [short] : [])];
    });
  return (title) => names.some((n) => mentions(title, n));
}

interface Coverage {
  gap: number;
  /** A post on exactly this subject (update target), English version preferred. */
  exact: IndexedPost | null;
  related: IndexedPost[];
}

/** How well existing posts already cover the topic. */
export function coverageOf(t: TopicRecord, sig: TopicSignals, idx: ContentIndex, now: Date, cfg: ScoringConfig): Coverage {
  const tw = words(t.title);
  const related = idx.posts.filter(
    (p) => (sig.models.length > 0 && sig.models.some((m) => p.models.includes(m))) || (sig.company !== null && p.companies.includes(sig.company) && jaccard(tw, words(p.title)) >= 0.25),
  );
  const recent = (p: IndexedPost) => {
    const at = Date.parse(p.updatedAt || p.publishedAt);
    return Number.isFinite(at) && now.getTime() - at <= cfg.cannibalDays * DAY;
  };
  // Exact subject: same model set (a post that is ABOUT these models: it lists them and at most
  // two others, and its title names one of them), or a very similar title for the same company.
  // A guide that merely lists two current models (an API-key how-to) is related, not the subject.
  const titleNames = titleNamesOf(sig.models, idx);
  const exact = related
    .filter((p) => recent(p))
    .filter(
      (p) =>
        (sig.models.length > 0 && sig.models.every((m) => p.models.includes(m)) && p.models.length <= sig.models.length + 2 && titleNames(p.title)) ||
        jaccard(tw, words(p.title)) >= 0.5,
    )
    // The closest subject first: fewest models beyond the topic's, then the most similar
    // title, then the English version, then the most recently updated.
    .sort(
      (a, b) =>
        Math.abs(a.models.length - sig.models.length) - Math.abs(b.models.length - sig.models.length) ||
        jaccard(tw, words(b.title)) - jaccard(tw, words(a.title)) ||
        (a.lang === b.lang ? 0 : a.lang === "en" ? -1 : 1) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const gap = exact.length > 0 ? 0 : related.length > 0 ? 0.5 : 1;
  return { gap, exact: exact[0] ?? null, related };
}

function needsEntityChange(sig: TopicSignals, idx: ContentIndex): boolean {
  if (sig.entityUpdateNeeded) return true;
  const tracked = (id: string) => idx.models.some((m: IndexedModel) => m.id === id);
  if (sig.kind === "price_change" || sig.kind === "deprecation") return sig.models.some(tracked);
  if (sig.kind === "new_model") return sig.company !== null && idx.companies.some((c) => c.id === sig.company);
  return false;
}

/** Scores one topic and decides its action (ignoring the daily cap). */
export function decide(t: TopicRecord, idx: ContentIndex, now: Date, cfg: ScoringConfig = DEFAULT_SCORING): TopicDecision {
  const sig = signalsOf(t, idx);
  const cov = coverageOf(t, sig, idx, now, cfg);
  const entity = needsEntityChange(sig, idx);
  const ageHours = Math.max(0, (now.getTime() - sig.detectedAt.getTime()) / HOUR);
  const breakdown: ScoreBreakdown = {
    importance: clamp01(cfg.kindImportance[sig.kind]),
    company: clamp01(sig.company ? (cfg.companyWeights[sig.company] ?? cfg.defaultCompanyWeight) : cfg.defaultCompanyWeight * 0.5),
    freshness: sig.kind === "evergreen" ? cfg.evergreenFreshness : clamp01(Math.pow(0.5, ageHours / cfg.freshnessHalfLifeHours)),
    entity: entity ? 1 : 0,
    gap: cov.gap,
    noveltyFactor: 0.5 + 0.5 * sig.novelty,
  };
  const w = cfg.weights;
  const sum = w.importance * breakdown.importance + w.company * breakdown.company + w.freshness * breakdown.freshness + w.entity * breakdown.entity + w.gap * breakdown.gap;
  const total = w.importance + w.company + w.freshness + w.entity + w.gap;
  const score = round2((100 * breakdown.noveltyFactor * sum) / total);

  let action: TopicAction = "new";
  let why: string;
  const target = cov.exact
    ? { translationKey: cov.exact.translationKey, paths: idx.posts.filter((p) => p.translationKey === cov.exact!.translationKey).map((p) => p.path).sort() }
    : null;
  if ((sig.kind === "price_change" || sig.kind === "deprecation") && entity && sig.novelty < cfg.entityOnlyNoveltyBelow) {
    action = "entity_only";
    why = say("topic/entity-only-low-novelty", { kind: sig.kind, novelty: sig.novelty });
  } else if (target) {
    action = "update";
    why = say("topic/update-existing", { key: target.translationKey });
  } else {
    why = cov.related.length > 0 ? say("topic/new-related", { count: cov.related.length }) : say("topic/new-uncovered");
  }
  return { topic: t, signals: sig, score, breakdown, action, target: action === "update" ? target : null, related: [...new Set(cov.related.map((p) => p.path))].sort(), why };
}

export interface SelectionContext {
  now: Date;
  /** Topics with a post (new or update) published today, in the configured time zone. */
  postsPublishedToday: number;
}

/**
 * Picks at most one topic to work on now. Deterministic: same queue, index and context,
 * same answer (ties broken by topic id).
 */
export function selectTopic(queued: readonly TopicRecord[], idx: ContentIndex, ctx: SelectionContext, cfg: ScoringConfig = DEFAULT_SCORING): Selection {
  const ranked = queued
    // Hub refreshes are chosen by topics/hubs.ts, never ranked as news.
    .filter((t) => t.status === "queued" && t.details?.changeKind !== "hub_refresh")
    .map((t) => decide(t, idx, ctx.now, cfg))
    .sort((a, b) => b.score - a.score || a.topic.id - b.topic.id);
  const capReached = ctx.postsPublishedToday >= cfg.dailyPostCap;
  const qualifies = (d: TopicDecision) => d.score >= cfg.minScore;
  const expire = ranked
    .filter((d) => !qualifies(d) && ctx.now.getTime() - d.topic.createdAt.getTime() > cfg.maxAgeDays * DAY)
    .map((d) => d.topic.id);

  const news = ranked.filter((d) => d.signals.kind !== "evergreen" && qualifies(d));
  if (capReached) {
    // Only data upkeep is still allowed: a price change or deprecation becomes entity-only.
    const upkeep = news.find((d) => d.action === "entity_only" || ((d.signals.kind === "price_change" || d.signals.kind === "deprecation") && d.breakdown.entity === 1));
    if (upkeep) return { chosen: { ...upkeep, action: "entity_only", target: null, why: say("topic/entity-only-daily-cap", { cap: cfg.dailyPostCap }) }, reason: null, ranked, expire };
    return { chosen: null, reason: say("topic/daily-cap-reached", { published: ctx.postsPublishedToday, cap: cfg.dailyPostCap }), ranked, expire };
  }
  if (news.length > 0) return { chosen: news[0]!, reason: null, ranked, expire };

  if (ctx.postsPublishedToday === 0) {
    const evergreen = ranked.find((d) => d.signals.kind === "evergreen" && d.score >= cfg.evergreenMinScore && d.breakdown.gap === 1 && d.signals.value !== null);
    if (evergreen) return { chosen: { ...evergreen, action: "new", target: null, why: say("topic/evergreen", { contribution: evergreen.signals.value ?? "" }) }, reason: null, ranked, expire };
  }
  const best = ranked[0];
  return {
    chosen: null,
    reason: best ? say("topic/none-qualifies", { id: best.topic.id, score: best.score, min: cfg.minScore }) : say("topic/queue-empty"),
    ranked,
    expire,
  };
}

import type { Company, Model } from "../schemas";
import type { World } from "./types";

export interface EntityRef {
  kind: "model" | "company";
  id: string;
  /** Surface forms found in prose (case-sensitive, word-bounded). */
  forms: string[];
}

export interface Mention {
  /**
   * The entity named here. For a short form shared by several models ("Astra" from "GPT-6 Astra" and
   * "GPT-6.3 Astra") this is set only when the context picks exactly one of them; otherwise it is undefined
   * and `candidates` says what the word may mean.
   */
  entity?: EntityRef;
  /**
   * What the surface may refer to, sorted by id. One entry when resolved. For a shared short form: the
   * post's listed models that carry it (several = any of them), or none when no listed model carries it
   * (ambiguous: the mention still marks a model being named, but must not be checked against any one).
   */
  candidates: EntityRef[];
  /** The matched text. */
  form: string;
  index: number;
  end: number;
}

/** Context for resolving shared short forms: the post's frontmatter `models`. */
export interface MentionContext {
  models?: readonly string[];
}

export interface FindOptions {
  kinds?: ("model" | "company")[];
  context?: MentionContext;
  /** Keep mentions of a shared short form that the context cannot resolve (no candidates). Default false. */
  keepUnresolved?: boolean;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Exact forms (name, id, slug, aliases) and the short form derived from the name, if any. */
function modelForms(m: Model & { aliases?: string[] }): { exact: string[]; short?: string } {
  const exact = new Set<string>([m.name, m.id, m.slug]);
  for (const a of m.aliases ?? []) exact.add(a);
  const tokens = m.name.split(/\s+/);
  let short: string | undefined;
  if (tokens.length > 1) {
    const rest = tokens.slice(1).join(" ");
    // "GPT-6 Luna" -> "Luna", "Claude Opus 5.6" -> "Opus 5.6". Skip forms starting with a digit ("4 Carbon").
    if (rest.length >= 3 && !/^\d/.test(rest) && !exact.has(rest)) short = rest;
  }
  return { exact: [...exact], short };
}

function companyForms(c: Company & { aliases?: string[] }): string[] {
  const forms = new Set<string>([c.name]);
  const first = c.name.split(/\s+/)[0]!;
  if (first.length >= 4) forms.add(first);
  for (const a of c.aliases ?? []) forms.add(a);
  return [...forms];
}

/** A surface form: either one entity, or a short form shared by several models (sorted by id). */
type Target = { entity: EntityRef } | { shared: EntityRef[] };

interface Index {
  entities: EntityRef[];
  re: RegExp;
  byForm: Map<string, Target>;
  /** Id-like forms ("kimi-k3"), for API ids that extend one ("kimi-k3.1-pro-highspeed"). */
  idForms: string[];
}

/** A form written like an API id: lowercase letters and digits joined by "-", "." or "_". */
const ID_LIKE = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;
/** An API-id-like token in text. */
const ID_TOKEN = /(?<![\p{L}\p{N}._-])[a-z0-9]+(?:[._-][a-z0-9]+)+(?![\p{L}\p{N}]|[._-][\p{L}\p{N}])/gu;

const cache = new WeakMap<World, Index>();

function indexOf(world: World): Index {
  let idx = cache.get(world);
  if (idx) return idx;
  const models = world.models.map((m) => ({ ref: { kind: "model" as const, id: m.id, forms: [] as string[] }, ...modelForms(m) }));
  const companies = world.companies.map((c) => ({ kind: "company" as const, id: c.id, forms: companyForms(c) }));

  // Exact forms (names, ids, slugs, aliases) keep their old precedence: a model's form beats a company's.
  const exact = new Map<string, EntityRef>();
  for (const c of companies) for (const f of c.forms) if (!exact.has(f)) exact.set(f, c);
  for (const m of models) {
    m.ref.forms.push(...m.exact);
    for (const f of m.exact) exact.set(f, m.ref);
  }
  // Short forms: only where no exact form (of any entity) claims the surface. Several owners = shared.
  const short = new Map<string, EntityRef[]>();
  for (const m of models) {
    if (!m.short) continue;
    m.ref.forms.push(m.short);
    const owners = short.get(m.short) ?? [];
    owners.push(m.ref);
    short.set(m.short, owners);
  }

  const byForm = new Map<string, Target>();
  for (const [f, owners] of short) {
    // A model's exact form (name, alias) beats another model's short form; a short form beats a company form, as before.
    if (exact.get(f)?.kind === "model") continue;
    byForm.set(f, owners.length === 1 ? { entity: owners[0]! } : { shared: [...owners].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) });
  }
  for (const [f, e] of exact) if (!byForm.has(f)) byForm.set(f, { entity: e });

  // Longest forms first so "Claude Opus 5.6" wins over "Opus 5.6". A form never matches inside a longer
  // identifier: not before ".1" or "-2" ("Kimi K3" in "Kimi K3.1"), and an id-like form (lowercase, digits,
  // "-" / "." / "_": "kimi-k3") not before any "-x" / ".x" / "_x" ("kimi-k3.1-pro-highspeed", "kimi-k3-turbo").
  const forms = [...byForm.keys()].sort((a, b) => b.length - a.length);
  const alt = forms.map((f) => `${escapeRe(f)}${ID_LIKE.test(f) ? "(?![._-][\\p{L}\\p{N}])" : ""}`);
  const re = forms.length ? new RegExp(`(?<![\\p{L}\\p{N}._-])(?:${alt.join("|")})(?![\\p{L}\\p{N}]|[._-]\\p{N})`, "gu") : /(?!)/g;
  const idForms = forms.filter((f) => ID_LIKE.test(f));
  idx = { entities: [...models.map((m) => m.ref), ...companies], re, byForm, idForms };
  cache.set(world, idx);
  return idx;
}

/**
 * Tracked entities named in `text`, in order of appearance (overlapping shorter forms are dropped).
 *
 * A short form shared by several models ("Astra") is resolved from `context.models` (the post's frontmatter):
 * exactly one listed carrier = that model; several = all of them as candidates (`entity` undefined); none =
 * ambiguous, dropped unless `keepUnresolved`. Full names, ids, slugs and aliases resolve as always.
 * The result never depends on the order of the entity files.
 */
export function findMentions(world: World, text: string, options: FindOptions = {}): Mention[] {
  const { kinds = ["model", "company"], context, keepUnresolved = false } = options;
  const { re, byForm, idForms } = indexOf(world);
  const listed = new Set(context?.models ?? []);
  re.lastIndex = 0;
  const out: Mention[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const target = byForm.get(m[0]);
    if (!target) continue;
    const span = { form: m[0], index: m.index, end: m.index + m[0].length };
    if ("entity" in target) {
      if (kinds.includes(target.entity.kind)) out.push({ entity: target.entity, candidates: [target.entity], ...span });
      continue;
    }
    if (!kinds.includes("model")) continue;
    const candidates = target.shared.filter((e) => listed.has(e.id));
    if (candidates.length === 0 && !keepUnresolved) continue;
    out.push({ entity: candidates.length === 1 ? candidates[0] : undefined, candidates, ...span });
  }
  // An API id that extends a model's id ("kimi-k3.1-pro-highspeed") names no tracked model; kept as an
  // unresolved mention so that a price next to it is not handed to another model named in the sentence.
  if (keepUnresolved && kinds.includes("model") && idForms.length) {
    for (const t of text.matchAll(ID_TOKEN)) {
      const index = t.index!;
      const end = index + t[0].length;
      if (byForm.has(t[0]) || out.some((m) => m.index < end && m.end > index)) continue;
      if (!idForms.some((f) => t[0].startsWith(f) && /[._-]/.test(t[0][f.length] ?? ""))) continue;
      out.push({ entity: undefined, candidates: [], form: t[0], index, end });
    }
    out.sort((a, b) => a.index - b.index);
  }
  return out;
}

/** A stable key for "which entity (or set of candidates) this mention names". */
export function mentionKey(m: Mention): string {
  return m.entity ? m.entity.id : `${m.form}?${m.candidates.map((c) => c.id).join("|")}`;
}

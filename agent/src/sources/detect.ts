/**
 * Deterministic change detection for one source. No model is involved: this decides
 * whether anything worth showing to the scout LLM happened.
 *
 * Gates, in order, each recording a FAILED check (never "changed"):
 *   robots.txt, URL policy (every redirect hop), HTTP status, size/timeout, bot-challenge
 *   and login-wall pages, empty or collapsed bodies, non-feed bodies for feed sources.
 * Then, for feeds: new entries by GUID/link (source_items dedupes by URL hash). For pages:
 * normalised-text hash against the last accepted version; when it differs, a capped line
 * diff; a hash change with an empty diff (reordering, per-load noise the normaliser missed)
 * is "noise_only" and does not reach the model.
 */
import { createHash } from "node:crypto";
import type { SourceRecord, Store } from "../store/types.js";
import { collapsedComparedTo, detectBlockPage, diffLines, extractPage, extractPlain, MIN_PAGE_TEXT_CHARS, sha256, stripTracking } from "./extract.js";
import { entryIdentity, normalizeLink, parseFeed, FeedParseError } from "./feed.js";
import { FetchFailure, type SafeFetcher } from "./fetcher.js";
import { loadRegistry } from "./registry.js";
import type { RobotsCache } from "./robots.js";
import type { FetchStatePatch, SourceMeta, SourceStateStore } from "./state.js";
import type { CheckDetail, FailureKind, FeedEntry, PendingChange } from "./types.js";

export interface DetectDeps {
  fetcher: SafeFetcher;
  robots: RobotsCache;
  store: Store;
  state: SourceStateStore;
  now: () => Date;
  /** Extra hosts a source's redirects may lead to, by registry id. Default: `alternateHosts` in the bundled registry. */
  alternateHosts?: (registryId: string) => readonly string[];
  /** Feed entries published within this window are surfaced on a feed's first check. Default 48 h. */
  baselineWindowMs?: number;
  /** Most new feed entries handed to the scout from one check. Default 25. */
  maxNewItems?: number;
}

export interface CheckResult {
  sourceId: number;
  registryId: string;
  detail: CheckDetail;
  error: string | null;
  finalUrl: string | null;
  /** The change found by THIS check (already merged into the stored pending change unless dryRun). */
  change: PendingChange | null;
  /** What was written to fetch state (empty in dry runs). */
  patch: FetchStatePatch;
}

/** Minimum gap between checks of one source, by priority. High-priority sources are checked every scan. */
export const CHECK_INTERVAL_MS = { high: 0, normal: 6 * 3_600_000, low: 20 * 3_600_000 } as const;

/** Back-off after n consecutive failures: next scan, then 4 h, 8 h, capped at 12 h. A Retry-After header can lengthen it. */
export function failureDelayMs(consecutiveFailures: number, retryAfterMs: number | null = null): number {
  const base = consecutiveFailures <= 1 ? 0 : Math.min(12 * 3_600_000, 2 * 3_600_000 * 2 ** (consecutiveFailures - 1));
  return Math.max(base, retryAfterMs ?? 0);
}

/** A feed date further ahead than this is not believed (clock errors, scheduled posts). */
const FUTURE_DATE_SLACK_MS = 24 * 3_600_000;

const urlHash = (u: string): string => createHash("sha256").update(u).digest("hex");

/** Registry `alternateHosts` for a source: from the deps when given, else from the bundled registry (read once). */
let bundledAlternates: Map<string, readonly string[]> | null = null;
function alternateHostsOf(deps: DetectDeps, registryId: string): readonly string[] {
  if (deps.alternateHosts) return deps.alternateHosts(registryId);
  if (!bundledAlternates) {
    bundledAlternates = new Map();
    try {
      for (const d of loadRegistry()) if (d.alternateHosts?.length) bundledAlternates.set(d.id, d.alternateHosts);
    } catch {
      /* no registry file: no alternates */
    }
  }
  return bundledAlternates.get(registryId) ?? [];
}

const TEXTUAL_TYPE = /^(?:text\/|application\/(?:xhtml\+xml|xml|json|rss\+xml|atom\+xml|[\w.+-]+\+(?:xml|json))\b)/i;

/** Text, HTML, XML and JSON are pages; anything else (PDF, images, archives) is not. A missing type is judged by the body. */
export function isTextual(contentType: string | null, body: string): boolean {
  const type = (contentType ?? "").split(";")[0]!.trim();
  if (type) return TEXTUAL_TYPE.test(type);
  const head = body.slice(0, 16);
  return !/^%PDF-|^GIF8/.test(head) && !head.startsWith("\u0089PNG") && !head.startsWith("PK\u0003\u0004") && !body.slice(0, 2000).includes("\u0000");
}

function pageFailure(kind: FailureKind, message: string, status: number | null, bytes: number | null): { kind: FailureKind; message: string; status: number | null; bytes: number | null } {
  return { kind, message, status, bytes };
}

export async function checkSource(deps: DetectDeps, src: SourceRecord, meta: SourceMeta, opts: { dryRun?: boolean } = {}): Promise<CheckResult> {
  const t0 = performance.now();
  const checkedAt = deps.now();
  let httpStatus: number | null = null;
  let bytes: number | null = null;
  let finalUrl: string | null = null;
  let change: PendingChange | null = null;
  let patch: FetchStatePatch = {};
  let failure: { kind: FailureKind; message: string; status: number | null; bytes: number | null; retryAfterMs?: number | null } | null = null;
  let outcome: CheckDetail["outcome"] = "unchanged";

  try {
    await deps.robots.check(src.url);
    const res = await deps.fetcher.fetch({
      url: src.url,
      // Validators only make sense against a stored baseline.
      etag: meta.lastHash ? meta.etag : null,
      lastModified: meta.lastHash ? meta.lastModified : null,
      // A redirect may only stay on the source's own host (or its listed alternates), never
      // leave https, and robots.txt is checked again for the host it leads to.
      allowedHosts: [new URL(src.url).hostname, ...alternateHostsOf(deps, meta.registryId)],
      beforeRedirect: (next) => deps.robots.check(next),
    });
    httpStatus = res.status;
    bytes = res.bytes;
    finalUrl = res.finalUrl;
    const baseState: FetchStatePatch = { etag: res.etag, lastModified: res.lastModified, lastFinalUrl: res.finalUrl };

    if (res.status === 304) {
      outcome = "not_modified";
      patch = { ...baseState, etag: meta.etag, lastModified: meta.lastModified };
    } else {
      const body = res.body ?? "";
      const looksHtml = /html/i.test(res.contentType ?? "") || /^\s*<(?:!doctype|html)/i.test(body.slice(0, 200));
      // A page that redirected to a sign-in URL is a wall, whatever its body says.
      if (/\/(?:login|log-in|signin|sign-in|sso|auth\/login|accounts\/login)(?:[/?#]|$)/i.test(new URL(res.finalUrl).pathname) && !/\/(?:login|signin|sso)/i.test(new URL(src.url).pathname)) {
        failure = pageFailure("login_wall", `redirected to a sign-in page (${res.finalUrl})`, res.status, res.bytes);
      } else if (meta.method === "feed") {
        const r = await checkFeed(deps, src, meta, body, looksHtml, res.bytes, res.status, opts.dryRun === true);
        if ("failure" in r) failure = r.failure;
        else {
          outcome = r.outcome;
          change = r.change;
          patch = { ...baseState, ...r.patch };
        }
      } else if (!isTextual(res.contentType, body)) {
        // A pricing page that suddenly serves a PDF or an image is a broken source, not a change.
        failure = pageFailure("parse_error", `unexpected content type ${res.contentType ?? "(binary body)"} for a page source`, res.status, res.bytes);
      } else {
        const r = checkPage(deps, src, meta, body, looksHtml, res.bytes, res.status, res.finalUrl);
        if ("failure" in r) failure = r.failure;
        else {
          outcome = r.outcome;
          change = r.change;
          patch = { ...baseState, ...r.patch };
        }
      }
    }
  } catch (e) {
    if (e instanceof FetchFailure) {
      httpStatus = e.httpStatus;
      failure = { kind: e.kind, message: e.message, status: e.httpStatus, bytes: null, retryAfterMs: e.retryAfterMs };
      if (e.kind === "http_error" && e.bodySnippet && (e.httpStatus === 403 || e.httpStatus === 429 || e.httpStatus === 503)) {
        const block = detectBlockPage(e.bodySnippet, "");
        if (block) failure = { ...failure, kind: block, message: `${block === "bot_challenge" ? "bot challenge" : "login wall"} (HTTP ${e.httpStatus})` };
      }
    } else {
      failure = { kind: "network", message: `unexpected error: ${(e as Error).message}`, status: httpStatus, bytes };
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const detail: CheckDetail = {
    outcome: failure ? "failed" : outcome,
    failure: failure?.kind ?? null,
    httpStatus: failure?.status ?? httpStatus,
    bytes: failure?.bytes ?? bytes,
    durationMs,
    changed: !failure && (outcome === "changed" || outcome === "new_items"),
  };
  const error = failure ? `${failure.kind}: ${failure.message}` : null;

  if (!opts.dryRun) {
    const rec = await deps.store.recordSourceCheck(src.id, failure ? { ok: false, error: error! } : { ok: true }, checkedAt);
    await deps.state.recordCheckDetail(src.id, checkedAt, detail, error);
    const nextCheckAt = failure
      ? new Date(checkedAt.getTime() + failureDelayMs(rec.consecutiveFailures, failure.retryAfterMs ?? null))
      : CHECK_INTERVAL_MS[meta.priority] > 0
        ? new Date(checkedAt.getTime() + CHECK_INTERVAL_MS[meta.priority])
        : null;
    const toStore: FetchStatePatch = failure ? { nextCheckAt } : { ...patch, nextCheckAt };
    if (change && !failure) {
      // A changed page version is a source item of its own (URL + content hash), so topics can point at it.
      if (change.diff && change.contentHash) {
        const id = await deps.store.addSourceItem({
          sourceId: src.id,
          url: `${change.url}#${change.contentHash.slice(0, 12)}`,
          urlHash: urlHash(`${change.url}#${change.contentHash}`),
          contentHash: change.contentHash,
          title: (change.title ?? "").slice(0, 300) || null,
          publishedAt: null,
          now: checkedAt,
        });
        if (id !== null) change.sourceItemIds = [id];
      }
      toStore.pending = mergePending(meta.pending, change);
    }
    await deps.state.patchFetchState(src.id, toStore);
    patch = toStore;
  }
  return { sourceId: src.id, registryId: meta.registryId, detail, error, finalUrl, change: failure ? null : change, patch: opts.dryRun ? {} : patch };
}

type Partial_ = { outcome: CheckDetail["outcome"]; change: PendingChange | null; patch: FetchStatePatch };
type Failed = { failure: { kind: FailureKind; message: string; status: number | null; bytes: number | null } };

function checkPage(deps: DetectDeps, src: SourceRecord, meta: SourceMeta, body: string, looksHtml: boolean, bytes: number, status: number, finalUrl: string): Partial_ | Failed {
  const page = looksHtml ? extractPage(body) : extractPlain(body);
  const block = looksHtml ? detectBlockPage(body, page.text) : null;
  if (block) return { failure: pageFailure(block, block === "bot_challenge" ? "bot-challenge page instead of content" : "login wall instead of content", status, bytes) };
  if (page.text.length < MIN_PAGE_TEXT_CHARS) return { failure: pageFailure("empty_body", `page text is only ${page.text.length} characters`, status, bytes) };
  const prevLen = meta.lastText?.length ?? 0;
  if (meta.lastText && collapsedComparedTo(prevLen, page.text.length)) {
    return { failure: pageFailure("empty_body", `page text collapsed from ${prevLen} to ${page.text.length} characters`, status, bytes) };
  }
  if (!meta.lastHash || meta.lastText === null) {
    return { outcome: "baseline", change: null, patch: { lastHash: page.hash, lastText: page.text } };
  }
  if (page.hash === meta.lastHash) return { outcome: "unchanged", change: null, patch: {} };
  const diff = diffLines(meta.lastText.split("\n"), page.lines);
  if (diff.addedTotal === 0 && diff.removedTotal === 0) {
    return { outcome: "noise_only", change: null, patch: { lastHash: page.hash, lastText: page.text } };
  }
  const detectedAt = deps.now().toISOString();
  return {
    outcome: "changed",
    patch: { lastHash: page.hash, lastText: page.text },
    change: {
      sourceId: src.id,
      registryId: meta.registryId,
      company: meta.company,
      kind: meta.category,
      url: finalUrl ? stripTracking(finalUrl) : src.url,
      detectedAt,
      contentHash: page.hash,
      title: page.title,
      diff: { added: diff.added, removed: diff.removed, addedTotal: diff.addedTotal, removedTotal: diff.removedTotal, truncated: diff.truncated, bulk: diff.bulk },
      items: [],
      sourceItemIds: [],
    },
  };
}

async function checkFeed(deps: DetectDeps, src: SourceRecord, meta: SourceMeta, body: string, looksHtml: boolean, bytes: number, status: number, dryRun: boolean): Promise<Partial_ | Failed> {
  let entries: FeedEntry[];
  try {
    entries = parseFeed(body);
  } catch (e) {
    if (e instanceof FeedParseError) {
      const block = looksHtml ? detectBlockPage(body, extractPage(body).text) : null;
      return { failure: pageFailure(block ?? "parse_error", block ? "challenge page instead of feed" : "response is not an RSS/Atom feed", status, bytes) };
    }
    throw e;
  }
  // lastText of a feed source: the remembered entry hashes (newest last), so an entry that
  // drops out of the feed and returns is not news again.
  const knownList = (meta.lastText ?? "").split("\n").filter(Boolean);
  if (entries.length === 0) {
    return { failure: pageFailure("empty_body", knownList.length > 0 ? `feed now has no entries (had ${knownList.length})` : "feed has no entries", status, bytes) };
  }
  const known = new Set(knownList);
  const now = deps.now();
  const baseline = meta.lastHash === null;
  const window = deps.baselineWindowMs ?? 48 * 3_600_000;
  const fresh: Array<FeedEntry & { itemId?: number }> = [];
  const newItemIds: number[] = [];
  const remembered = [...knownList];
  for (const e of entries) {
    // Identity: GUID first, else the normalised link (a cosmetic link variant is the same item).
    // The hash of the raw link, which older versions remembered, still counts as known.
    const link = e.link ? normalizeLink(e.link) : e.id;
    const h = urlHash(entryIdentity(e)).slice(0, 16);
    const legacy = urlHash(e.link || e.id).slice(0, 16);
    if (known.has(h) || known.has(legacy)) {
      if (!known.has(h)) {
        known.add(h);
        remembered.push(h);
      }
      continue;
    }
    known.add(h);
    remembered.push(h);
    // A date more than a day in the future cannot be trusted: the item counts as first seen now.
    const futureDated = e.publishedAt !== null && e.publishedAt.getTime() > now.getTime() + FUTURE_DATE_SLACK_MS;
    const publishedAt = futureDated ? now : e.publishedAt;
    let itemId: number | undefined;
    if (!dryRun) {
      const id = await deps.store.addSourceItem({
        sourceId: src.id,
        url: link,
        urlHash: urlHash(link),
        contentHash: sha256(`${e.title}\n${e.summary}`),
        title: e.title.slice(0, 300) || null,
        publishedAt,
        now,
      });
      if (id === null) continue; // already seen through another source
      newItemIds.push(id);
      itemId = id;
    }
    // On a first check only recent entries count as news; older ones (and ones whose date is
    // missing or untrustworthy) are just remembered.
    const recent = !futureDated && e.publishedAt !== null && now.getTime() - e.publishedAt.getTime() <= window;
    if (!baseline || recent) fresh.push({ ...e, publishedAt, ...(itemId === undefined ? {} : { itemId }) });
  }
  const patch: FetchStatePatch = { lastHash: sha256(entries.map((e) => e.id).sort().join("\n")), lastText: remembered.slice(-1000).join("\n") };
  if (fresh.length === 0) return { outcome: baseline ? "baseline" : "unchanged", change: null, patch };
  const capped = fresh.slice(0, deps.maxNewItems ?? 25);
  return {
    outcome: "new_items",
    patch,
    change: {
      sourceId: src.id,
      registryId: meta.registryId,
      company: meta.company,
      kind: meta.category,
      url: src.url,
      detectedAt: now.toISOString(),
      contentHash: patch.lastHash ?? null,
      diff: null,
      items: capped.map((e) => ({ id: e.id, link: e.link, title: e.title, publishedAt: e.publishedAt?.toISOString() ?? null, summary: e.summary, ...(e.itemId !== undefined ? { itemId: e.itemId } : {}) })),
      sourceItemIds: capped.flatMap((e) => (e.itemId !== undefined ? [e.itemId] : [])),
    },
  };
}

/** A change found while an earlier one is still waiting for the scout step: keep both, capped. */
export function mergePending(prev: PendingChange | null, next: PendingChange): PendingChange {
  if (!prev) return next;
  const items = [...prev.items, ...next.items.filter((n) => !prev.items.some((p) => p.id === n.id))].slice(-50);
  const diff =
    prev.diff || next.diff
      ? {
          added: [...(prev.diff?.added ?? []), ...(next.diff?.added ?? [])].slice(-60),
          removed: [...(prev.diff?.removed ?? []), ...(next.diff?.removed ?? [])].slice(-60),
          addedTotal: (prev.diff?.addedTotal ?? 0) + (next.diff?.addedTotal ?? 0),
          removedTotal: (prev.diff?.removedTotal ?? 0) + (next.diff?.removedTotal ?? 0),
          truncated: true,
          bulk: Boolean(prev.diff?.bulk || next.diff?.bulk),
        }
      : null;
  return { ...next, detectedAt: prev.detectedAt, diff, items, sourceItemIds: [...new Set([...prev.sourceItemIds, ...next.sourceItemIds])] };
}

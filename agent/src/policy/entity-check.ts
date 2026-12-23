/**
 * Deterministic pre-check for entity data (content/entities/**\/*.json), run before the
 * verifier is asked and again by the publisher. Entity files feed every price table on the
 * site, so changes that destroy or distort data are rejected outright, with the reason
 * recorded, whatever a model says about them:
 *
 *  - deleting an entity file, or emptying it ({} , [], blank);
 *  - content that is not a JSON object;
 *  - removing any top-level field the file had (required fields, `pricing`, `priceHistory`);
 *  - changing `id` or `slug`;
 *  - shortening `priceHistory` or changing an existing entry (history is append-only);
 *  - changing the current `pricing` without a `priceHistory` entry holding the previous
 *    input and output price (the history is created if the model had none);
 *  - a price field (any key ending in `PerMTok`, or named `price`) that is not a finite
 *    number >= 0, that becomes 0 (or is added as 0), or that moves by more than the
 *    configured factor in either direction.
 *
 * Additions that keep everything above intact (a new field, a new model, an appended
 * history entry, a moderate price change) pass this check and still need the verifier's
 * approval of the exact content.
 */
import { say } from "../reasons/catalog.js";

const PRICE_KEY = /(PerMTok|^price)$/i;
export const ENTITY_RE = /^content\/entities\/[\s\S]+\.json$/;

export const isEntityPath = (p: string): boolean => ENTITY_RE.test(p);

export type EntityCheck = { ok: true } | { ok: false; reasons: string[] };

function parse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every price-like leaf, by JSON path. */
function prices(value: unknown, at = "$", out = new Map<string, unknown>()): Map<string, unknown> {
  if (Array.isArray(value)) value.forEach((v, i) => prices(v, `${at}[${i}]`, out));
  else if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const p = `${at}.${k}`;
      if (PRICE_KEY.test(k) && (typeof v !== "object" || v === null)) out.set(p, v);
      else prices(v, p, out);
    }
  }
  return out;
}

export function checkEntityChange(oldText: string | null, newText: string | null, opts: { maxPriceFactor: number }): EntityCheck {
  const reasons: string[] = [];
  if (newText === null) return { ok: false, reasons: [say("entity/deleted")] };
  if (newText.trim() === "") return { ok: false, reasons: [say("entity/emptied")] };
  const next = parse(newText);
  if (!next.ok) return { ok: false, reasons: [say("entity/invalid-json")] };
  if (!isObject(next.value)) return { ok: false, reasons: [say("entity/not-object")] };
  if (Object.keys(next.value).length === 0) return { ok: false, reasons: [say("entity/emptied-object")] };

  let before: Record<string, unknown> = {};
  if (oldText !== null) {
    const prev = parse(oldText);
    if (prev.ok && isObject(prev.value)) before = prev.value;
  }
  const after = next.value;

  for (const key of Object.keys(before)) if (!(key in after)) reasons.push(say("entity/field-removed", { field: key }));
  for (const key of ["id", "slug"]) {
    if (key in before && key in after && JSON.stringify(before[key]) !== JSON.stringify(after[key])) reasons.push(say("field/changed", { field: key }));
  }
  if ("pricing" in before && !isObject(after.pricing)) reasons.push(say("entity/pricing-removed"));

  const histBefore = Array.isArray(before.priceHistory) ? before.priceHistory : null;
  if (histBefore) {
    const histAfter = Array.isArray(after.priceHistory) ? after.priceHistory : null;
    if (!histAfter || histAfter.length < histBefore.length) reasons.push(say("entity/history-removed"));
    else if (histBefore.some((e, i) => JSON.stringify(e) !== JSON.stringify(histAfter[i]))) reasons.push(say("entity/history-changed"));
  }

  // A change of the current price must keep the previous price on record: priceHistory has
  // to hold an entry with the old input and output prices (created now if the model had no
  // history), or older posts quoting it lose their source and the old price is gone.
  const pb = isObject(before.pricing) ? before.pricing : null;
  const pa = isObject(after.pricing) ? after.pricing : null;
  if (pb && pa && typeof pb.inputPerMTok === "number" && typeof pb.outputPerMTok === "number" && (pa.inputPerMTok !== pb.inputPerMTok || pa.outputPerMTok !== pb.outputPerMTok)) {
    const hist = Array.isArray(after.priceHistory) ? after.priceHistory : [];
    const kept = hist.some((e) => isObject(e) && e.inputPerMTok === pb.inputPerMTok && e.outputPerMTok === pb.outputPerMTok);
    if (!kept) {
      reasons.push(say("entity/history-missing-previous", { input: String(pb.inputPerMTok), output: String(pb.outputPerMTok) }));
    }
  }

  const oldPrices = prices(before);
  for (const [p, v] of prices(after)) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      reasons.push(say("entity/price-invalid", { price: p }));
      continue;
    }
    const old = oldPrices.get(p);
    const oldNum = typeof old === "number" && Number.isFinite(old) ? old : null;
    if (v === 0 && oldNum !== 0) {
      reasons.push(say("entity/price-zero", { price: p }));
      continue;
    }
    if (oldNum !== null && oldNum > 0 && v > 0) {
      const factor = Math.max(v / oldNum, oldNum / v);
      if (factor > opts.maxPriceFactor) reasons.push(say("entity/price-factor", { price: p, factor: factor.toFixed(2), limit: opts.maxPriceFactor }));
    }
  }
  for (const p of oldPrices.keys()) {
    // A price leaf that disappears inside a kept structure (e.g. pricing.inputPerMTok).
    if (!prices(after).has(p) && !p.startsWith("$.priceHistory")) {
      const top = /^\$\.([^.[]+)/.exec(p)?.[1];
      if (top && top in after) reasons.push(say("entity/price-removed", { price: p }));
    }
  }
  return reasons.length ? { ok: false, reasons: [...new Set(reasons)] } : { ok: true };
}

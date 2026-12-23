/**
 * Text from Search Console (query strings, page URLs, coverage states) is attacker-controllable:
 * anybody can search for anything, and anybody can link to any URL on the site. It is stored and
 * rendered as data. This module strips what has no business in a stored label (control and
 * invisible/bidi characters) and caps its length by code points.
 */
import { stripInvisible } from "../policy/text-normalise.js";

export const MAX_QUERY_CHARS = 200;
export const MAX_PAGE_CHARS = 500;
export const MAX_STATE_CHARS = 200;

// Line breaks and controls (C0/C1, line/paragraph separators) become a space; every invisible
// character (Default_Ignorable_Code_Point and Bidi_Control: zero-width characters, bidi marks,
// overrides and isolates, the Arabic letter mark, soft hyphen, Unicode TAG characters used for
// "ASCII smuggling", BOM ...) is removed, with the same rule as every other safety check
// (policy/text-normalise.ts).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Search Console text with controls turned into spaces and invisible characters removed. */
export function stripSearchText(text: string): string {
  return stripInvisible(text.replace(CONTROL, " "));
}

export function sanitizeText(text: unknown, max: number): string {
  if (typeof text !== "string") return "";
  const clean = stripSearchText(text.normalize("NFC")).replace(/ {2,}/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : chars.slice(0, max).join("");
}

export const sanitizeQuery = (t: unknown): string => sanitizeText(t, MAX_QUERY_CHARS);
export const sanitizePage = (t: unknown): string => sanitizeText(t, MAX_PAGE_CHARS);
export const sanitizeState = (t: unknown): string => sanitizeText(t, MAX_STATE_CHARS);

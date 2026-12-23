/** Deterministic Turkish number and text formatting for reports (no locale data, no clock). */
import { redact } from "../util/redact.js";

export function trNum(n: number, digits = 0): string {
  const fixed = Math.abs(n).toFixed(digits);
  const [int, frac] = fixed.split(".") as [string, string | undefined];
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const sign = n < 0 && Number(fixed) !== 0 ? "-" : "";
  return sign + grouped + (frac ? `,${frac}` : "");
}

/**
 * Dollars in the Turkish form: number first, decimal comma, the sign after it ("0,60 $",
 * "1.234,50 $"). Two decimals; a non-zero amount below one cent keeps four decimals
 * ("0,0042 $"), six when four would still read as zero ("0,000004 $").
 */
export function usd(micros: number): string {
  const v = micros / 1_000_000;
  const a = Math.abs(v);
  const digits = a === 0 || a >= 0.01 ? 2 : a >= 0.00005 ? 4 : 6;
  return `${trNum(v, digits)} $`;
}
export const pct = (p: number): string => `%${trNum(p, 1)}`;

export function percentOf(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

export const MAX_CELL = 300;

/**
 * Redacts secrets, collapses whitespace to one line and truncates with a marker.
 * Redaction runs first so a secret cannot survive by being cut in half.
 */
export function oneLine(text: string, max = MAX_CELL): string {
  const clean = redact(text).replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  return `${chars.slice(0, max).join("")}… [kısaltıldı, toplam ${trNum(chars.length)} karakter]`;
}

/** Escapes a value for a Markdown table cell. */
export const cell = (text: string): string => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

/**
 * Renders untrusted text (a Search Console query or page URL) inertly: redacted, one line,
 * length-capped, then inside a code span, so Markdown, HTML and autolinks in it are literal.
 * Inside the span a backtick would end it, a pipe would split a table cell, and `<`/`>` would
 * still be raw HTML in a viewer that ignores code spans: those, and the backslash, are replaced
 * by look-alike characters (the text is a label, not something to copy back).
 */
export function mdCode(text: string, max = 120): string {
  const safe = oneLine(text, max)
    .replace(/`/g, "ʼ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/\\/g, "＼")
    .replace(/\|/g, "¦");
  return safe ? `\`${safe}\`` : "(boş)";
}

export function duration(ms: number | null): string {
  if (ms === null) return "devam ediyor";
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} sa ${m} dk ${sec} sn`;
  if (m > 0) return `${m} dk ${sec} sn`;
  return `${sec} sn`;
}

export const LANGUAGE_NAMES: Record<"en" | "tr", string> = { en: "İngilizce", tr: "Türkçe" };

export const STATUS_NAMES: Record<string, string> = {
  running: "çalışıyor",
  succeeded: "başarılı",
  failed: "başarısız",
  budget_exceeded: "bütçe aşıldı",
  violation: "yetki ihlali",
  crashed: "çöktü",
  refused: "reddedildi",
};

export const ROLE_NAMES: Record<string, string> = {
  scout: "tarayıcı (scout)",
  writer: "yazar (writer)",
  verifier: "doğrulayıcı (verifier)",
  auditor: "denetçi (auditor)",
};

/**
 * Secret redaction for anything that leaves the process (console, database,
 * notifications, tool output shown to the model). Two layers: exact values registered at
 * startup or at run start (the API key, the database password, values found in
 * secret-policy files of the clone) and shape-based patterns as a backstop.
 */

const registered = new Set<string>();

const PATTERNS: Array<[RegExp, string]> = [
  // PEM blocks (deploy keys, TLS keys): the whole body, whatever the key type.
  [/-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(-----END \1PRIVATE KEY-----|$)/g, "-----BEGIN $1PRIVATE KEY-----***-----END $1PRIVATE KEY-----"],
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, "sk-ant-***"],
  [/\b(gh[pousr]_)[A-Za-z0-9]{20,}/g, "$1***"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***"],
  [/\b(postgres(?:ql)?:\/\/[^:/\s]+:)[^@\s]+@/gi, "$1***@"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/g, "$1***"],
  [/\b((?:ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_AUTH_TOKEN|DATABASE_URL)\s*[=:]\s*)\S+/g, "$1***"],
];

/** Registers an exact secret value so it is always masked. Short values are ignored to avoid masking noise. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 8) registered.add(value);
}

/** True when the text contains a registered secret value (used to decide whether to rewrite tool output). */
export function containsRegisteredSecret(text: string): boolean {
  for (const secret of registered) if (text.includes(secret)) return true;
  return false;
}

export function redact(text: string): string {
  let out = text;
  for (const secret of registered) out = out.split(secret).join("***");
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/**
 * Redacts every string reachable from a JSON-like value, keys included. Used for event
 * details, run outcomes, notifier payloads and tool output. Non-plain objects are
 * returned as their JSON round trip (Dates become ISO strings).
 */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redact(value) as T;
  if (value === null || typeof value !== "object" || depth > 40) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[redact(k)] = redactDeep(v, depth + 1);
  return out as T;
}

/** Turns any thrown value into a redacted, single-string message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return redact(error.message);
  return redact(String(error));
}

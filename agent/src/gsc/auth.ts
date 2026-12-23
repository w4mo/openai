/**
 * Google service-account authentication without a client library: a signed JWT (RS256) is
 * exchanged for an access token at https://oauth2.googleapis.com/token
 * (https://developers.google.com/identity/protocols/oauth2/service-account#httprest).
 *
 * The key comes from a file path or a base64 value in the environment, never from the repo.
 * Nothing here logs or returns the private key or a token; the key and every token are
 * registered with the redactor so an accidental log line is masked anyway. The token endpoint
 * is fixed: the `token_uri` field of the key file is ignored, so a tampered key file cannot
 * send the signed assertion elsewhere.
 */
import { createSign } from "node:crypto";
import fs from "node:fs";
import { errorMessage, redact, registerSecret } from "../util/redact.js";
import { GscApiError } from "./types.js";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";
/** Read-only is enough for Search Analytics, URL Inspection and sites.get. */
export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

export interface ServiceAccountKey {
  clientEmail: string;
  privateKey: string;
  keyId: string | null;
}

export type KeySource = { file?: string | undefined; b64?: string | undefined };

export type LoadedKey = { ok: true; key: ServiceAccountKey } | { ok: false; configured: boolean; reason: string };

/** Parses the key JSON. Error messages never contain the key material. */
export function parseServiceAccountJson(json: string): LoadedKey {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, configured: true, reason: "hizmet hesabı anahtarı geçerli bir JSON değil" };
  }
  const o = (data ?? {}) as Record<string, unknown>;
  const email = typeof o.client_email === "string" ? o.client_email : "";
  const pem = typeof o.private_key === "string" ? o.private_key : "";
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(pem)) {
    return { ok: false, configured: true, reason: "hizmet hesabı anahtarında client_email ya da private_key eksik veya bozuk" };
  }
  registerSecret(pem);
  if (typeof o.private_key_id === "string") registerSecret(o.private_key_id);
  return { ok: true, key: { clientEmail: email, privateKey: pem, keyId: typeof o.private_key_id === "string" ? o.private_key_id : null } };
}

/** Loads the key from a file or a base64 value. Neither set means "not configured" (not an error). */
export function loadServiceAccount(src: KeySource, readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): LoadedKey {
  if (src.file && src.b64) return { ok: false, configured: true, reason: "hem dosya hem base64 anahtar verilmiş; yalnızca biri kullanılmalı" };
  if (src.b64) {
    const text = Buffer.from(src.b64.trim(), "base64").toString("utf8");
    registerSecret(src.b64.trim());
    return parseServiceAccountJson(text);
  }
  if (src.file) {
    let text: string;
    try {
      text = readFile(src.file);
    } catch {
      return { ok: false, configured: true, reason: "hizmet hesabı anahtar dosyası okunamadı (yol var mı, okunabilir mi?)" };
    }
    return parseServiceAccountJson(text);
  }
  return { ok: false, configured: false, reason: "Search Console kimlik bilgisi tanımlı değil (GSC_SERVICE_ACCOUNT_KEY_FILE veya GSC_SERVICE_ACCOUNT_KEY_B64)" };
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString("base64url");

/** The signed assertion for the token request. `nowSec` is in seconds since the epoch. */
export function signJwt(key: ServiceAccountKey, nowSec: number, scope = GSC_SCOPE): string {
  const header = { alg: "RS256", typ: "JWT", ...(key.keyId ? { kid: key.keyId } : {}) };
  const claims = { iss: key.clientEmail, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(input).sign(key.privateKey);
  return `${input}.${b64url(signature)}`;
}

export interface TokenSource {
  getToken(): Promise<string>;
  /** Forget the cached token (after a 401). */
  invalidate(): void;
}

export class ServiceAccountTokens implements TokenSource {
  private cached: { token: string; expiresAtMs: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly key: ServiceAccountKey,
    private readonly opts: { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number } = {},
  ) {}

  invalidate(): void {
    this.cached = null;
  }

  async getToken(): Promise<string> {
    const now = (this.opts.now ?? Date.now)();
    // Refresh a minute early so a token never expires between the check and the request.
    if (this.cached && this.cached.expiresAtMs - 60_000 > now) return this.cached.token;
    this.inflight ??= this.exchange(now).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async exchange(nowMs: number): Promise<string> {
    const assertion = signJwt(this.key, Math.floor(nowMs / 1000));
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
      });
    } catch (e) {
      throw new GscApiError(`token isteği ağ hatasıyla başarısız: ${errorMessage(e)}`, null, null, "network");
    }
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // handled below
    }
    if (!res.ok || typeof body.access_token !== "string") {
      // Google's `error` is a short code (invalid_grant, invalid_scope, ...); the description is shown redacted and capped.
      const code = typeof body.error === "string" ? body.error : `http_${res.status}`;
      const desc = typeof body.error_description === "string" ? `: ${redact(body.error_description).slice(0, 200)}` : "";
      throw new GscApiError(`Google token alınamadı (${code}${desc})`, res.status, code, res.status >= 500 ? "network" : "auth");
    }
    const ttl = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
    registerSecret(body.access_token);
    this.cached = { token: body.access_token, expiresAtMs: nowMs + ttl * 1000 };
    return body.access_token;
  }
}

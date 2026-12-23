import { createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadServiceAccount, parseServiceAccountJson, ServiceAccountTokens, signJwt, TOKEN_URL } from "../../src/gsc/auth.js";
import { createSearchProvider } from "../../src/gsc/provider.js";
import { GscApiError } from "../../src/gsc/types.js";
import { containsRegisteredSecret, redact } from "../../src/util/redact.js";
import { ACCESS_TOKEN, CLIENT_EMAIL, json, KEY_B64, KEY_JSON, PRIVATE_PEM, PUBLIC_KEY, scriptedFetch } from "./kit.js";

const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

describe("service account key loading", () => {
  it("reads a base64 value and a file", () => {
    const a = loadServiceAccount({ b64: KEY_B64 });
    const b = loadServiceAccount({ file: "/secrets/key.json" }, () => KEY_JSON);
    expect(a.ok && a.key.clientEmail).toBe(CLIENT_EMAIL);
    expect(b.ok && b.key.keyId).toBe("kid-123456789");
  });

  it("neither source set is 'not configured', not an error", () => {
    const r = loadServiceAccount({});
    expect(r).toMatchObject({ ok: false, configured: false });
  });

  it("refuses both sources, garbage, and a key without a private key; messages carry no secret", () => {
    expect(loadServiceAccount({ file: "/x", b64: KEY_B64 })).toMatchObject({ ok: false, configured: true });
    expect(parseServiceAccountJson("not json")).toMatchObject({ ok: false });
    const noKey = parseServiceAccountJson(JSON.stringify({ client_email: CLIENT_EMAIL, private_key: "nope" }));
    expect(noKey.ok).toBe(false);
    const unreadable = loadServiceAccount({ file: "/missing" }, () => {
      throw new Error(`ENOENT ${PRIVATE_PEM}`);
    });
    expect(unreadable.ok).toBe(false);
    expect(JSON.stringify(unreadable)).not.toContain("BEGIN PRIVATE KEY");
  });

  it("registers the key with the redactor", () => {
    loadServiceAccount({ b64: KEY_B64 });
    expect(containsRegisteredSecret(`oops ${PRIVATE_PEM}`)).toBe(true);
    expect(redact(`key: ${PRIVATE_PEM}`)).not.toContain("MII");
  });
});

describe("JWT assertion", () => {
  it("has the documented header and claims and a valid RS256 signature", () => {
    const loaded = loadServiceAccount({ b64: KEY_B64 });
    if (!loaded.ok) throw new Error("key");
    const jwt = signJwt(loaded.key, 1_800_000_000);
    const [h, c, s] = jwt.split(".") as [string, string, string];
    expect(decode(h)).toEqual({ alg: "RS256", typ: "JWT", kid: "kid-123456789" });
    expect(decode(c)).toEqual({
      iss: CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const ok = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(PUBLIC_KEY, Buffer.from(s, "base64url"));
    expect(ok).toBe(true);
  });
});

describe("token exchange", () => {
  const key = () => {
    const l = loadServiceAccount({ b64: KEY_B64 });
    if (!l.ok) throw new Error("key");
    return l.key;
  };

  it("posts the jwt-bearer grant to the fixed endpoint (not the key file's token_uri) and caches the token", async () => {
    let t = 1_800_000_000_000;
    const net = scriptedFetch(() => json({}));
    const tokens = new ServiceAccountTokens(key(), { fetchImpl: net.fetchImpl, now: () => t });
    expect(await tokens.getToken()).toBe(ACCESS_TOKEN);
    expect(await tokens.getToken()).toBe(ACCESS_TOKEN);
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.url).toBe(TOKEN_URL);
    const form = new URLSearchParams(String(net.calls[0]!.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(form.get("assertion")?.split(".")).toHaveLength(3);
    // within a minute of expiry the token is renewed
    t += 3_600_000 - 30_000;
    await tokens.getToken();
    expect(net.calls).toHaveLength(2);
  });

  it("concurrent callers share one exchange", async () => {
    const net = scriptedFetch(() => json({}));
    const tokens = new ServiceAccountTokens(key(), { fetchImpl: net.fetchImpl });
    await Promise.all([tokens.getToken(), tokens.getToken(), tokens.getToken()]);
    expect(net.calls).toHaveLength(1);
  });

  it("a rejected key fails with Google's error code and no secret in the message", async () => {
    const fetchImpl = (async () => json({ error: "invalid_grant", error_description: `Invalid JWT Signature for ${ACCESS_TOKEN}` }, 400)) as typeof fetch;
    const tokens = new ServiceAccountTokens(key(), { fetchImpl });
    const err = await tokens.getToken().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GscApiError);
    expect((err as GscApiError).kind).toBe("auth");
    expect((err as Error).message).toContain("invalid_grant");
    expect((err as Error).message).not.toContain("BEGIN");
  });
});

describe("provider without credentials", () => {
  it("every call resolves to { available: false, reason } and nothing throws", async () => {
    const info = createSearchProvider({ keyFile: undefined, keyB64: undefined, property: "sc-domain:openai.com.tr" });
    expect(info.credentialsPresent).toBe(false);
    const stats = await info.provider.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-02", limit: 10 });
    const index = await info.provider.getIndexStatus(["https://openai.com.tr/"]);
    const prop = await info.provider.checkProperty();
    for (const r of [stats, index, prop]) {
      expect(r.available).toBe(false);
      expect((r as { reason: string }).reason).toMatch(/kimlik bilgisi/);
    }
  });

  it("a broken key is also unavailable, not a throw", async () => {
    const info = createSearchProvider({ keyFile: undefined, keyB64: Buffer.from("{}").toString("base64"), property: "sc-domain:openai.com.tr" });
    expect(info.credentialsPresent).toBe(true);
    expect(await info.provider.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-02", limit: 1 })).toMatchObject({ available: false });
  });
});

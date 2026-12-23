/**
 * Test kit for the Search Console code: a throwaway RSA service-account key, hand-written response
 * fixtures in the documented shapes (test/fixtures/gsc; NOT recordings of the real API, which has
 * never been called), and a scripted fetch that records every request. No real network.
 */
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ServiceAccountTokens } from "../../src/gsc/auth.js";
import { GscClient } from "../../src/gsc/client.js";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/gsc");
export const fixtureText = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), "utf8");
export const fixtureJson = (name: string): unknown => JSON.parse(fixtureText(name));

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const PRIVATE_PEM = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
export const PUBLIC_KEY = pair.publicKey;
export const CLIENT_EMAIL = "ledger-reader@model-ledger-test.iam.gserviceaccount.com";
export const KEY_JSON = JSON.stringify({
  type: "service_account",
  project_id: "model-ledger-test",
  private_key_id: "kid-123456789",
  private_key: PRIVATE_PEM,
  client_email: CLIENT_EMAIL,
  token_uri: "https://evil.example/token",
});
export const KEY_B64 = Buffer.from(KEY_JSON).toString("base64");
export const PROPERTY = "sc-domain:openai.com.tr";
export const ACCESS_TOKEN = "ya29.a0-test-access-token-value-1234567890";

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A fetch that records calls and answers through `router`; the token endpoint answers by default. */
export function scriptedFetch(router: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const raw = typeof init?.body === "string" ? init.body : undefined;
    let body: unknown = raw;
    try {
      body = raw && raw.startsWith("{") ? JSON.parse(raw) : raw;
    } catch {
      // keep raw
    }
    const call: Call = { url, method: init?.method ?? "GET", headers, body };
    calls.push(call);
    if (url === "https://oauth2.googleapis.com/token") return json({ access_token: ACCESS_TOKEN, expires_in: 3600, token_type: "Bearer" });
    return router(call, calls.filter((c) => c.url !== "https://oauth2.googleapis.com/token").length - 1);
  }) as typeof fetch;
  return { fetchImpl, calls, apiCalls: () => calls.filter((c) => c.url !== "https://oauth2.googleapis.com/token") };
}

export function makeClient(router: (call: Call, index: number) => Response | Promise<Response>, over: Partial<ConstructorParameters<typeof GscClient>[0]> = {}) {
  const net = scriptedFetch(router);
  const sleeps: number[] = [];
  const key = { clientEmail: CLIENT_EMAIL, privateKey: PRIVATE_PEM, keyId: "kid-123456789" };
  const tokens = new ServiceAccountTokens(key, { fetchImpl: net.fetchImpl });
  const client = new GscClient({
    property: PROPERTY,
    tokens,
    fetchImpl: net.fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    ...over,
  });
  return { client, sleeps, ...net };
}

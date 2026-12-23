/** Builds the Search Console provider from configuration; without credentials, an "unavailable" provider. */
import { loadServiceAccount, ServiceAccountTokens, type KeySource } from "./auth.js";
import { GscClient } from "./client.js";
import type { GscConfig } from "./config.js";
import { UnavailableSearchProvider } from "./fake.js";
import type { SearchDataProvider } from "./types.js";

export interface ProviderOverrides {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  readFile?: (p: string) => string;
  now?: () => number;
}

export interface ProviderInfo {
  provider: SearchDataProvider;
  /** A key was configured (it may still be unusable). */
  credentialsPresent: boolean;
  /** Why there is no usable client, when there is none. */
  reason: string | null;
}

export function createSearchProvider(config: Pick<GscConfig, "keyFile" | "keyB64" | "property">, o: ProviderOverrides = {}): ProviderInfo {
  const src: KeySource = { file: config.keyFile, b64: config.keyB64 };
  const loaded = loadServiceAccount(src, o.readFile);
  if (!loaded.ok) return { provider: new UnavailableSearchProvider(loaded.reason), credentialsPresent: loaded.configured, reason: loaded.reason };
  const tokens = new ServiceAccountTokens(loaded.key, { fetchImpl: o.fetchImpl, now: o.now });
  const provider = new GscClient({ property: config.property, tokens, fetchImpl: o.fetchImpl, sleep: o.sleep });
  return { provider, credentialsPresent: true, reason: null };
}

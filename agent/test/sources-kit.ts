/**
 * Test kit for the scout: a scripted fetch (no network), recorded fixtures, and helpers
 * to register sources in a MemoryStore.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSource, type DetectDeps } from "../src/sources/detect.js";
import { SafeFetcher } from "../src/sources/fetcher.js";
import { RobotsCache } from "../src/sources/robots.js";
import { sourceStateFor, type SourceMeta, type SourceStateStore } from "../src/sources/state.js";
import { syncRegistry } from "../src/sources/registry.js";
import type { SourceDef } from "../src/sources/types.js";
import { MemoryStore } from "../src/store/memory.js";
import type { SourceRecord, Store } from "../src/store/types.js";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/sources");
export const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), "utf8");

export interface FakeReply {
  status?: number;
  body?: string;
  /** Raw body bytes (a non-UTF-8 charset); wins over `body`. */
  bytes?: Uint8Array;
  headers?: Record<string, string>;
  /** Called instead of answering (throw to simulate a network failure, or hang until aborted). */
  fail?: Error;
  hang?: boolean;
  /** Body is delivered in chunks of this many bytes (size-limit tests). */
  stream?: { chunks: number; chunkBytes: number };
}

export interface FakeWeb {
  fetch: typeof fetch;
  requests: Array<{ url: string; headers: Record<string, string> }>;
  /** Sets the reply for a URL (a function is evaluated per request). */
  set(url: string, reply: FakeReply | ReplyFn): void;
}

type ReplyFn = (req: { headers: Record<string, string> }) => FakeReply;

export function fakeWeb(initial: Record<string, FakeReply | ReplyFn> = {}): FakeWeb {
  const replies = new Map<string, FakeReply | ReplyFn>(Object.entries(initial));
  const requests: FakeWeb["requests"] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    requests.push({ url, headers });
    const r = replies.get(url);
    const reply = typeof r === "function" ? r({ headers }) : r;
    if (!reply) return new Response("not found", { status: 404 });
    if (reply.fail) throw reply.fail;
    if (reply.hang) {
      await new Promise<void>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    }
    const status = reply.status ?? 200;
    if (reply.stream) {
      const { chunks, chunkBytes } = reply.stream;
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= chunks) return controller.close();
          sent += 1;
          controller.enqueue(new Uint8Array(chunkBytes).fill(97));
        },
      });
      return new Response(body, { status, headers: reply.headers });
    }
    return new Response(status === 304 || status === 204 ? null : (reply.bytes ?? reply.body ?? ""), { status, headers: reply.headers });
  };
  return {
    fetch: impl as typeof fetch,
    requests,
    set: (url, reply) => void replies.set(url, reply),
  };
}

/** Public-looking addresses for every host, so URL-policy tests do not need DNS. */
export const publicDns = async (): Promise<string[]> => ["93.184.216.34"];

export const def = (over: Partial<SourceDef> & { id: string; url: string }): SourceDef => ({
  company: "openai",
  kind: "pricing_page",
  method: "page",
  priority: "high",
  frequency: "weekly",
  notes: "",
  enabled: true,
  ...over,
});

export interface Kit {
  store: MemoryStore;
  state: SourceStateStore;
  web: FakeWeb;
  detect: DetectDeps;
  clock: { now: Date; advance(ms: number): void };
  fetcher: SafeFetcher;
  /** Registers sources via the real sync; returns their records and meta by registry id. */
  register(defs: SourceDef[]): Promise<void>;
  rec(id: string): Promise<{ source: SourceRecord; meta: SourceMeta }>;
  check(id: string, opts?: { dryRun?: boolean }): ReturnType<typeof checkSource>;
}

export function makeKit(web: FakeWeb = fakeWeb(), fetchOpts: Partial<ConstructorParameters<typeof SafeFetcher>[0]> = {}, store: MemoryStore = new MemoryStore()): Kit {
  const state = sourceStateFor(store as Store);
  const clock = { now: new Date("2026-12-22T10:00:00Z"), advance(ms: number) { this.now = new Date(this.now.getTime() + ms); } };
  const fetcher = new SafeFetcher({ fetchImpl: web.fetch, resolve: publicDns, ...fetchOpts });
  const robots = new RobotsCache(fetcher);
  const detect: DetectDeps = { fetcher, robots, store, state, now: () => clock.now };
  const kit: Kit = {
    store,
    state,
    web,
    detect,
    clock,
    fetcher,
    async register(defs) {
      await syncRegistry(store, defs, state);
    },
    async rec(id) {
      const meta = (await state.listMeta()).find((m) => m.registryId === id);
      if (!meta) throw new Error(`no source ${id}`);
      const source = (await store.listSources()).find((s) => s.id === meta.sourceId)!;
      return { source, meta };
    },
    async check(id, opts) {
      const { source, meta } = await kit.rec(id);
      // A fresh robots cache per check, like a scan, but the fetcher (and its fake web) is shared.
      kit.detect.robots = new RobotsCache(fetcher);
      return checkSource(kit.detect, source, meta, opts);
    },
  };
  return kit;
}

/** A page with enough text to pass the "not empty" gate. */
export function page(body: string, title = "Pricing"): string {
  const filler = "This page documents the API and how requests are billed for each model family. ".repeat(6);
  return `<!doctype html><html><head><title>${title}</title><script>var x=1;</script></head><body><nav><a href="/">Home</a><a href="/docs">Docs</a></nav><main><h1>${title}</h1><p>${filler}</p>${body}</main><footer>(c) 2026 Example Corp</footer></body></html>`;
}

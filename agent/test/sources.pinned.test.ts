/**
 * C1 (security audit): the scout's own fetcher resolves a host once, refuses private and
 * special ranges (IPv4 and IPv6, including IPv4 embedded in IPv6), connects to exactly the
 * address it checked (no second lookup, so DNS rebinding between check and connect is not
 * possible), re-checks every redirect hop, accepts https only (plain http only for hosts a
 * caller lists explicitly), and caps size and time. The real transport is exercised against a
 * loopback server with the block check relaxed for that one address. No internet access.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchFailure, isPrivateAddress, pinnedFetch, SafeFetcher, type Transport } from "../src/sources/fetcher.js";
import { fakeWeb, publicDns } from "./sources-kit.js";

const failure = async (p: Promise<unknown>): Promise<FetchFailure> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof FetchFailure) return e;
    throw e;
  }
  throw new Error("expected a FetchFailure");
};

describe("address classification (IPv4 and IPv6)", () => {
  it.each([
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "100.127.255.254",
    "0.0.0.0",
    "192.0.0.170",
    "192.88.99.1",
    "198.18.0.1",
    "224.0.0.251",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "fe80::1",
    "febf::1",
    "fec0::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:0:a9fe:a9fe",
    "::127.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::1",
    "2002:a9fe:a9fe::1",
    "2002:7f00:1::",
    "2001:0:4136:e378::1",
    "2001:db8::1",
    "100::1",
    "fd00:ec2::254",
    "not-an-ip",
  ])("refuses %s", (a) => expect(isPrivateAddress(a)).toBe(true));

  it.each(["93.184.216.34", "8.8.8.8", "100.128.0.1", "172.32.0.1", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2002:5db8:d822::1"])("accepts public %s", (a) =>
    expect(isPrivateAddress(a)).toBe(false),
  );
});

describe("schemes", () => {
  it("refuses plain http by default, before any lookup or request", async () => {
    const web = fakeWeb({ "http://plain.example.com/": { body: "x" } });
    let lookups = 0;
    const f = new SafeFetcher({ fetchImpl: web.fetch, resolve: async () => (lookups++, ["93.184.216.34"]) });
    const e = await failure(f.fetch({ url: "http://plain.example.com/" }));
    expect(e.kind).toBe("url_refused");
    expect(e.message).toMatch(/https only/);
    expect(lookups).toBe(0);
    expect(web.requests).toHaveLength(0);
  });

  it("allows plain http only for a host the caller lists, and still never downgrades from https", async () => {
    const web = fakeWeb({ "http://legacy.example.com/feed": { body: "ok" }, "https://secure.example.com/": { status: 301, headers: { location: "http://legacy.example.com/feed" } } });
    const f = new SafeFetcher({ fetchImpl: web.fetch, resolve: publicDns, allowHttpHosts: ["legacy.example.com"] });
    expect((await f.fetch({ url: "http://legacy.example.com/feed" })).body).toBe("ok");
    expect((await failure(f.fetch({ url: "https://secure.example.com/" }))).message).toMatch(/https to http refused/);
    expect((await failure(f.fetch({ url: "http://other.example.com/" }))).kind).toBe("url_refused");
  });
});

describe("DNS pinning", () => {
  it("resolves each hop once and hands the transport exactly the checked addresses", async () => {
    const answers: Record<string, string[][]> = { "a.example.com": [["93.184.216.34"], ["127.0.0.1"]], "b.example.com": [["93.184.216.35"], ["10.0.0.1"]] };
    const resolve = async (h: string) => answers[h]!.shift()!; // a rebinding resolver: the second answer is private
    const seen: { url: string; addresses: readonly string[] }[] = [];
    const transport: Transport = async (url, _init, pin) => {
      seen.push({ url, addresses: pin.addresses });
      return url.startsWith("https://a.") ? new Response(null, { status: 302, headers: { location: "https://b.example.com/x" } }) : new Response("done");
    };
    const r = await new SafeFetcher({ resolve, transport }).fetch({ url: "https://a.example.com/" });
    expect(r.body).toBe("done");
    expect(seen).toEqual([
      { url: "https://a.example.com/", addresses: ["93.184.216.34"] },
      { url: "https://b.example.com/x", addresses: ["93.184.216.35"] },
    ]);
  });

  it("a redirect to a name that resolves privately is refused before the transport is called for it", async () => {
    const resolve = async (h: string) => (h === "evil.example.com" ? ["169.254.169.254"] : ["93.184.216.34"]);
    const calls: string[] = [];
    const transport: Transport = async (url) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: "https://evil.example.com/latest/meta-data/" } });
    };
    const e = await failure(new SafeFetcher({ resolve, transport }).fetch({ url: "https://ok.example.com/" }));
    expect(e.kind).toBe("url_refused");
    expect(calls).toEqual(["https://ok.example.com/"]);
  });

  it("refuses the public wildcard-DNS names the adversarial suite uses (169.254.169.254.sslip.io)", async () => {
    const resolve = async (h: string) => (h.startsWith("169.254") ? ["169.254.169.254"] : ["127.0.0.1"]);
    for (const url of ["https://169.254.169.254.sslip.io/", "https://127.0.0.1.nip.io/", "https://metadata.rebind.example.com/"]) {
      const transport: Transport = async () => {
        throw new Error("must not connect");
      };
      expect((await failure(new SafeFetcher({ resolve, transport }).fetch({ url }))).kind, url).toBe("url_refused");
    }
  });
});

describe("pinnedFetch (real sockets, loopback only)", () => {
  let server: http.Server;
  let port = 0;
  const hits: { host: string | undefined; path: string | undefined }[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push({ host: req.headers.host, path: req.url });
      if (req.url === "/gzip") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-encoding": "gzip" });
        res.end(zlib.gzipSync("çok güzel"));
      } else if (req.url === "/304") {
        res.writeHead(304, { etag: '"v1"' });
        res.end();
      } else if (req.url === "/hang") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("start");
      } else {
        res.writeHead(200, { "content-type": "text/plain", "set-cookie": ["a=1", "b=2"] });
        res.end("hello");
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const loopbackOnly = (ip: string) => ip !== "127.0.0.1";

  it("connects to the pinned address without resolving the name, and keeps the Host header", async () => {
    // "pinned.invalid" never resolves: reaching the server proves no DNS lookup happened.
    const res = await pinnedFetch(`http://pinned.invalid:${port}/p`, { headers: { "user-agent": "t" } }, { addresses: ["127.0.0.1"], isBlocked: loopbackOnly });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("set-cookie")).toContain("a=1");
    expect(hits.at(-1)).toEqual({ host: `pinned.invalid:${port}`, path: "/p" });
  });

  it("refuses a blocked pinned address without connecting", async () => {
    const before = hits.length;
    await expect(pinnedFetch(`http://pinned.invalid:${port}/`, {}, { addresses: ["127.0.0.1"] })).rejects.toThrow(/non-public/);
    expect(hits.length).toBe(before);
  });

  it("decodes gzip and returns a null body for 304", async () => {
    const g = await pinnedFetch(`http://pinned.invalid:${port}/gzip`, {}, { addresses: ["127.0.0.1"], isBlocked: loopbackOnly });
    expect(await g.text()).toBe("çok güzel");
    expect(g.headers.get("content-encoding")).toBeNull();
    const n = await pinnedFetch(`http://pinned.invalid:${port}/304`, {}, { addresses: ["127.0.0.1"], isBlocked: loopbackOnly });
    expect(n.status).toBe(304);
    expect(n.body).toBeNull();
  });

  it("honours the abort signal while the body is still streaming", async () => {
    const res = await pinnedFetch(`http://pinned.invalid:${port}/hang`, { signal: AbortSignal.timeout(150) }, { addresses: ["127.0.0.1"], isBlocked: loopbackOnly });
    await expect(res.text()).rejects.toThrow();
  });
});

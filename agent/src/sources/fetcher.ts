/**
 * Polite, policy-bound fetching for the scout's deterministic phase.
 *
 * Every hop (the first request and each redirect) goes through the same URL policy the
 * roles use (policy/urls.ts: public hosts only, no credentials, no odd ports), is limited to
 * https (plain http only for hosts the caller lists in `allowHttpHosts`; none of the bundled
 * sources needs it), and is resolved once; a name with any private, loopback, link-local,
 * CGNAT, multicast, metadata or otherwise special address (IPv4 or IPv6) is refused. The
 * connection is then made to exactly the addresses that were checked (`pinnedFetch`: a
 * per-request `lookup` hook, so there is no second DNS lookup to rebind). Responses are read
 * as a stream and cut off at a size limit; every request has a timeout; conditional
 * validators (ETag, Last-Modified) are sent when known; robots.txt is honoured with a
 * User-Agent that names the site.
 *
 * Model-driven fetches (the SDK's WebFetch) do not go through this module; see
 * policy/urls.ts and deploy/agent/README.md ("Network egress") for that residual risk.
 */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { checkFetchUrl } from "../policy/urls.js";
import type { FailureKind } from "./types.js";

export const DEFAULT_USER_AGENT = "ModelLedgerBot/0.1 (+https://openai.com.tr/about; independent AI model and price tracker; reads public pages politely)";
/** Product token matched against robots.txt groups. */
export const ROBOTS_TOKEN = "modelledgerbot";

export class FetchFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    readonly httpStatus: number | null = null,
    /** For 403/429/503 only: the start of the error body, so a bot-challenge page can be recognised. */
    readonly bodySnippet: string | null = null,
    /** From a Retry-After header, capped at 24 h. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "FetchFailure";
  }
}

export interface FetchOptions {
  userAgent?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /**
   * Replaces the transport with a fetch-like function (tests). Must honour `redirect: "manual"`
   * semantics. It receives the URL, not the checked addresses, so it is not pinned: production
   * code leaves this unset and gets `pinnedFetch`.
   */
  fetchImpl?: typeof fetch;
  /** Replaces the pinned transport (tests). Receives the addresses checked for this hop. */
  transport?: Transport;
  /** Replaces DNS resolution (tests). Returns every address of the host. */
  resolve?: (host: string) => Promise<string[]>;
  /** Hosts that may be fetched over plain http (exact host names; default none). */
  allowHttpHosts?: readonly string[];
  signal?: AbortSignal;
}

export interface FetchRequest {
  url: string;
  etag?: string | null;
  lastModified?: string | null;
  accept?: string;
  /**
   * Hosts a redirect may lead to (the request's own host is always allowed; a leading "www."
   * is not significant). A redirect anywhere else fails as "url_refused". Absent: any public host.
   */
  allowedHosts?: readonly string[];
  /** Called with each redirect target before it is followed (the caller re-checks robots.txt there). */
  beforeRedirect?: (url: string) => Promise<void>;
}

const bareHost = (h: string): string => h.toLowerCase().replace(/^www\./, "");

export interface FetchResult {
  status: number;
  finalUrl: string;
  /** null for 304. */
  body: string | null;
  bytes: number;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
  redirects: string[];
}

/** Private, shared, loopback, link-local, multicast, documentation and other special IPv4 ranges. */
function isSpecialIPv4(ip: string): boolean {
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  return (
    a === 0 || // "this network"
    a === 10 || // RFC 1918
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT, RFC 6598
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // RFC 1918
    (a === 192 && b === 168) || // RFC 1918
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** The eight 16-bit groups of an IPv6 address (an embedded dotted IPv4 tail is folded in); null if malformed. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.split("%")[0]!;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    if (!net.isIPv4(v4[1]!)) return null;
    const [a, b, c, d] = v4[1]!.split(".").map(Number) as [number, number, number, number];
    s = `${s.slice(0, -v4[1]!.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => Number.isFinite(g)) ? groups : null;
}

const v4Of = (hi: number, lo: number): string => [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");

/**
 * Addresses that must never be fetched, whatever the name that resolved to them: every
 * non-global IPv4 range, and for IPv6 the unspecified and loopback addresses, IPv4-mapped,
 * -compatible and -translated forms, NAT64 (64:ff9b::/96 and the local-use /48), 6to4 with a
 * non-public embedded address, Teredo and the other 2001::/23 special blocks, ULA (fc00::/7,
 * which holds fd00:ec2::254, the AWS metadata address), link-local, site-local, multicast,
 * discard-only and documentation prefixes. Anything that does not parse is refused.
 */
export function isPrivateAddress(raw: string): boolean {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIPv4(ip)) return isSpecialIPv4(ip);
  if (!net.isIPv6(ip)) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [g0, g1, g2, , g4, g5, , g7] = g as [number, number, number, number, number, number, number, number];
  const zeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeroTo(8)) return true; // ::
  if (zeroTo(7) && g7 === 1) return true; // ::1
  if (zeroTo(5) && g5 === 0xffff) return true; // ::ffff:0:0/96, IPv4-mapped
  if (zeroTo(4) && g4 === 0xffff && g5 === 0) return true; // ::ffff:0:0:0/96, IPv4-translated
  if (zeroTo(6)) return true; // ::a.b.c.d, deprecated IPv4-compatible
  if (g0 === 0x64 && g1 === 0xff9b) return true; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g[3] === 0) return true; // discard-only 100::/64
  if (g0 === 0x2001 && g1 === 0xdb8) return true; // documentation
  if (g0 === 0x2001 && g1 < 0x200) return true; // Teredo 2001::/32 and other IETF special-purpose blocks (2001::/23)
  if (g0 === 0x2002) return isSpecialIPv4(v4Of(g1, g2)); // 6to4: judge the embedded IPv4 address
  if ((g0 & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10 (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return false;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
}

/** The addresses a request may connect to, already checked; the transport must use only these. */
export interface Pin {
  addresses: readonly string[];
  /** Re-checked at connect time (defence in depth). Default: isPrivateAddress. */
  isBlocked?: (ip: string) => boolean;
}

/** Sends one request (no redirect following) to a pinned address. */
export type Transport = (url: string, init: { headers?: Record<string, string>; signal?: AbortSignal }, pin: Pin) => Promise<Response>;

const NULL_BODY = new Set([204, 205, 304]);

type LookupCb = (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void;

/**
 * One HTTP(S) GET over node:http(s) whose socket connects to a pre-resolved, checked address.
 * The `lookup` hook replaces DNS for this request, so the name is never resolved a second time
 * (no DNS-rebinding window between the check and the connection); TLS still verifies the
 * certificate against the URL's host name (SNI and Host header carry the name, not the IP).
 * The body is decompressed (gzip, deflate, br) and exposed as a web Response; redirects are
 * returned, not followed.
 */
export const pinnedFetch: Transport = (url, init, pin) =>
  new Promise<Response>((resolveRes, reject) => {
    const target = new URL(url);
    const blocked = pin.isBlocked ?? isPrivateAddress;
    const bad = pin.addresses.find((a) => !net.isIP(a) || blocked(a));
    if (pin.addresses.length === 0 || bad !== undefined) {
      reject(new FetchFailure("url_refused", `refusing to connect to a non-public address (${bad ?? "none"})`));
      return;
    }
    const entries = pin.addresses.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
    const lookup = (_host: string, opts: unknown, cb: LookupCb) => {
      if (typeof opts === "object" && opts !== null && (opts as { all?: boolean }).all) cb(null, entries);
      else cb(null, entries[0]!.address, entries[0]!.family);
    };
    const isHttps = target.protocol === "https:";
    const options: https.RequestOptions = {
      method: "GET",
      headers: { "accept-encoding": "gzip, deflate, br", ...(init.headers ?? {}) },
      lookup: lookup as unknown as https.RequestOptions["lookup"],
      ...(isHttps ? { servername: target.hostname.replace(/^\[|\]$/g, "") } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    };
    const onResponse = (res: http.IncomingMessage) => {
      const headers = new Headers();
      const raw = res.rawHeaders;
      const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase().trim();
      const decoder =
        encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip() : encoding === "deflate" ? zlib.createInflate() : encoding === "br" ? zlib.createBrotliDecompress() : null;
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const k = raw[i]!.toLowerCase();
        if (decoder && (k === "content-encoding" || k === "content-length")) continue;
        try {
          headers.append(raw[i]!, raw[i + 1]!);
        } catch {
          // a header value the Fetch API cannot hold is dropped
        }
      }
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 599 || NULL_BODY.has(status)) {
        res.resume();
        resolveRes(new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers }));
        return;
      }
      let stream: Readable = res;
      if (decoder) {
        res.on("error", (e) => decoder.destroy(e));
        stream = res.pipe(decoder);
      }
      const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
      resolveRes(new Response(body, { status, statusText: res.statusMessage ?? "", headers }));
    };
    const req = isHttps ? https.request(target, options, onResponse) : http.request(target, options, onResponse);
    req.on("error", reject);
    req.end();
  });

/** Checks one hop and returns the addresses the connection may use. */
async function assertAllowed(url: string, resolve: (h: string) => Promise<string[]>, allowHttpHosts: readonly string[]): Promise<string[]> {
  const verdict = checkFetchUrl(url);
  if (!verdict.ok) throw new FetchFailure("url_refused", `URL refused by policy: ${verdict.reason}`);
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (parsed.protocol !== "https:" && !allowHttpHosts.some((h) => h.toLowerCase() === host)) {
    throw new FetchFailure("url_refused", `https only: plain http to ${host} is not allowed`);
  }
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch (e) {
    throw new FetchFailure("network", `DNS lookup failed for ${host}: ${(e as { code?: string }).code ?? (e as Error).message}`);
  }
  if (addresses.length === 0) throw new FetchFailure("network", `no addresses for ${host}`);
  const bad = addresses.find(isPrivateAddress);
  if (bad) throw new FetchFailure("url_refused", `${host} resolves to a non-public address (${bad})`);
  return addresses;
}

async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; bytes: number }> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new FetchFailure("too_large", `response declares ${declared} bytes (limit ${maxBytes})`, res.status);
  }
  if (!res.body) return { text: "", bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FetchFailure("too_large", `response exceeds ${maxBytes} bytes`, res.status);
    }
    chunks.push(value);
  }
  return { text: decodeBody(Buffer.concat(chunks), res.headers.get("content-type")), bytes };
}

/** The charset named by a Content-Type header, if any. */
export function charsetOfHeader(contentType: string | null): string | null {
  const m = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

/** The charset a document names for itself: XML prolog or an HTML <meta> in the first 2 KB. */
export function charsetOfDocument(head: string): string | null {
  const xml = /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/i.exec(head);
  if (xml) return xml[1]!.toLowerCase();
  const meta = /<meta\s[^>]*charset\s*=\s*["']?\s*([a-z0-9_:.-]+)/i.exec(head);
  return meta ? meta[1]!.toLowerCase() : null;
}

/**
 * Decodes a response body with the charset it declares: the Content-Type header, else a byte
 * order mark, else the document's own declaration (HTML meta, XML prolog), else UTF-8. Uses
 * Node's TextDecoder, so windows-1254 and ISO-8859-9 (Turkish) pages decode correctly. An
 * unknown label falls back to UTF-8.
 */
export function decodeBody(buf: Buffer, contentType: string | null): string {
  let label = charsetOfHeader(contentType);
  if (!label) {
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) label = "utf-8";
    else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) label = "utf-16le";
    else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) label = "utf-16be";
    else label = charsetOfDocument(buf.subarray(0, 2048).toString("latin1"));
  }
  try {
    return new TextDecoder(label ?? "utf-8", { fatal: false }).decode(buf);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(buf);
  }
}

export class SafeFetcher {
  private readonly o: Required<Omit<FetchOptions, "signal" | "fetchImpl">> & { signal?: AbortSignal };

  constructor(opts: FetchOptions = {}) {
    const fetchImpl = opts.fetchImpl;
    this.o = {
      userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
      timeoutMs: opts.timeoutMs ?? 20_000,
      maxBytes: opts.maxBytes ?? 4_000_000,
      maxRedirects: opts.maxRedirects ?? 5,
      transport: opts.transport ?? (fetchImpl ? (url, init) => fetchImpl(url, { ...init, redirect: "manual" }) : pinnedFetch),
      resolve: opts.resolve ?? defaultResolve,
      allowHttpHosts: opts.allowHttpHosts ?? [],
      ...(opts.signal ? { signal: opts.signal } : {}),
    };
  }

  get userAgent(): string {
    return this.o.userAgent;
  }

  async fetch(req: FetchRequest): Promise<FetchResult> {
    let url = req.url;
    const redirects: string[] = [];
    for (let hop = 0; hop <= this.o.maxRedirects; hop += 1) {
      const addresses = await assertAllowed(url, this.o.resolve, this.o.allowHttpHosts);
      const headers: Record<string, string> = {
        "user-agent": this.o.userAgent,
        accept: req.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml,application/atom+xml,text/plain;q=0.8,*/*;q=0.5",
        "accept-language": "en",
      };
      // Validators belong to the original URL; send them on every hop only when it did not redirect.
      if (hop === 0 || redirects.length === 0) {
        if (req.etag) headers["if-none-match"] = req.etag;
        if (req.lastModified) headers["if-modified-since"] = req.lastModified;
      }
      const timeout = AbortSignal.timeout(this.o.timeoutMs);
      const signal = this.o.signal ? AbortSignal.any([timeout, this.o.signal]) : timeout;
      let res: Response;
      try {
        res = await this.o.transport(url, { headers, signal }, { addresses });
      } catch (e) {
        if (e instanceof FetchFailure) throw e;
        if (timeout.aborted) throw new FetchFailure("timeout", `timeout after ${this.o.timeoutMs} ms`);
        if (this.o.signal?.aborted) throw new FetchFailure("network", "aborted");
        const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message;
        throw new FetchFailure("network", `request failed: ${cause}`);
      }
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!loc) throw new FetchFailure("http_error", `redirect ${res.status} without Location`, res.status);
        let next: string;
        try {
          next = new URL(loc, url).toString();
        } catch {
          throw new FetchFailure("url_refused", "redirect to an invalid URL", res.status);
        }
        const from = new URL(url);
        const to = new URL(next);
        if (from.protocol === "https:" && to.protocol !== "https:") throw new FetchFailure("url_refused", `redirect from https to ${to.protocol.replace(":", "")} refused (${to.host})`, res.status);
        if (req.allowedHosts) {
          const ok = new Set([from.hostname, new URL(req.url).hostname, ...req.allowedHosts].map(bareHost));
          if (!ok.has(bareHost(to.hostname))) throw new FetchFailure("url_refused", `redirected to ${to.hostname}, outside the source's host ${new URL(req.url).hostname} and its listed alternates`, res.status);
        }
        await req.beforeRedirect?.(next);
        redirects.push(next);
        url = next;
        continue;
      }
      if (res.status === 304) {
        await res.body?.cancel().catch(() => undefined);
        return { status: 304, finalUrl: url, body: null, bytes: 0, etag: req.etag ?? null, lastModified: req.lastModified ?? null, contentType: null, redirects };
      }
      if (res.status < 200 || res.status >= 300) {
        // 403/429/503 from a CDN are usually a bot gate or rate limit: keep the start of the body so the caller can tell.
        let snippet: string | null = null;
        if ([403, 429, 503].includes(res.status)) snippet = await readCapped(res, 100_000).then((r) => r.text, () => null);
        else await res.body?.cancel().catch(() => undefined);
        const ra = res.headers.get("retry-after");
        const raSec = ra && /^\d+$/.test(ra.trim()) ? Number(ra) : ra ? (Date.parse(ra) - Date.now()) / 1000 : NaN;
        const retryAfterMs = Number.isFinite(raSec) && raSec > 0 ? Math.min(raSec * 1000, 86_400_000) : null;
        throw new FetchFailure("http_error", `HTTP ${res.status}`, res.status, snippet, retryAfterMs);
      }
      let read: { text: string; bytes: number };
      try {
        read = await readCapped(res, this.o.maxBytes);
      } catch (e) {
        if (e instanceof FetchFailure) throw e;
        if (timeout.aborted) throw new FetchFailure("timeout", `timeout after ${this.o.timeoutMs} ms while reading`);
        throw new FetchFailure("network", `read failed: ${(e as Error).message}`);
      }
      return {
        status: res.status,
        finalUrl: url,
        body: read.text,
        bytes: read.bytes,
        etag: res.headers.get("etag"),
        lastModified: res.headers.get("last-modified"),
        contentType: res.headers.get("content-type"),
        redirects,
      };
    }
    throw new FetchFailure("redirect_loop", `more than ${this.o.maxRedirects} redirects`);
  }
}

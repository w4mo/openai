/**
 * Web fetch policy. Fetching is a data-in channel only, but a fetch tool that can
 * reach private addresses is an SSRF channel into the host network (the database,
 * cloud metadata endpoints). Only public http(s) hosts are allowed, optionally
 * narrowed to a per-role domain list.
 */
import net from "node:net";
import { ALLOW, deny, type Verdict } from "./paths.js";

/**
 * Special-use and private-use names (RFC 6761, RFC 6762, RFC 8375 home.arpa, the
 * reverse-DNS .arpa tree, and names commonly used on private networks).
 */
const BLOCKED_SUFFIXES = [
  ".local",
  ".localhost",
  ".localdomain",
  ".internal",
  ".intranet",
  ".private",
  ".lan",
  ".home",
  ".home.arpa",
  ".arpa",
  ".corp",
  ".invalid",
  ".onion",
  ".alt",
];

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * Public wildcard-DNS services that answer with whatever address the name spells
 * (127.0.0.1.nip.io, 10-0-0-1.sslip.io, 7f000001.nip.io) or always with loopback
 * (localtest.me, lvh.me). A page that prompt-injects a role would use exactly these.
 */
const WILDCARD_DNS = ["nip.io", "sslip.io", "xip.io", "nip.direct", "traefik.me", "localtest.me", "lvh.me", "vcap.me", "lacolhost.com", "localhost.direct", "1u.ms", "rebind.it", "rbndr.us", "rebind.network"];

/** A dotted or dashed IPv4 address spelled inside a host name (`app.169.254.169.254.example`, `10-0-0-1.example`). */
const EMBEDDED_V4 = /(?:^|[.-])((?:\d{1,3}[.-]){3}\d{1,3})(?=$|[.-])/g;

function embedsPrivateIPv4(host: string): boolean {
  for (const m of host.matchAll(EMBEDDED_V4)) {
    const parts = m[1]!.split(/[.-]/).map(Number);
    if (parts.every((p) => p <= 255) && isPrivateIPv4(parts.join("."))) return true;
  }
  return false;
}

/**
 * Syntactic URL policy for every fetch a role may make (the SDK's WebFetch included). It
 * cannot see what a name resolves to; the scout's own fetcher (sources/fetcher.ts) resolves
 * and pins, and the deployment's egress filter (deploy/agent: egress proxy on an internal
 * network) is the backstop for the SDK tools. What it can refuse from the text alone it does:
 * IP literals, special-use names, wildcard-DNS services and names that spell a private IPv4
 * address.
 */
export function checkFetchUrl(raw: unknown, allowedDomains?: readonly string[]): Verdict {
  if (typeof raw !== "string") return deny("url_not_allowed", "url must be a string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return deny("url_not_allowed", "url is not valid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return deny("url_not_allowed", "only http(s) URLs");
  if (url.username || url.password) return deny("url_not_allowed", "URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (net.isIP(host)) {
    if (net.isIPv6(host) || isPrivateIPv4(host)) return deny("url_not_allowed", "IP-literal private hosts are not allowed");
    return deny("url_not_allowed", "IP-literal hosts are not allowed");
  }
  if (!host.includes(".") || host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s) || host === s.slice(1))) {
    return deny("url_not_allowed", `host ${host} is not a public domain`);
  }
  if (WILDCARD_DNS.some((d) => host === d || host.endsWith(`.${d}`))) {
    return deny("url_not_allowed", `host ${host} is a wildcard-DNS name that can point anywhere, including private addresses`);
  }
  if (embedsPrivateIPv4(host)) return deny("url_not_allowed", `host ${host} spells a private IPv4 address`);
  if (url.port && url.port !== "80" && url.port !== "443") return deny("url_not_allowed", "non-standard ports are not allowed");
  if (allowedDomains && !allowedDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
    return deny("url_not_allowed", `host ${host} is not in this role's domain list`);
  }
  return ALLOW;
}

/**
 * Security audit B3, B4, C1 and E: container hardening, base images pinned by digest, the
 * agent's egress filter, and the repository's public-facing security files. Reads the
 * deployment files as data; nothing is started.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
type Service = {
  image?: string;
  cap_drop?: string[];
  security_opt?: string[];
  networks?: string[] | Record<string, unknown>;
  environment?: Record<string, string>;
  deploy?: { resources?: { limits?: { cpus?: string; memory?: string; pids?: number } } };
};
type Compose = { services: Record<string, Service>; networks?: Record<string, { internal?: boolean; enable_ipv6?: boolean; driver_opts?: Record<string, string>; ipam?: { config?: { subnet?: string }[] } }> };
const compose = (p: string) => YAML.parse(read(p)) as Compose;
const DIGEST = /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;

describe("web container (B3)", () => {
  const web = compose("docker-compose.yml").services.web!;
  it("drops every capability and forbids privilege escalation", () => {
    expect(web.cap_drop).toEqual(["ALL"]);
    expect(web.security_opt).toContain("no-new-privileges:true");
  });
  it("has CPU, memory and process limits", () => {
    const l = web.deploy?.resources?.limits;
    expect(Number(l?.cpus)).toBeGreaterThan(0);
    expect(l?.memory).toMatch(/^\d+[MG]$/);
    expect(l?.pids).toBeGreaterThan(0);
    expect(l?.pids).toBeLessThanOrEqual(512);
  });
});

describe("agent stack limits", () => {
  const s = compose("deploy/agent/docker-compose.yml").services;
  it.each(["agent", "db", "db-backup"])("%s has no-new-privileges and cpu, memory and pids limits", (name) => {
    const svc = s[name]!;
    expect(svc.security_opt).toContain("no-new-privileges:true");
    const l = svc.deploy?.resources?.limits;
    expect(Number(l?.cpus)).toBeGreaterThan(0);
    expect(l?.memory).toBeTruthy();
    expect(l?.pids).toBeGreaterThan(0);
  });
  it("agent and db-backup drop every capability (db keeps the defaults postgres needs at init: documented)", () => {
    expect(s.agent!.cap_drop).toEqual(["ALL"]);
    expect(s["db-backup"]!.cap_drop).toEqual(["ALL"]);
    expect(read("deploy/agent/docker-compose.yml")).toMatch(/db keeps its default capabilities/i);
  });
});

describe("base images pinned by digest (B4)", () => {
  it("every compose image is tag@sha256", () => {
    for (const f of ["docker-compose.yml", "deploy/agent/docker-compose.yml"]) {
      for (const [name, svc] of Object.entries(compose(f).services)) if (svc.image) expect(svc.image, `${f} ${name}`).toMatch(DIGEST);
    }
  });
  it("every Dockerfile base image ARG is tag@sha256", () => {
    for (const f of ["web/Dockerfile", "agent/Dockerfile"]) {
      const args = [...read(f).matchAll(/^ARG (\w+_IMAGE)=(\S+)$/gm)];
      expect(args.length, f).toBeGreaterThan(0);
      for (const [, name, value] of args) expect(value, `${f} ${name}`).toMatch(DIGEST);
      for (const [, from] of read(f).matchAll(/^FROM (\S+)/gm)) expect(from!.startsWith("${") || /^[\w-]+$/.test(from!), `${f}: FROM ${from} must use a pinned ARG or a stage`).toBe(true);
    }
  });
});

describe("agent egress filter (C1)", () => {
  const c = compose("deploy/agent/docker-compose.yml");
  const egress = c.networks?.["agent-egress"];
  const script = read("deploy/agent/egress-firewall.sh");
  it("the egress bridge has a fixed name and subnet and no IPv6, so host rules can target it", () => {
    expect(egress?.driver_opts?.["com.docker.network.bridge.name"]).toBe("ml-agent-egress");
    expect(egress?.ipam?.config?.[0]?.subnet).toMatch(/^\d+\.\d+\.\d+\.\d+\/\d+$/);
    expect(egress?.enable_ipv6).toBe(false);
    expect(c.networks?.["agent-internal"]?.internal).toBe(true);
  });
  it("only the agent is on the egress network", () => {
    for (const [name, svc] of Object.entries(c.services)) {
      const nets = Array.isArray(svc.networks) ? svc.networks : Object.keys(svc.networks ?? {});
      expect(nets.includes("agent-egress"), name).toBe(name === "agent");
    }
  });
  it("the host firewall script drops private, loopback, link-local, CGNAT, multicast and metadata destinations for that bridge, IPv4 and IPv6", () => {
    expect(script).toContain("ml-agent-egress");
    expect(script).toContain("DOCKER-USER");
    for (const range of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8", "0.0.0.0/8", "224.0.0.0/4", "240.0.0.0/4", "fc00::/7", "fe80::/10", "::1/128"]) {
      expect(script, range).toContain(range);
    }
    // the host itself (INPUT chain: Coolify dashboard, host-bound ports)
    expect(script).toMatch(/BRIDGE="\$\{ML_AGENT_BRIDGE:-ml-agent-egress\}"/);
    expect(script).toMatch(/-I INPUT 1 -i "\$BRIDGE" -m conntrack --ctstate NEW -j DROP/);
    expect(script).toMatch(/-I DOCKER-USER 1 -i "\$BRIDGE"/);
  });
  it("the README explains the residual risk of the SDK's web tools and how to apply and verify the rules", () => {
    const readme = read("deploy/agent/README.md");
    expect(readme).toMatch(/## Network egress/);
    expect(readme).toContain("egress-firewall.sh");
    expect(readme).toMatch(/WebFetch/);
    expect(readme).toMatch(/169\.254\.169\.254/);
  });
});

describe("public repository files (E)", () => {
  it("SECURITY.md says how to report, the scope, no bounty, and that the site is independent", () => {
    const s = read("SECURITY.md");
    expect(s).toMatch(/private vulnerability report/i);
    expect(s).toMatch(/## Scope/);
    expect(s).toMatch(/no bug bounty/i);
    expect(s).toMatch(/independent/i);
  });
  it("deploy/agent/README.md has the publishing checklist", () => {
    const r = read("deploy/agent/README.md");
    const sec = r.slice(r.indexOf("## Publishing this repository"));
    expect(r).toContain("## Publishing this repository");
    for (const k of [/deploy key/i, /ruleset/i, /secret scanning/i, /push protection/i, /Actions/, /preview deployments/i, /fork/i, /Dependabot/]) expect(sec).toMatch(k);
  });
  it(".gitignore keeps reports and key material out of the repository", () => {
    const g = read(".gitignore").split("\n");
    for (const p of ["reports/*", "!reports/public/", "*.pem", "*.key", "id_ed25519*"]) expect(g).toContain(p);
  });
});

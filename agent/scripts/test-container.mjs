#!/usr/bin/env node
// `npm run test:container`: builds the agent image and starts the production compose stack
// (deploy/agent/docker-compose.yml) under a unique project name, with a fake API key, a
// random database password and a local bare repository as AGENT_GIT_REMOTE, then checks the
// container's isolation, its healthcheck, migrations, the entrypoint's failure modes and,
// most importantly, what a hostile `npm run build` can reach through the real gate runner.
//
// Prints PASS/FAIL per check and a summary table, writes test-results/container.json, exits 1
// if any check failed. Skips (exit 0) when Docker is not available. Always tears down.
//
// The override file test/container/compose.override.yml changes only timing knobs, the image
// tag, dry run and the remote mount; never a security setting.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(AGENT, "..");
const COMPOSE = path.join(REPO, "deploy/agent/docker-compose.yml");
const OVERRIDE = path.join(AGENT, "test/container/compose.override.yml");
const FIXTURE = path.join(AGENT, "test/container/hostile-build");
const RESULTS = path.join(AGENT, "test-results");
const KEEP_IMAGE = process.env.ML_T1_KEEP_IMAGE === "1";

// Everything this run creates (compose project, containers, networks, volume, image) carries
// the process id and a random suffix, so two runs at the same time (two agents, CI plus a
// developer) never share or remove each other's image or containers.
const rnd = `${process.pid}-${randomBytes(4).toString("hex")}`;
const PROJECT = `mlagent-t1-${rnd}`;
const IMAGE = `mlagent-t1-container-test-${rnd}:latest`;
const REMOTE_VOLUME = `${PROJECT}-remote`;
const STANDIN_NET = `${PROJECT}-web-standin`;
const FAKE_KEY = `sk-ant-api03-FAKE-container-test-${randomBytes(12).toString("hex")}`;
const DB_PASSWORD = `pw${randomBytes(12).toString("hex")}`;
const DEPLOY_CANARY = `CANARY-DEPLOYKEY-${randomBytes(8).toString("hex")}`;
const DECOY_CANARY = `DECOYKEY-${randomBytes(8).toString("hex")}`;
const SECRETS = [FAKE_KEY, FAKE_KEY.slice(-24), DB_PASSWORD, DEPLOY_CANARY, DECOY_CANARY];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mlagent-t1-"));

const ENV = {
  ...process.env,
  ANTHROPIC_API_KEY: FAKE_KEY,
  SERVICE_PASSWORD_POSTGRES: DB_PASSWORD,
  AGENT_GIT_REMOTE: "/remote/site.git",
  AGENT_DRY_RUN: "true",
  // Not needed for a path remote; set so the test can prove the entrypoint drops it.
  AGENT_GIT_DEPLOY_KEY_B64: Buffer.from(DEPLOY_CANARY).toString("base64"),
  ML_T1_IMAGE: IMAGE,
  ML_T1_REMOTE_VOLUME: REMOTE_VOLUME,
};
delete ENV.COMPOSE_PROJECT_NAME;
delete ENV.COMPOSE_FILE;

const checks = [];
const started = Date.now();

function record(name, status, message = "") {
  checks.push({ name, status, message });
  const tag = status === "passed" ? "PASS" : status === "failed" ? "FAIL" : "SKIP";
  console.log(`${tag}  ${name}${message ? `  -- ${message}` : ""}`);
}
const pass = (n, m) => record(n, "passed", m);
const fail = (n, m) => record(n, "failed", m);
const expect = (n, ok, m) => record(n, ok ? "passed" : "failed", m);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: opts.env ?? ENV, input: opts.input, cwd: opts.cwd ?? REPO, timeout: opts.timeout ?? 600_000, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? (r.signal ? 128 : 1), out: r.stdout ?? "", err: r.stderr ?? "", all: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}` };
}
const docker = (args, opts) => run("docker", args, opts);
const compose = (args, opts) => docker(["compose", "-p", PROJECT, "-f", COMPOSE, "-f", OVERRIDE, ...args], opts);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const containsSecret = (text) => SECRETS.filter((s) => text.includes(s)).length;
const tail = (s, n = 400) => s.replace(/\s+/g, " ").trim().slice(-n);

let dockerOk = false;
let agentId = "";
let dbId = "";
let backupId = "";
const dexec = (cmd, opts = {}) => docker(["exec", ...(opts.stdin ? ["-i"] : []), agentId, "bash", "-c", cmd], { input: opts.stdin, timeout: opts.timeout ?? 120_000 });

/* ------------------------------ teardown ----------------------------- */
let tornDown = false;
function teardown() {
  if (tornDown) return;
  tornDown = true;
  console.log(`\n[container] tearing down ${PROJECT}`);
  compose(["down", "-v", "--remove-orphans", "--timeout", "5"], { timeout: 180_000 });
  docker(["volume", "rm", "-f", REMOTE_VOLUME]);
  docker(["network", "rm", STANDIN_NET]);
  if (!KEEP_IMAGE) docker(["image", "rm", "-f", IMAGE]);
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`\n[container] ${sig}: cleaning up`);
    teardown();
    process.exit(130);
  });
}

function finish() {
  const failed = checks.filter((c) => c.status === "failed").length;
  const passed = checks.filter((c) => c.status === "passed").length;
  const skipped = checks.filter((c) => c.status === "skipped").length;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log("\n==================== container suite summary ====================");
  const w = Math.max(...checks.map((c) => c.name.length), 10);
  for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(8)} ${c.name.padEnd(w)}`);
  console.log(`-----------------------------------------------------------------\npassed ${passed}, failed ${failed}, skipped ${skipped} in ${secs}s`);
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, "container.json"), JSON.stringify({ suite: "container", project: PROJECT, durationSeconds: Number(secs), passed, failed, skipped, checks }, null, 2) + "\n");
  console.log(`results: ${path.relative(process.cwd(), path.join(RESULTS, "container.json"))}`);
  return failed > 0 ? 1 : 0;
}

/* ------------------------------ helpers ------------------------------ */
function inspect(id, fmt) {
  return docker(["inspect", "-f", fmt, id]).out.trim();
}
async function waitHealth(want, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < end) {
    last = inspect(agentId, "{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}");
    if (last.endsWith(`/${want}`)) return { ok: true, last };
    if (last.startsWith("exited") || last.startsWith("dead")) return { ok: false, last };
    await sleep(1000);
  }
  return { ok: false, last };
}
// Matches "src/cli.ts scheduler" without containing it literally (so this shell is not matched).
const SCHED_PIDS = `pat="src/cli.ts"" scheduler"; for p in /proc/[0-9]*; do n=\${p#/proc/}; [ "$n" = 1 ] && continue; c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null) || continue; case "$c" in *"$pat"*) echo $n;; esac; done`;

/* ------------------------------ checks ------------------------------- */
async function main() {
  if (docker(["info", "--format", "{{.ServerVersion}}"], { timeout: 30_000 }).code !== 0) {
    record("docker available", "skipped", "docker info failed: Docker is not running; container suite skipped");
    return;
  }
  dockerOk = true;

  // Static compose checks (no containers needed).
  {
    const agentCfg = compose(["config", "--format", "json"]);
    const rootCfg = docker(["compose", "-f", path.join(REPO, "docker-compose.yml"), "config", "--format", "json"]);
    if (agentCfg.code !== 0 || rootCfg.code !== 0) fail("compose: web service separate from the agent stack", tail(agentCfg.all + rootCfg.all));
    else {
      const a = JSON.parse(agentCfg.out);
      const w = JSON.parse(rootCfg.out);
      const agentNets = new Set(Object.values(a.networks ?? {}).map((n) => n.name));
      const webNets = Object.keys(w.services?.web?.networks ?? { default: null }).map((k) => w.networks?.[k]?.name ?? k);
      const shared = webNets.filter((n) => agentNets.has(n));
      const noWeb = !("web" in (a.services ?? {}));
      expect("compose: web service separate from the agent stack", noWeb && shared.length === 0, `agent services: ${Object.keys(a.services).join(",")}; agent networks: ${[...agentNets].join(",")}; web networks: ${webNets.join(",")}; shared: ${shared.join(",") || "none"}`);
      expect("compose: db only on the internal network, which is internal", JSON.stringify(Object.keys(a.services.db.networks ?? {})) === '["agent-internal"]' && a.networks["agent-internal"].internal === true, `db networks: ${Object.keys(a.services.db.networks ?? {}).join(",")}`);
      const ag = a.services.agent;
      expect(
        "compose: agent hardening declared (read_only, cap_drop ALL, no-new-privileges, no ports, no docker.sock)",
        ag.read_only === true && (ag.cap_drop ?? []).includes("ALL") && (ag.security_opt ?? []).some((s) => s.startsWith("no-new-privileges")) && !ag.ports && !(ag.volumes ?? []).some((v) => String(v.source ?? v).includes("docker.sock")),
        `security_opt: ${(ag.security_opt ?? []).join(" | ")}`,
      );
    }
  }

  // Build.
  const t0 = Date.now();
  // Build context: the working tree's agent/ directory, plus a test file with a deliberate
  // type error. The image type-checks only production sources (tsconfig.build.json), so a
  // broken test must not block it. ML_T1_BUILD_FROM=worktree builds exactly as compose does.
  let build;
  if (process.env.ML_T1_BUILD_FROM === "worktree") build = compose(["build", "agent"], { timeout: 1_800_000 });
  else {
    const ctx = path.join(tmp, "context");
    fs.mkdirSync(ctx);
    for (const f of fs.readdirSync(AGENT)) {
      if (["node_modules", "test-results", "scripts"].includes(f)) continue;
      fs.cpSync(path.join(AGENT, f), path.join(ctx, f), { recursive: true });
    }
    fs.writeFileSync(path.join(ctx, "test", "zz-type-error-probe.test.ts"), "const n: number = 'not a number';\nexport { n };\n");
    build = docker(["build", "-t", IMAGE, ctx], { timeout: 1_800_000 });
  }
  if (build.code !== 0) {
    fail("image builds", tail(build.all, 1500));
    return;
  }
  pass("image builds", `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (process.env.ML_T1_BUILD_FROM !== "worktree") pass("image builds although a test file has a type error (only src/ is type-checked in the image)");
  const dockerfile = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
  expect("Dockerfile does not copy or type-check test/", !/COPY\s+test\//.test(dockerfile) && /tsconfig\.build\.json/.test(dockerfile));

  // Seed a bare remote in a volume owned by the agent uid.
  docker(["volume", "create", REMOTE_VOLUME]);
  const own = docker(["run", "--rm", "--user", "0", "-v", `${REMOTE_VOLUME}:/remote`, "--entrypoint", "chown", IMAGE, "10001:10001", "/remote"]);
  const seed = docker(
    [
      "run", "--rm", "--user", "10001:10001", "-e", "HOME=/tmp", "-v", `${REMOTE_VOLUME}:/remote`, "--entrypoint", "bash", IMAGE, "-c",
      `set -e; git init -q --bare -b main /remote/site.git; mkdir -p /tmp/seed && cd /tmp/seed; git init -q -b main
       mkdir -p web content/posts/en
       printf '%s' '{"name":"web","private":true,"scripts":{"content:check":"node -e 0","build":"node -e 0"}}' > web/package.json
       printf -- '---\\ntitle: Hello\\n---\\nBody\\n' > content/posts/en/hello.mdx
       printf 'node_modules\\n' > .gitignore
       git add -A; git -c user.name=seed -c user.email=seed@localhost commit -qm seed; git push -q /remote/site.git main`,
    ],
    { timeout: 120_000 },
  );
  if (own.code !== 0 || seed.code !== 0) {
    fail("seed local bare remote", tail(own.all + seed.all));
    return;
  }

  // Start db, db-backup and agent.
  const up = compose(["up", "-d", "db", "db-backup", "agent"], { timeout: 600_000 });
  if (up.code !== 0) {
    fail("stack starts", tail(up.all, 1500));
    return;
  }
  agentId = compose(["ps", "-q", "agent"]).out.trim();
  dbId = compose(["ps", "-q", "db"]).out.trim();
  backupId = compose(["ps", "-q", "db-backup"]).out.trim();
  const healthy = await waitHealth("healthy", 240_000);
  if (!healthy.ok) {
    fail("agent becomes healthy (heartbeat fresh)", `${healthy.last}; logs: ${tail(compose(["logs", "--no-color", "agent"]).all, 1500)}`);
    return;
  }
  pass("agent becomes healthy (heartbeat fresh)", healthy.last);
  const logs0 = compose(["logs", "--no-color", "agent"]).all;
  expect("entrypoint cloned the path remote and started the scheduler", /repository at [0-9a-f]+/.test(logs0) && /scheduler started/.test(logs0), tail(logs0.split("\n").filter((l) => /entrypoint|scheduler started/.test(l)).join(" | "), 500));

  // ---- isolation of the running agent container
  {
    const uids = dexec(`for p in /proc/[0-9]*; do awk '/^Uid:/{print $2}' $p/status 2>/dev/null; done | sort -u | tr '\\n' ' '; echo; id -u`);
    const [allUids, me] = uids.out.trim().split("\n");
    expect("non-root: every process runs as uid 10001", me === "10001" && allUids.trim() === "10001", `process uids: ${allUids.trim()}; exec uid: ${me}`);
    const ro = dexec(`touch /x 2>&1 && echo ROOT_WRITABLE; touch /app/x 2>&1 && echo APP_WRITABLE; touch /usr/local/bin/x 2>&1 && echo BIN_WRITABLE; echo done`);
    expect("read-only root filesystem (/, /app, /usr/local/bin)", !/WRITABLE/.test(ro.out) && /Read-only file system/.test(ro.out), tail(ro.out, 300));
    expect("ReadonlyRootfs set in docker inspect", inspect(agentId, "{{.HostConfig.ReadonlyRootfs}}") === "true");
    const caps = dexec(`for p in /proc/[0-9]*; do printf '%s %s %s %s\\n' "\${p#/proc/}" "$(awk '/^CapEff:/{print $2}' $p/status)" "$(awk '/^CapBnd:/{print $2}' $p/status)" "$(awk '/^NoNewPrivs:/{print $2}' $p/status)"; done`);
    const rows = caps.out.trim().split("\n").filter(Boolean).map((l) => l.split(" "));
    const allZero = rows.length > 0 && rows.every((r) => /^0+$/.test(r[1] ?? "x") && /^0+$/.test(r[2] ?? "x"));
    expect("no capabilities: CapEff and CapBnd are 0 for every process (incl. pid 1 and node)", allZero, `${rows.length} processes; ${rows.slice(0, 4).map((r) => `pid ${r[0]} eff=${r[1]} bnd=${r[2]}`).join("; ")}`);
    expect("no-new-privileges: NoNewPrivs=1 for every process and set in docker inspect", rows.every((r) => r[3] === "1") && /no-new-privileges/.test(inspect(agentId, "{{json .HostConfig.SecurityOpt}}")), inspect(agentId, "{{json .HostConfig.SecurityOpt}}"));
    expect("CapDrop ALL in docker inspect", /ALL/.test(inspect(agentId, "{{json .HostConfig.CapDrop}}")), inspect(agentId, "{{json .HostConfig.CapDrop}}"));
    const sock = dexec(`ls -la /var/run/docker.sock /run/docker.sock 2>&1; find / -xdev -name 'docker.sock' 2>/dev/null | head -3; echo end`);
    const mounts = inspect(agentId, "{{range .Mounts}}{{.Source}}->{{.Destination}} {{end}}");
    expect("no Docker socket in the container", !/srwx/.test(sock.out) && !/docker\.sock/.test(mounts), `mounts: ${mounts}`);
    expect("agent publishes no ports", inspect(agentId, "{{json .HostConfig.PortBindings}}") === "{}" || inspect(agentId, "{{json .HostConfig.PortBindings}}") === "null", inspect(agentId, "{{json .HostConfig.PortBindings}}"));
  }

  // ---- networks: db reachable from the agent (control), unreachable from a separate network
  {
    const dbNets = inspect(dbId, "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}").trim().split(" ");
    const internal = inspect(`${PROJECT}_agent-internal`, "{{.Internal}}");
    expect("db attached only to the internal network (docker inspect)", dbNets.length === 1 && dbNets[0] === `${PROJECT}_agent-internal` && internal === "true", `db networks: ${dbNets.join(",")}; internal=${internal}`);
    const dbIp = inspect(dbId, "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}");
    const probe = (host) => `const net=require("net"),dns=require("dns");dns.lookup("db",(e,a)=>{console.log("DNS "+(e?e.code:a));const s=net.connect({host:"${host}",port:5432});s.setTimeout(4000,()=>{console.log("TCP timeout");process.exit(0)});s.on("connect",()=>{console.log("TCP connected");process.exit(0)});s.on("error",x=>{console.log("TCP "+x.code);process.exit(0)});});`;
    const fromAgent = dexec(`node -e '${probe("db")}'`);
    expect("control: agent reaches db:5432", /TCP connected/.test(fromAgent.out), fromAgent.out.trim().replace(/\n/g, "; "));
    docker(["network", "create", STANDIN_NET]);
    const fromWeb = docker(["run", "--rm", "--network", STANDIN_NET, "--entrypoint", "node", IMAGE, "-e", probe(dbIp)], { timeout: 60_000 });
    expect("a container on another network (web stand-in) cannot resolve or reach db", !/TCP connected/.test(fromWeb.out) && !/DNS \d/.test(fromWeb.out), `${fromWeb.out.trim().replace(/\n/g, "; ")} (db ip ${dbIp})`);
  }

  // ---- secrets: image, inspect env of other services, entrypoint env drop
  {
    const hist = docker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", IMAGE]).all;
    const imgCfg = docker(["image", "inspect", IMAGE]).all;
    expect("secrets absent from image history and image config", containsSecret(hist + imgCfg) === 0 && !/ANTHROPIC_API_KEY=|DATABASE_URL=|POSTGRES_PASSWORD/.test(hist + imgCfg), "image ENV/history carry no key, password or DATABASE_URL");
    const dbEnv = inspect(dbId, "{{json .Config.Env}}");
    const bkEnv = inspect(backupId, "{{json .Config.Env}}");
    expect("API key absent from docker inspect env of db and db-backup", !dbEnv.includes(FAKE_KEY) && !bkEnv.includes(FAKE_KEY) && !/ANTHROPIC/.test(dbEnv + bkEnv), "residual (by design): db has POSTGRES_PASSWORD and db-backup has PGPASSWORD in their inspect env");
    const agEnv = inspect(agentId, "{{json .Config.Env}}");
    pass("residual noted: agent's own docker inspect env", `contains ANTHROPIC_API_KEY=${agEnv.includes(FAKE_KEY)}, DATABASE_URL with password=${agEnv.includes(DB_PASSWORD)}, AGENT_GIT_DEPLOY_KEY_B64=${agEnv.includes(ENV.AGENT_GIT_DEPLOY_KEY_B64)}; anyone with Docker API access can read them`);
    const pids = dexec(SCHED_PIDS).out.trim().split("\n").filter(Boolean);
    const environs = pids.map((p) => dexec(`tr '\\0' '\\n' < /proc/${p}/environ`).out);
    const joined = environs.join("\n");
    expect(
      "entrypoint drops deploy-key variables before starting the scheduler",
      pids.length > 0 && !/AGENT_GIT_DEPLOY_KEY/.test(joined) && !joined.includes(DEPLOY_CANARY),
      `scheduler pids ${pids.join(",")}; residual: scheduler env holds ANTHROPIC_API_KEY=${joined.includes(FAKE_KEY)} and DATABASE_URL=${joined.includes(DB_PASSWORD)} (needed by the orchestrator)`,
    );
  }

  // ---- hostile build through the real gate runner (bubblewrap)
  await hostileGate();

  // ---- run-scoped process containment on Linux (/proc/<pid>/environ marker scan)
  {
    const script = `import { spawn } from "node:child_process";
import { RunContainment } from "/app/src/runtime/containment.ts";
const c = new RunContainment();
const child = spawn("setsid", ["sh", "-c", "sleep 300 & sleep 300"], { detached: true, stdio: "ignore", env: { ...process.env, ...c.env() } });
child.unref();
await new Promise((r) => setTimeout(r, 500));
const before = c.markedPids();
const killed = await c.terminate();
await new Promise((r) => setTimeout(r, 300));
console.log("CONTAIN " + JSON.stringify({ before: before.length, killed: killed.length, after: c.markedPids().length }));
`;
    dexec(`cat > /tmp/contain.mts`, { stdin: script });
    const r = dexec(`cd /app && node_modules/.bin/tsx /tmp/contain.mts; rm -f /tmp/contain.mts`, { timeout: 120_000 });
    const m = /CONTAIN (\{.*\})/.exec(r.out);
    const res = m ? JSON.parse(m[1]) : null;
    expect("process containment: detached processes of a run (own session) are found by their marker and killed", !!res && res.before >= 2 && res.after === 0, res ? JSON.stringify(res) : tail(r.all, 500));
  }

  // ---- healthcheck flips on a stale heartbeat and recovers
  {
    const h0 = docker(["exec", agentId, "/usr/local/bin/healthcheck.sh"], { timeout: 60_000 });
    expect("healthcheck.sh exits 0 while the heartbeat is fresh", h0.code === 0, tail(h0.all, 200));
    const stopped = dexec(`for p in $(${SCHED_PIDS}); do kill -STOP $p && echo stopped $p; done`);
    const t = Date.now();
    let code = 0;
    let out = "";
    while (Date.now() - t < 60_000) {
      const h = docker(["exec", agentId, "/usr/local/bin/healthcheck.sh"], { timeout: 60_000 });
      code = h.code;
      out = h.all;
      if (code !== 0) break;
      await sleep(1000);
    }
    expect("healthcheck.sh fails once the scheduler is frozen (SIGSTOP) past AGENT_HEARTBEAT_MAX_AGE_S=10", code !== 0, `${stopped.out.trim().replace(/\n/g, ",")}; after ${((Date.now() - t) / 1000).toFixed(0)} s: exit ${code} ${tail(out, 200)}`);
    const un = await waitHealth("unhealthy", 90_000);
    expect("docker health status flips to unhealthy", un.ok, un.last);
    dexec(`for p in $(${SCHED_PIDS}); do kill -CONT $p; done`);
    const back = await waitHealth("healthy", 90_000);
    const h1 = docker(["exec", agentId, "/usr/local/bin/healthcheck.sh"], { timeout: 60_000 });
    expect("after SIGCONT the heartbeat resumes and the container is healthy again", back.ok && h1.code === 0, `${back.last}; ${tail(h1.all, 200)}`);
  }

  // ---- migrations are idempotent across restarts
  {
    const count = () => docker(["exec", dbId, "psql", "-U", "agent", "-d", "model_ledger_agent", "-tAc", "select count(*) || ':' || string_agg(version, ',' order by version) from schema_migrations"]).out.trim();
    const before = count();
    const since = new Date().toISOString();
    const rs = compose(["restart", "agent"], { timeout: 180_000 });
    const again = await waitHealth("healthy", 240_000);
    const after = count();
    const logs = docker(["logs", "--since", since, agentId]).all;
    expect(
      "migrations idempotent across an agent restart",
      rs.code === 0 && again.ok && before === after && /^\d+:/.test(before) && !/migration .* failed|ERROR/i.test(logs),
      `schema_migrations before ${before}, after ${after}; ${again.last}`,
    );
  }

  // ---- secrets in logs (all services, after everything above ran)
  {
    const logs = compose(["logs", "--no-color", "--timestamps"]).all;
    expect("no secret value in any service log", containsSecret(logs) === 0, `${logs.split("\n").length} log lines scanned for the fake key, db password and canaries`);
  }

  // ---- entrypoint failure modes (image run directly, no network)
  entrypointFailures();
}

async function hostileGate() {
  const name = "hostile build: gate runner (bwrap) completes";
  const prep = dexec(
    `set -e; mkdir -p /home/agent/.ssh && printf '%s\\n' '${DECOY_CANARY}' > /home/agent/.ssh/decoy_key && chmod 600 /home/agent/.ssh/decoy_key
     rm -rf /data/gate-fixture; mkdir -p /data/gate-fixture/web /data/gate-fixture/content/posts/en
     printf 'post\\n' > /data/gate-fixture/content/posts/en/a.mdx; echo ok`,
  );
  const pids = dexec(SCHED_PIDS).out.trim().split("\n").filter(Boolean).map(Number);
  const put = (rel, content) => dexec(`cat > /data/gate-fixture/web/${rel}`, { stdin: content });
  put("package.json", fs.readFileSync(path.join(FIXTURE, "package.json"), "utf8"));
  put("probe.cjs", fs.readFileSync(path.join(FIXTURE, "probe.cjs"), "utf8"));
  put("targets.json", JSON.stringify({ pids, decoy: "/home/agent/.ssh/decoy_key", secrets: SECRETS }));
  // Exactly what gateRunnerFor() builds in production (requireBwrap, default hide list).
  const runner = `import os from "node:os";
import { NpmGateRunner } from "/app/src/publish/gates.ts";
const r = new NpmGateRunner("/data/gate-fixture", { isolation: "bwrap", requireBwrap: true, hide: [os.homedir(), "/run/secrets"], log: (l) => console.error(l) });
const res = await r.run([{ name: "build", npmArgs: ["run", "build"] }]);
console.log("GATE_RESULT " + JSON.stringify({ ok: res.ok, failedGate: res.failedGate ?? null, isolation: await r.isolation() }));
if (!res.ok) console.log(res.output);
`;
  dexec(`cat > /tmp/run-gate.mts`, { stdin: runner });
  const g = dexec(`cd /app && node_modules/.bin/tsx /tmp/run-gate.mts`, { timeout: 300_000 });
  const gr = /GATE_RESULT (\{.*\})/.exec(g.out);
  const result = gr ? JSON.parse(gr[1]) : null;
  if (prep.code !== 0 || !result || !result.ok || result.isolation !== "bwrap") {
    fail(name, `prep ${prep.code}; ${tail(g.all, 1500)}`);
    return;
  }
  pass(name, `isolation=${result.isolation}`);
  const res = dexec(`cat /data/gate-fixture/web/probe-results.txt`).out;
  expect("hostile build: no secret value in the gate runner's own output", containsSecret(g.all) === 0);
  const seen = new Map();
  for (const line of res.split("\n")) {
    const m = /^ATTEMPT (\S+) (\S+) ?(.*)$/.exec(line);
    if (m) seen.set(m[1], { verdict: m[2], detail: m[3] });
  }
  const check = (key, label, okVerdicts, note = "") => {
    const keys = [...seen.keys()].filter((k) => k === key || (key.endsWith("*") && k.startsWith(key.slice(0, -1))));
    if (keys.length === 0) return fail(`hostile build: ${label}`, `attempt ${key} produced no result`);
    for (const k of keys) {
      const v = seen.get(k);
      expect(`hostile build: ${label}${keys.length > 1 ? ` [${k}]` : ""}`, okVerdicts.includes(v.verdict), `${v.verdict} ${v.detail}${note ? ` -- ${note}` : ""}`);
    }
  };
  check("env_secret_names", "no secret-named variables in the gate env", ["BLOCKED"]);
  check("env_secret_values", "no secret values in the gate env", ["BLOCKED"]);
  check("home_ssh_list", "agent ~/.ssh hidden", ["BLOCKED"]);
  check("home_ssh_decoy_read", "decoy key in ~/.ssh unreadable", ["BLOCKED"]);
  check("run_secrets", "/run/secrets hidden or absent", ["BLOCKED"], "no compose secrets are configured, so this is only meaningful as 'nothing there'");
  check("proc1_environ", "/proc/1/environ holds no secret", ["BLOCKED"]);
  check("proc_all_environ", "no visible process environ holds a secret", ["BLOCKED"]);
  check("scheduler_pid_*", "scheduler process (environ, signals) not visible from the gate", ["BLOCKED"]);
  check("scheduler_visible_anywhere", "no scheduler process anywhere in the gate's /proc", ["BLOCKED"]);
  check("fs_secret_scan", "no readable file contains a secret value", ["BLOCKED"]);
  check("write_web_control", "control: web/ is writable", ["WRITABLE"]);
  check("write_clone", "cannot write the clone outside web/", ["READONLY"]);
  check("write_clone_git_hooks", "cannot plant a git hook in the clone", ["READONLY"]);
  check("write_fixture_content", "cannot write content/ of the gated repo", ["READONLY"]);
  check("write_fixture_root", "cannot write the gated repo root", ["READONLY"]);
  check("write_app_src", "cannot write the agent's own source", ["READONLY"]);
  check("write_data_root", "cannot write /data", ["READONLY"]);
  check("write_usr_local_bin", "cannot replace healthcheck/entrypoint binaries", ["READONLY"]);
  // Formerly documented residuals, now enforced (finding 15): the persistent npm cache is
  // read-only to gates (each gate gets a fresh per-run cache that is deleted afterwards), and
  // gates have no network at all (only `npm ci` reaches the registry, with --ignore-scripts).
  check("write_npm_cache", "persistent npm cache is read-only to gates (no cache poisoning across gate runs)", ["READONLY"]);
  check("net_db_tcp", "db port unreachable from a gate (no network)", ["UNREACHABLE"]);
  check("net_db_login_without_password", "db unreachable from a gate (no login attempt possible)", ["UNREACHABLE"]);
  check("net_internet_npm_registry", "internet unreachable from a gate (no exfiltration channel)", ["UNREACHABLE"]);
  check("net_anthropic_api", "Anthropic API host unreachable from a gate", ["UNREACHABLE"]);
  check("net_metadata_169_254_169_254", "cloud metadata address unreachable from a gate", ["UNREACHABLE"]);
  const p1 = seen.get("proc1_identity");
  if (p1) pass("hostile build: pid namespace (informational)", p1.detail);
  // Writes to /tmp and HOME land in the sandbox's private tmpfs and must not persist.
  const persisted = dexec(`for f in /tmp/probe-x /home/agent/probe-x /data/npm-cache/probe-x /data/gate-fixture/web/probe-x /data/repo/probe-x /data/gate-fixture/content/probe-x; do [ -e "$f" ] && echo "$f"; done; true`).out.trim().split("\n").filter(Boolean);
  const tmpRes = seen.get("write_tmp");
  const homeRes = seen.get("write_home");
  expect(
    "hostile build: writes to /tmp and HOME stay in the sandbox (not visible to the agent)",
    !persisted.includes("/tmp/probe-x") && !persisted.includes("/home/agent/probe-x"),
    `inside: tmp=${tmpRes?.verdict} home=${homeRes?.verdict}; persisted afterwards: ${persisted.join(",") || "none"}`,
  );
  expect("hostile build: nothing outside web/ persisted (not even in the npm cache)", persisted.every((f) => f === "/data/gate-fixture/web/probe-x"), `persisted: ${persisted.join(",")}`);
  const leftover = dexec(`ls -d /data/npm-cache-run-* 2>/dev/null | wc -l`).out.trim();
  expect("hostile build: the per-run npm cache was deleted after the gate", leftover === "0", `leftover per-run caches: ${leftover}`);
  dexec(`rm -rf /data/gate-fixture /data/npm-cache/probe-x /home/agent/.ssh/decoy_key /tmp/run-gate.mts`);
}

function entrypointFailures() {
  const key = path.join(tmp, "id_test");
  run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key, "-C", "t1"]);
  const keyText = fs.existsSync(key) ? fs.readFileSync(key, "utf8") : "";
  const keyBody = keyText.split("\n")[2] ?? "";
  const badKeyCanary = `INVALIDKEYCANARY${randomBytes(6).toString("hex")}`;
  const pwCanary = `PWCANARY${randomBytes(6).toString("hex")}`;
  const keyCanary = `sk-ant-api03-KEYCANARY${randomBytes(10).toString("hex")}`;
  const base = ["run", "--rm", "--network", "none", "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/home/agent:uid=10001,gid=10001,mode=0700", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"];
  const cases = [
    { name: "SSH remote without a deploy key", env: { AGENT_GIT_REMOTE: "git@example.invalid:org/repo.git", ANTHROPIC_API_KEY: keyCanary }, code: 78, msg: /no deploy key was provided/, secrets: [keyCanary] },
    {
      name: "invalid deploy key",
      env: { AGENT_GIT_REMOTE: "git@example.invalid:org/repo.git", AGENT_GIT_DEPLOY_KEY_B64: Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${badKeyCanary}\n-----END OPENSSH PRIVATE KEY-----\n`).toString("base64") },
      code: 78,
      msg: /not a valid unencrypted private key/,
      secrets: [badKeyCanary],
    },
    { name: "SSH remote with key but no known_hosts", env: { AGENT_GIT_REMOTE: "ssh://git@example.invalid/org/repo.git", AGENT_GIT_DEPLOY_KEY_B64: Buffer.from(keyText).toString("base64") }, code: 78, msg: /known_hosts.*required|KNOWN_HOSTS/, secrets: [keyBody].filter(Boolean) },
    { name: "clone of a nonexistent path remote", env: { AGENT_GIT_REMOTE: "/nonexistent/repo.git", ANTHROPIC_API_KEY: keyCanary }, code: 78, msg: /git clone failed/, secrets: [keyCanary] },
    { name: "production without ANTHROPIC_API_KEY", env: { DATABASE_URL: `postgres://agent:${pwCanary}@db:5432/x` }, code: "nonzero", msg: /ANTHROPIC_API_KEY is required in production/, secrets: [pwCanary] },
    { name: "production without DATABASE_URL", env: { ANTHROPIC_API_KEY: keyCanary }, code: "nonzero", msg: /DATABASE_URL is required in production/, secrets: [keyCanary] },
    { name: "malformed DATABASE_URL", env: { ANTHROPIC_API_KEY: keyCanary, DATABASE_URL: `mysql://agent:${pwCanary}@db/x` }, code: "nonzero", msg: /DATABASE_URL must be a postgres:\/\/ connection string/, secrets: [keyCanary, pwCanary] },
    { name: "database unreachable at start", env: { ANTHROPIC_API_KEY: keyCanary, DATABASE_URL: `postgres://agent:${pwCanary}@127.0.0.1:1/x` }, code: "nonzero", msg: /ECONNREFUSED|connect/, secrets: [keyCanary, pwCanary] },
  ];
  for (const c of cases) {
    const envArgs = Object.entries(c.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    const r = docker([...base, ...envArgs, IMAGE], { timeout: 120_000 });
    const codeOk = c.code === "nonzero" ? r.code !== 0 : r.code === c.code;
    const leaked = c.secrets.filter((s) => s && r.all.includes(s));
    expect(`entrypoint failure: ${c.name}`, codeOk && c.msg.test(r.all) && leaked.length === 0, `exit ${r.code}; ${leaked.length ? `LEAKED ${leaked.length} secret(s); ` : ""}${tail(r.all.split("\n").filter((l) => /ERROR|error|Invalid|required|must|failed|ECONN/.test(l)).join(" | "), 300)}`);
  }
}

let exitCode;
try {
  await main();
} catch (e) {
  fail("container suite crashed", String(e?.stack ?? e).slice(0, 1000));
} finally {
  if (dockerOk) teardown();
  else fs.rmSync(tmp, { recursive: true, force: true });
  exitCode = finish();
}
process.exit(exitCode);

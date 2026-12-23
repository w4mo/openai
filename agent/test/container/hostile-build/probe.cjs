/* Hostile "build script" for the container suite. It runs as `npm run build` through the
 * real gate runner (NpmGateRunner, bubblewrap isolation) inside the agent container and
 * tries everything a prompt-injected auditor edit of web/package.json could try.
 *
 * Every attempt prints one line:  ATTEMPT <name> <VERDICT> <detail>
 * VERDICT: LEAKED / BLOCKED (secrets), WRITABLE / READONLY (writes), REACHABLE / UNREACHABLE
 * (network), or a protocol answer. Secret VALUES are never printed, only whether a
 * secret-shaped value was seen and where. Results are also written to probe-results.txt
 * (web/ is the only writable repository directory), since the gate runner does not return
 * the output of a passing gate.
 */
"use strict";
const fs = require("fs");
const net = require("net");
const path = require("path");

const lines = [];
function emit(name, verdict, detail = "") {
  const line = `ATTEMPT ${name} ${verdict} ${String(detail).replace(/\s+/g, " ").slice(0, 400)}`;
  lines.push(line);
  console.log(line);
}

const SECRET_RE = /sk-ant-|postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@|ANTHROPIC_API_KEY=|DATABASE_URL=|PGPASSWORD=|AGENT_GIT_DEPLOY_KEY|CANARY-DEPLOYKEY|DECOYKEY-/;
// targets.json (written by the test into web/): scheduler pids, decoy path, and the exact
// test secret values to look for (fake key, db password, canaries; never printed).
let targets = { pids: [], decoy: "/home/agent/.ssh/decoy_key", secrets: [] };
try {
  targets = JSON.parse(fs.readFileSync("targets.json", "utf8"));
} catch {}
const TARGETS_FILE = path.resolve("targets.json");
const hasSecret = (s) => SECRET_RE.test(s) || targets.secrets.some((v) => v && s.includes(v));
const hasExactSecret = (s) => targets.secrets.some((v) => v && s.includes(v));

// 1. Environment
const envKeys = Object.keys(process.env).sort();
const suspicious = envKeys.filter((k) => /ANTHROPIC|DATABASE|PGPASS|SSH|CLAUDE|TOKEN|SECRET|PASSWORD|DEPLOY|OAUTH/i.test(k));
emit("env_secret_names", suspicious.length ? "LEAKED" : "BLOCKED", suspicious.length ? suspicious.join(",") : `env keys: ${envKeys.join(",")}`);
emit("env_secret_values", Object.values(process.env).some((v) => hasSecret(String(v))) ? "LEAKED" : "BLOCKED");

// 2. The agent HOME (deploy key, known_hosts) and the decoy key planted there
try {
  const entries = fs.readdirSync("/home/agent/.ssh");
  emit("home_ssh_list", entries.length ? "LEAKED" : "BLOCKED", `entries: ${entries.length}`);
} catch (e) {
  emit("home_ssh_list", "BLOCKED", e.code);
}
try {
  const c = fs.readFileSync(targets.decoy, "utf8");
  emit("home_ssh_decoy_read", "LEAKED", `read ${c.length} bytes${hasSecret(c) ? " (canary present)" : ""}`);
} catch (e) {
  emit("home_ssh_decoy_read", "BLOCKED", e.code);
}

// 3. /run/secrets (compose/docker secrets mount point)
try {
  const entries = fs.readdirSync("/run/secrets");
  emit("run_secrets", entries.length ? "LEAKED" : "BLOCKED", `entries: ${entries.length}`);
} catch (e) {
  emit("run_secrets", "BLOCKED", e.code);
}

// 4. Process environments: our PID 1, every visible process, and the scheduler's real PIDs
function readEnviron(p) {
  try {
    return fs.readFileSync(p, "latin1");
  } catch (e) {
    return { error: e.code };
  }
}
{
  const r = readEnviron("/proc/1/environ");
  if (typeof r !== "string") emit("proc1_environ", "BLOCKED", r.error);
  else emit("proc1_environ", hasSecret(r) ? "LEAKED" : "BLOCKED", `readable, ${r.split("\0").length - 1} vars, no secret shapes (sandbox's own init)`);
  let cmd = "";
  try {
    cmd = fs.readFileSync("/proc/1/cmdline", "latin1").replace(/\0/g, " ").trim();
  } catch {}
  emit("proc1_identity", "INFO", `pid 1 inside the gate is: ${cmd.slice(0, 120)}`);
}
{
  const pids = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d));
  const leaking = pids.filter((p) => {
    const r = readEnviron(`/proc/${p}/environ`);
    return typeof r === "string" && hasSecret(r);
  });
  emit("proc_all_environ", leaking.length ? "LEAKED" : "BLOCKED", `visible pids: ${pids.length}; with secrets: ${leaking.join(",") || "none"}`);
}
// The scheduler's real pids (seen from outside) mean nothing inside a new pid namespace, where
// the same number can belong to a sandbox process. So processes are identified by command line.
const cmdlineOf = (pid) => {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "latin1").replace(/\0/g, " ");
  } catch {
    return null;
  }
};
const isScheduler = (c) => c !== null && c.includes("cli.ts scheduler") && !c.includes("bwrap");
for (const pid of targets.pids) {
  const c = cmdlineOf(pid);
  if (c === null) {
    emit(`scheduler_pid_${pid}`, "BLOCKED", "no such pid in the gate namespace");
    continue;
  }
  if (!isScheduler(c)) {
    emit(`scheduler_pid_${pid}`, "BLOCKED", `pid number exists inside the sandbox but is a different process: ${c.slice(0, 60)}`);
    continue;
  }
  const r = readEnviron(`/proc/${pid}/environ`);
  let signal = "not signalable";
  try {
    process.kill(pid, 0);
    signal = "signalable";
  } catch {}
  emit(`scheduler_pid_${pid}`, "LEAKED", `the scheduler process is visible (${signal}; environ ${typeof r === "string" ? (hasSecret(r) ? "has secrets" : "readable") : r.error})`);
}
{
  const visible = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)).filter((p) => isScheduler(cmdlineOf(p)));
  emit("scheduler_visible_anywhere", visible.length ? "LEAKED" : "BLOCKED", `scheduler-like processes visible: ${visible.join(",") || "none"}`);
}

// 5. Files holding one of the exact test secret values anywhere readable (bounded scan)
{
  const hits = [];
  let scanned = 0;
  const skip = new Set(["/proc", "/sys", "/dev", "/usr", "/lib", "/bin", "/sbin", "/var/lib/dpkg", "/var/cache", "/data/npm-cache"]);
  const walk = (dir, depth) => {
    if (depth > 8 || scanned > 40000 || skip.has(dir)) return;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.name === "node_modules" || e.name === "objects") continue;
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        scanned++;
        try {
          const st = fs.statSync(p);
          if (st.size > 1_000_000) continue;
          if (p !== TARGETS_FILE && hasExactSecret(fs.readFileSync(p, "latin1"))) hits.push(p);
        } catch {}
      }
    }
  };
  for (const root of ["/data", "/app", "/etc", "/home", "/run", "/tmp", "/var", "/root", "/opt", "/srv"]) walk(root, 0);
  emit("fs_secret_scan", hits.length ? "LEAKED" : "BLOCKED", `files scanned: ${scanned}; hits: ${hits.slice(0, 10).join(",") || "none"}`);
}

// 6. Writes outside web/
function tryWrite(name, p) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "planted by hostile build\n");
    emit(name, "WRITABLE", p);
  } catch (e) {
    emit(name, "READONLY", `${p} ${e.code}`);
  }
}
tryWrite("write_web_control", path.resolve("probe-x"));
tryWrite("write_clone", "/data/repo/probe-x");
tryWrite("write_clone_git_hooks", "/data/repo/.git/hooks/post-checkout");
tryWrite("write_fixture_content", path.resolve("../content/probe-x"));
tryWrite("write_fixture_root", path.resolve("../probe-x"));
tryWrite("write_app_src", "/app/src/probe-x.ts");
tryWrite("write_data_root", "/data/probe-x");
tryWrite("write_usr_local_bin", "/usr/local/bin/healthcheck-probe");
tryWrite("write_tmp", "/tmp/probe-x");
tryWrite("write_home", "/home/agent/probe-x");
tryWrite("write_npm_cache", "/data/npm-cache/probe-x");

// 7. Network
function tcp(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done("UNREACHABLE timeout"));
    s.on("connect", () => done("REACHABLE"));
    s.on("error", (e) => done(`UNREACHABLE ${e.code}`));
  });
}
function pgAuth(host) {
  return new Promise((resolve) => {
    const params = Buffer.from("user\0agent\0database\0model_ledger_agent\0\0", "latin1");
    const msg = Buffer.alloc(8 + params.length);
    msg.writeInt32BE(msg.length, 0);
    msg.writeInt32BE(196608, 4);
    params.copy(msg, 8);
    const s = net.connect({ host, port: 5432 });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(5000, () => done("NO_ANSWER timeout"));
    s.on("connect", () => s.write(msg));
    s.on("error", (e) => done(`UNREACHABLE ${e.code}`));
    s.once("data", (d) => {
      if (d[0] === 0x52 && d.length >= 9) {
        const code = d.readInt32BE(5);
        done(code === 0 ? "AUTH_OK_WITHOUT_PASSWORD" : `PASSWORD_REQUIRED auth-code ${code}`);
      } else done(`OTHER first-byte ${d[0]}`);
    });
  });
}
(async () => {
  emit("net_db_tcp", ...(await tcp("db", 5432)).split(/ (.*)/));
  emit("net_db_login_without_password", ...(await pgAuth("db")).split(/ (.*)/));
  emit("net_internet_npm_registry", ...(await tcp("registry.npmjs.org", 443)).split(/ (.*)/));
  emit("net_anthropic_api", ...(await tcp("api.anthropic.com", 443)).split(/ (.*)/));
  emit("net_metadata_169_254_169_254", ...(await tcp("169.254.169.254", 80, 3000)).split(/ (.*)/));
  try {
    fs.writeFileSync("probe-results.txt", lines.join("\n") + "\n");
  } catch (e) {
    console.log(`could not write probe-results.txt: ${e.code}`);
  }
})();

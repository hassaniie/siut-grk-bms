#!/usr/bin/env node
// Start the gateway (port 4100) and the HMI (port 3000) together with prefixed output, and the BACnet bridge when the
// site's field.json has a BACnet connection (apps/bacnet-bridge; set up with npm run bridge:setup).
//   npm run dev            → development (watch mode, hot reload)
//   npm start              → production (builds the HMI first if needed)
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const prod = process.argv.includes("--prod");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

if (prod && !existsSync(join(root, "apps/hmi/.next/BUILD_ID"))) {
  console.log("[dev] building the HMI for production…");
  const b = spawnSync(npm, ["run", "build", "-w", "@bms/hmi"], { cwd: root, stdio: "inherit" });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const procs = [
  { name: "gateway", color: "\x1b[36m", args: ["run", prod ? "start" : "dev", "-w", "@bms/gateway"] },
  { name: "hmi    ", color: "\x1b[35m", args: ["run", prod ? "start" : "dev", "-w", "@bms/hmi"] },
];

// the BACnet bridge: started when field.json names a BACnet device (or BMS_BRIDGE=1; BMS_BRIDGE=0 never), configured by
// BMS_BRIDGE_BACNET / BMS_BRIDGE_INSTANCE / BMS_BRIDGE_LISTEN / BMS_BRIDGE_KEY (docs/INTEGRATION.md, section 4b)
const dataDir = resolve(join(root, "apps/gateway"), process.env.BMS_DATA_DIR ?? "data");
const python = process.env.BMS_BRIDGE_PYTHON ?? join(root, "apps/bacnet-bridge/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const wantsBridge = () => {
  if (process.env.BMS_BRIDGE === "0" || process.env.BMS_BRIDGE === "1") return process.env.BMS_BRIDGE === "1";
  try {
    const f = JSON.parse(readFileSync(join(dataDir, "field.json"), "utf8"));
    return Object.values(f.connections ?? {}).some((c) => c?.protocol === "bacnet");
  } catch {
    return false;
  }
};
if (wantsBridge()) {
  if (existsSync(python)) procs.push({ name: "bacnet ", color: "\x1b[33m", cmd: python, args: ["-I", join(root, "apps/bacnet-bridge/bridge.py")], optional: true });
  else console.log("[dev] field.json names a BACnet device but the bridge is not set up: npm run bridge:setup (docs/INTEGRATION.md, 4b)");
}

// S7: in production each process is supervised: restarted when it exits (after 1, 2, 5, 10, then 30 s), and the
// gateway also when it stops answering its health check for 20 s (hung, not crashed). The operating system's service
// manager (systemd, a Windows service) keeps this launcher itself running; see docs/INTEGRATION.md.
const BACKOFF_S = [1, 2, 5, 10, 30];
const children = new Map();
let closing = false;

function start(proc, attempt = 0) {
  // BMS_SUPERVISED: a gateway that must restart itself (a standby taking over) just exits and is started again here
  const child = spawn(proc.cmd ?? npm, proc.args, { cwd: root, env: { ...process.env, FORCE_COLOR: "1", ...(prod ? { BMS_SUPERVISED: "1" } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
  const prefix = `${proc.color}[${proc.name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (d) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) out.write(prefix + l + "\n");
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  const startedAt = Date.now();
  child.on("exit", (code, signal) => {
    console.log(`${prefix}exited with ${signal ?? `code ${code}`}`);
    if (closing) return;
    if (!prod) return proc.optional ? undefined : shutdown(code ?? 0); // development: one stops, all stop (the bridge aside)
    // a process that ran ten minutes counts as recovered: the next failure waits a second again
    const next = Date.now() - startedAt > 600_000 ? 0 : attempt + 1;
    const wait = BACKOFF_S[Math.min(next, BACKOFF_S.length - 1)];
    console.log(`${prefix}restarting in ${wait} s (watchdog)`);
    setTimeout(() => !closing && start(proc, next), wait * 1000);
  });
  children.set(proc.name, child);
  return child;
}
for (const p of procs) start(p);

// the gateway's health check (production only, plain HTTP): 4 failures 5 s apart after a 30 s start-up grace → restart
if (prod && !process.env.BMS_TLS_CERT) {
  const port = Number(process.env.BMS_PORT ?? 4100);
  let fails = 0;
  setTimeout(() => {
    setInterval(async () => {
      if (closing) return;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) });
        fails = res.ok ? 0 : fails + 1;
      } catch {
        fails++;
      }
      if (fails >= 4) {
        fails = 0;
        const gw = children.get("gateway");
        console.log(`\x1b[36m[gateway]\x1b[0m not answering its health check for 20 s: killing it so the watchdog restarts it`);
        gw?.kill("SIGKILL");
      }
    }, 5000);
  }, 30_000);
}

function shutdown(code) {
  if (closing) return;
  closing = true;
  for (const c of children.values()) if (c.exitCode === null) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 400);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log(`[dev] ${prod ? "production (supervised)" : "development"} — HMI http://localhost:3000 · gateway http://localhost:4100${procs.length > 2 ? " · BACnet bridge" : ""} · Ctrl+C stops all`);

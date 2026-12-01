// The field-driver process (S7). The gateway forks it and sends it the field configuration; it polls the devices and
// reports values back over IPC in batches every 100 ms, with a heartbeat every second. A driver that crashes or
// hangs takes only this process down: the gateway's watchdog restarts it, and the API, alarms and consoles carry on.
import type { Quality, Scalar } from "@bms/shared";
import { type FieldAction, type FieldConfig } from "./field-config";
import { FieldEngine, type PointMeta } from "./field-engine";

type In =
  | { t: "config"; config: FieldConfig; points: [string, PointMeta][] }
  | { t: "write"; rid: number; id: string; value: Scalar }
  | { t: "action"; rid: number; conn: string; spec: FieldAction; object?: string; user: string }
  | { t: "stop" };

let engine: FieldEngine | null = null;
let batch: [string, Scalar, Quality, number | undefined][] = [];
const send = (m: unknown) => {
  if (process.connected) process.send?.(m);
};

process.on("message", (m: In) => {
  if (m.t === "config") {
    engine?.stop();
    engine = new FieldEngine(m.config, new Map(m.points), {
      value: (id, v, q, ts) => void batch.push([id, v, q, ts]),
      status: (conn, state, detail) => send({ t: "status", conn, state, detail }),
    });
    engine.start();
    send({ t: "ready" });
  } else if (m.t === "write") {
    if (!engine) return send({ t: "writeResult", rid: m.rid, ok: false, reason: "Field drivers not configured" });
    engine.write(m.id, m.value).then((r) => send({ t: "writeResult", rid: m.rid, ...r }), (e: Error) => send({ t: "writeResult", rid: m.rid, ok: false, reason: e.message }));
  } else if (m.t === "action") {
    if (!engine) return send({ t: "writeResult", rid: m.rid, ok: false, reason: "Field drivers not configured" });
    engine.action(m.conn, m.spec, m.object, m.user).then((r) => send({ t: "writeResult", rid: m.rid, ...r }), (e: Error) => send({ t: "writeResult", rid: m.rid, ok: false, reason: e.message }));
  } else if (m.t === "stop") {
    engine?.stop();
    process.exit(0);
  }
});
setInterval(() => {
  if (!batch.length) return;
  send({ t: "values", rows: batch });
  batch = [];
}, 100);
setInterval(() => send({ t: "hb", at: Date.now() }), 1000);
// the gateway went away: so does the field process
process.on("disconnect", () => process.exit(0));

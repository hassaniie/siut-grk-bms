// A stand-in for the field-driver process: reports every point as 42, confirms writes, crashes or hangs on request.
let hang = false;
process.on("message", (m) => {
  if (m.t === "config") {
    process.send({ t: "ready" });
    process.send({ t: "values", rows: m.points.map(([id]) => [id, 42, "good", Date.now()]) });
    process.send({ t: "status", conn: "stub", state: "up" });
  } else if (m.t === "write") process.send({ t: "writeResult", rid: m.rid, ok: true });
  else if (m.t === "crash") process.exit(3);
  else if (m.t === "hang") hang = true;
  else if (m.t === "stop") process.exit(0);
});
setInterval(() => { if (!hang) process.send({ t: "hb", at: Date.now() }); }, 200);
process.on("disconnect", () => process.exit(0));

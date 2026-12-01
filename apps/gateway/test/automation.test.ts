import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DevicesFile, PointDef, Scalar } from "@bms/shared";
import { buildRegistry } from "@bms/shared";
import { Automation } from "../src/core/automation";
import { EventLog } from "../src/core/events";
import { TagDB } from "../src/core/tagdb";

// Cause & effect on a real site: no demo plant, only the point database (as the field drivers fill it) and the
// gateway's driver, here a stand-in that records every command, confirms it like a device would (the new value is read
// back into the database), or refuses it the way an unmapped device is refused.
const here = path.dirname(fileURLToPath(import.meta.url));
const devicesFile = JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/shared/src/config/devices.json"), "utf8")) as DevicesFile;
const reg = buildRegistry(devicesFile.devices);

function site() {
  const t = { now: Date.parse("2026-11-25T05:00:00Z") };
  const db = new TagDB(reg, () => t.now);
  const events = new EventLog(() => t.now);
  const sent: string[] = [];
  const refuse = new Map<string, string>();
  const driver = {
    write: async (p: PointDef, v: Scalar) => {
      sent.push(`${p.id}=${String(v)}`);
      const why = refuse.get(p.id);
      if (why) return { ok: false, reason: why };
      db.set(p.idx, v); // the device reports the commanded value
      return { ok: true };
    },
    action: async (_d: unknown, system: string | undefined, action: string, args: Record<string, unknown>) => {
      sent.push(`${system}.${action} ${JSON.stringify(args)}`);
      const why = refuse.get(`${system}.${action}`);
      return why ? { ok: false, reason: why } : { ok: true };
    },
  };
  const auto = new Automation({ reg, db, events, now: () => t.now, roomName: (r) => r ?? "" });
  auto.bind(driver, false);
  return { db, events, sent, refuse, auto };
}
const AHU_N = reg.devices.filter((d) => d.kind === "ahu").length;
const EF_N = reg.devices.filter((d) => d.kind === "ef").length;

describe("cause & effect without the demo plant", () => {
  it("answers a fire on the panel with real commands, says which were not confirmed, and restores on the reset", async () => {
    const s = site();
    s.db.set("GF.AHU2.HV.AHU02.on", true);
    s.db.set("GF.AHU2.HV.AHU02.status", "run");
    s.db.set("GF.ELSE.HV.AC06.on", true); // the split AC in the Emergency's electrical room (zone GF-E)
    s.db.set("GF.ELSE.HV.AC06.status", "run");
    s.refuse.set("GF.DTU.HV.EF03.on", "Starter not answering");
    s.refuse.set("pa.broadcast", "No field driver handles this action yet");

    s.db.set("GF.EMR.FA.SD01.state", "alarm"); // the panel reports smoke in the Emergency department
    await s.auto.settled();
    const run = s.auto.runs.find((r) => r.rule === "CE-01" && r.zone === "GF-E")!;
    expect(run.active).toBe(true);
    expect(run.steps.map((x) => x.status)).toEqual(["failed", "done", "failed", "failed", "done", "skipped", "skipped"]);
    // the fire interlock: every AHU and exhaust fan, those not read yet included; one did not confirm, and the step says which and why
    expect(run.steps[0].label).toBe(`Stop ${AHU_N} AHUs and ${EF_N} exhaust fans (fire interlock): 1 of ${AHU_N + EF_N} not confirmed (EF-03: Starter not answering)`);
    expect(run.steps[1].label).toBe("Switch off 1 split AC in GF-E");
    expect(run.steps[2].label).toMatch(/Code Red evacuation → PA-Z\d+: not confirmed \(.*No field driver handles this action yet\)/);
    expect(run.steps[5].label).toMatch(/fire panel's own output/);
    expect(s.sent).toEqual(expect.arrayContaining(["GF.AHU2.HV.AHU02.on=false", "RF.AHU3.HV.AHU05.on=false", "FF.ISO1.HV.EF07.on=false", "GF.ELSE.HV.AC06.on=false"]));
    expect(s.sent).not.toContain("GF.IT.HV.AC03.on=false"); // a split AC in another zone keeps its room cool
    expect(s.sent.some((c) => c.startsWith("lighting.emergency") && c.includes('"floor":"GF"') && c.includes('"on":true'))).toBe(true);
    expect(s.events.recent(20).some((e) => /Cause & effect complete for zone GF-E: 3 steps not confirmed/.test(e.text))).toBe(true);

    // a detector that stops answering keeps its last state: losing it never ends the fire response
    s.db.setQuality("GF.EMR.FA.SD01.state", "bad");
    s.db.set("GF.EMR.FA.SD02.state", "alarm"); // the same zone: no second response
    s.db.set("FF.SBE.FA.SD01.state", "alarm"); // smoke spreads upstairs: a response for that zone too
    await s.auto.settled();
    expect(s.auto.runs.filter((r) => r.rule === "CE-01" && r.active).map((r) => r.zone).sort()).toEqual(["FF-E", "GF-E"]);

    // the panel is reset: every detector reports normal; what was switched off comes back, and All Clear is attempted
    s.sent.length = 0;
    for (const id of ["GF.EMR.FA.SD01.state", "GF.EMR.FA.SD02.state", "FF.SBE.FA.SD01.state"]) s.db.set(id, "normal");
    await s.auto.settled();
    expect(s.auto.runs.filter((r) => r.rule === "CE-01" && r.active)).toHaveLength(0);
    expect(s.sent).toContain("GF.AHU2.HV.AHU02.on=true");
    expect(s.sent).toContain("GF.ELSE.HV.AC06.on=true");
    expect(s.sent).not.toContain("RF.AHU3.HV.AHU05.on=true"); // its state was never read: not switched on by the BMS
    expect(s.sent).not.toContain("GF.DTU.HV.EF03.on=true"); // never confirmed off, so not switched back on
    expect(s.sent.some((c) => c.startsWith("lighting.emergency") && c.includes('"on":false'))).toBe(true);
    expect(s.events.recent(20).find((e) => e.text.startsWith("Fire reset"))?.text).toMatch(/not confirmed: PA \(No field driver handles this action yet\)/);
  });

  it("commands units whose state is not known, and says when the split ACs are not connected", async () => {
    const s = site();
    s.refuse.set("GF.AHU1.HV.AHU01.on", "No field connection serves this point");
    s.db.set("GF.OPD1.FA.SD01.state", "alarm");
    await s.auto.settled();
    const run = s.auto.runs[0];
    expect(run.zone).toBe("GF-W");
    expect(run.steps[0]).toMatchObject({ status: "failed", label: `Stop ${AHU_N} AHUs and ${EF_N} exhaust fans (fire interlock): 1 of ${AHU_N + EF_N} not confirmed (AHU-01: No field connection serves this point)` });
    expect(run.steps[1]).toMatchObject({ status: "skipped", label: "Split ACs in GF-W: no readings (not connected to the BMS)" });
  });

  it("follows the ATS through a WAPDA failure, and stops the pumps and opens the inlet when the tanks run low", async () => {
    const s = site();
    for (const ph of ["detect", "starting", "closing", "on-gen"]) s.db.set("RF.LV.EN.ATS01.phase", ph);
    const ats = s.auto.runs.find((r) => r.rule === "CE-02")!;
    expect(ats.steps.map((x) => x.status)).toEqual(["done", "done", "done"]);
    s.db.set("RF.LV.EN.ATS01.phase", "grid");
    expect(ats).toMatchObject({ active: false, trigger: "WAPDA 11 kV supply lost · restored" });

    for (const p of ["SITE.PMP.WT.P01", "SITE.PMP.WT.P02"]) s.db.set(`${p}.mode`, "auto");
    s.db.set("SITE.WH1.WT.UGT1.level", 30);
    s.db.set("SITE.WH2.WT.UGT2.level", 9);
    await s.auto.settled();
    expect(s.auto.runs.some((r) => r.rule === "CE-03")).toBe(false); // one tank low is not low-low for the plant
    s.db.set("SITE.WH1.WT.UGT1.level", 8);
    await s.auto.settled();
    const water = s.auto.runs.find((r) => r.rule === "CE-03")!;
    expect(water.steps.map((x) => x.status)).toEqual(["done", "done"]);
    expect(s.sent).toEqual(expect.arrayContaining(["SITE.PMP.WT.P01.mode=manual", "SITE.PMP.WT.P01.run=false", "SITE.PMP.WT.P02.run=false", "SITE.PMP.WT.V01.open=true"]));
    s.db.set("SITE.WH1.WT.UGT1.level", 16); // refilled above 15 %
    await s.auto.settled();
    expect(water.active).toBe(false);
    expect(s.db.get("SITE.PMP.WT.P01.mode")).toBe("auto");
  });

  it("does nothing on a standby gateway", async () => {
    const s = site();
    s.auto.passive = true;
    s.db.set("GF.EMR.FA.SD01.state", "alarm");
    await s.auto.settled();
    expect(s.auto.runs).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
  });
});

#!/usr/bin/env python3
"""
A simulated BACnet fire alarm panel, to test the bridge and the gateway without the real one (and for demos).

A BACnet/IP device with the Emergency department's fire devices as life-safety points (two smoke detectors with their
obscuration reading, the corridor's manual call point), their life-safety zone, the sounder, and the panel's status
objects. It behaves like an addressable panel: alarms latch until reset, LifeSafetyOperation silences, re-sounds and
resets (a reset is refused while a detector still senses smoke), writing "active" to binary-value 4 acknowledges, and
writing a point's mode to "disabled" isolates it. A text control port injects smoke, call points and faults:

    .venv/bin/python sim_panel.py --address 127.0.0.1:47809 --instance 1001 --control 127.0.0.1:47910
    printf 'smoke 1\\n' | nc 127.0.0.1 47910        # also: clear [n], callpoint 3, fault 2, restore 2, status
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import math
import random
import signal

from bacpypes3.apdu import SimpleAckPDU
from bacpypes3.errors import ExecutionError
from bacpypes3.ipv4.app import NormalApplication
from bacpypes3.local.analog import AnalogValueObject
from bacpypes3.local.binary import BinaryInputObject, BinaryValueObject
from bacpypes3.local.cov import GenericCriteria
from bacpypes3.local.device import DeviceObject
from bacpypes3.local.object import Object as _Object
from bacpypes3.object import LifeSafetyPointObject as _LifeSafetyPoint
from bacpypes3.object import LifeSafetyZoneObject as _LifeSafetyZone
from bacpypes3.object import MultiStateInputObject as _MultiStateInput
from bacpypes3.pdu import IPv4Address

log = logging.getLogger("sim-panel")
SMOKE_PRE, SMOKE_ALARM = 2.5, 4.0  # %/m, as the gateway's own simulator
STATUS = {"normal": 1, "fire": 2, "fault": 3, "supervisory": 4, "disabled": 5}


class LifeSafetyPoint(_Object, _LifeSafetyPoint):
    _cov_criteria = GenericCriteria


class LifeSafetyZone(_Object, _LifeSafetyZone):
    _cov_criteria = GenericCriteria


class MultiStateInputObject(_Object, _MultiStateInput):
    # bacpypes3 0.0.110 gives multi-state objects the analog COV rule (it needs a COV increment they do not have)
    _cov_criteria = GenericCriteria


def lsp(instance: int, name: str, kind: str, reading: float | None) -> LifeSafetyPoint:
    extra = {"directReading": reading, "units": "percentObscurationPerMeter"} if reading is not None else {}
    return LifeSafetyPoint(
        objectIdentifier=("lifeSafetyPoint", instance), objectName=name, description=kind, deviceType=kind,
        presentValue="quiet", trackingValue="quiet", statusFlags=[0, 0, 0, 0], eventState="normal",
        reliability="noFaultDetected", outOfService=False, mode="on", acceptedModes=["on", "disabled"],
        silenced="unsilenced", operationExpected="none", **extra,
    )


def bv(instance: int, name: str) -> BinaryValueObject:
    return BinaryValueObject(objectIdentifier=("binaryValue", instance), objectName=name, presentValue="inactive", statusFlags=[0, 0, 0, 0], eventState="normal", outOfService=False)


def bi(instance: int, name: str) -> BinaryInputObject:
    return BinaryInputObject(objectIdentifier=("binaryInput", instance), objectName=name, presentValue="inactive", statusFlags=[0, 0, 0, 0], eventState="normal", outOfService=False, polarity="normal")


class Detector:
    def __init__(self, obj: LifeSafetyPoint, kind: str, base: float) -> None:
        self.obj, self.kind, self.base, self.value = obj, kind, base, base
        self.inject: tuple[float, float] | None = None  # (rate per second, peak)
        self.decay = False
        self.latched = False
        self.fault = False


class Panel:
    def __init__(self, instance: int) -> None:
        self.device = DeviceObject(objectIdentifier=("device", instance), objectName="FACP-01 (simulated)", vendorIdentifier=999, description="Simulated addressable fire alarm panel, SIUT GRK")
        self.dets = {
            1: Detector(lsp(1, "SD-GF-047", "smoke detector, Emergency", 0.18), "smoke", 0.18),
            2: Detector(lsp(2, "SD-GF-048", "smoke detector, Emergency", 0.22), "smoke", 0.22),
            3: Detector(lsp(3, "MCP-GF-010", "manual call point, Corridor 6", None), "mcp", 0.0),
        }
        self.zone = LifeSafetyZone(
            objectIdentifier=("lifeSafetyZone", 3), objectName="Zone GF-E", description="Ground floor east (Emergency)",
            presentValue="quiet", trackingValue="quiet", statusFlags=[0, 0, 0, 0], eventState="normal",
            reliability="noFaultDetected", outOfService=False, mode="on", acceptedModes=["on", "disabled"],
            silenced="unsilenced", operationExpected="none",
        )
        self.sounder, self.sounder_fault = bi(1, "SND-GF-016 sounding"), bi(2, "SND-GF-016 circuit fault")
        self.status = MultiStateInputObject(objectIdentifier=("multiStateInput", 1), objectName="Panel status", presentValue=1, numberOfStates=5, stateText=["Normal", "Fire", "Fault", "Supervisory", "Disabled"], statusFlags=[0, 0, 0, 0], eventState="normal", outOfService=False)
        self.fire, self.common_fault, self.silenced, self.acked, self.buzzer, self.disablements = (bv(1, "Fire"), bv(2, "Common fault"), bv(3, "Sounders silenced"), bv(4, "Alarms acknowledged"), bv(5, "Panel buzzer"), bv(6, "Disablements"))
        self.in_alarm = AnalogValueObject(objectIdentifier=("analogValue", 1), objectName="Devices in alarm", presentValue=0.0, units="noUnits", covIncrement=0.5, statusFlags=[0, 0, 0, 0], eventState="normal", outOfService=False)
        self.is_silenced = False
        self.is_acked = True

    def objects(self) -> list:
        return [d.obj for d in self.dets.values()] + [self.zone, self.sounder, self.sounder_fault, self.status, self.fire, self.common_fault, self.silenced, self.acked, self.buzzer, self.disablements, self.in_alarm]

    @staticmethod
    def put(obj, prop: str, value) -> None:
        """set a property only when it changes (a change is what COV reports)"""
        if str(getattr(obj, prop)) != str(value):
            setattr(obj, prop, value)

    def step(self, dt: float, t: float) -> None:
        alarms = faults = disabled = 0
        for n, d in self.dets.items():
            disabled_now = str(d.obj.mode) == "disabled"
            if d.kind == "smoke":
                if d.inject and not d.decay:
                    d.value = min(d.inject[1], d.value + dt * d.inject[0])
                elif d.decay:
                    d.value = max(d.base, d.value - dt * 0.4)
                    if d.value <= d.base:
                        d.inject, d.decay = None, False
                else:
                    d.value += (d.base + 0.03 * math.sin(t / 7 + n) - d.value) * min(1.0, dt / 5)
                reading = round(d.value, 2)
                if abs(float(d.obj.directReading) - reading) >= 0.01:
                    d.obj.directReading = reading
            if disabled_now:
                state = "quiet"
                d.latched = False
                disabled += 1
            elif d.fault:
                state = "fault"
                faults += 1
            else:
                if d.kind == "smoke" and d.value >= SMOKE_ALARM:
                    d.latched = True
                state = "alarm" if d.latched else "pre-alarm" if d.kind == "smoke" and d.value >= SMOKE_PRE else "quiet"
            if state == "alarm":
                alarms += 1
            self.put(d.obj, "presentValue", state)
            self.put(d.obj, "trackingValue", state)
            self.put(d.obj, "reliability", "unreliableOther" if d.fault and not disabled_now else "noFaultDetected")
            self.put(d.obj, "statusFlags", [1 if state in ("alarm", "pre-alarm") else 0, 1 if d.fault and not disabled_now else 0, 0, 0])
            self.put(d.obj, "silenced", "audibleSilenced" if self.is_silenced else "unsilenced")
        states = [str(d.obj.presentValue) for d in self.dets.values()]
        zone = "alarm" if "alarm" in states else "pre-alarm" if "pre-alarm" in states else "fault" if "fault" in states else "quiet"
        self.put(self.zone, "presentValue", zone)
        self.put(self.zone, "trackingValue", zone)
        fire = alarms > 0
        if fire and str(self.fire.presentValue) == "inactive":  # a new fire: annunciate again
            self.is_silenced = False
            self.is_acked = False
            log.info("FIRE: %s", ", ".join(str(d.obj.objectName) for d in self.dets.values() if str(d.obj.presentValue) == "alarm"))
        if faults and str(self.common_fault.presentValue) == "inactive":
            self.is_acked = False
        if str(self.acked.presentValue) == "active" and not self.is_acked:  # written by the BMS (or a keypad)
            self.is_acked = True
            log.info("alarms acknowledged")
        self.put(self.fire, "presentValue", "active" if fire else "inactive")
        self.put(self.common_fault, "presentValue", "active" if faults else "inactive")
        self.put(self.disablements, "presentValue", "active" if disabled else "inactive")
        self.put(self.silenced, "presentValue", "active" if self.is_silenced and fire else "inactive")
        self.put(self.acked, "presentValue", "active" if self.is_acked else "inactive")
        self.put(self.buzzer, "presentValue", "active" if (fire or faults) and not self.is_acked else "inactive")
        self.put(self.sounder, "presentValue", "active" if fire and not self.is_silenced else "inactive")
        self.put(self.status, "presentValue", STATUS["fire" if fire else "fault" if faults else "disabled" if disabled else "normal"])
        if float(self.in_alarm.presentValue) != float(alarms):
            self.in_alarm.presentValue = float(alarms)

    def operate(self, op: str, source: str) -> str:
        """a LifeSafetyOperation: '' when done, else why not"""
        if op in ("silence", "silence-audible", "silence-visual"):
            self.is_silenced = True
        elif op in ("unsilence", "unsilence-audible", "unsilence-visual"):
            self.is_silenced = False
        elif op in ("reset", "reset-alarm", "reset-fault"):
            sensing = [str(d.obj.objectName) for d in self.dets.values() if d.kind == "smoke" and d.value >= SMOKE_ALARM and str(d.obj.mode) != "disabled"]
            if sensing and op != "reset-fault":
                return f"still sensing: {', '.join(sensing)}"
            for d in self.dets.values():
                if op != "reset-fault":
                    d.latched = False
            self.is_silenced = False
            self.is_acked = True
        else:
            return "not supported"
        log.info("%s by %s", op, source)
        return ""


class PanelApp(NormalApplication):
    panel: Panel

    async def do_LifeSafetyOperationRequest(self, apdu) -> None:  # noqa: N802 (bacpypes3's naming)
        why = self.panel.operate(str(apdu.request), str(apdu.requestingSource))
        if why:
            log.info("%s refused: %s", apdu.request, why)
            raise ExecutionError(errorClass="device", errorCode="operationalProblem")
        self.panel.step(0.0, asyncio.get_running_loop().time())
        await self.response(SimpleAckPDU(context=apdu))


async def control(panel: Panel, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """the test bench: smoke <n> [peak], clear [n], callpoint <n>, fault <n>, restore <n>, status"""
    while line := await reader.readline():
        parts = line.decode().split()
        if not parts:
            continue
        cmd, args = parts[0].lower(), parts[1:]
        d = panel.dets.get(int(args[0])) if args and args[0].isdigit() else None
        reply = "ok"
        if cmd == "smoke" and d and d.kind == "smoke":
            d.inject, d.decay = (0.6, float(args[1]) if len(args) > 1 else 6.0), False
        elif cmd == "clear":
            for x in [d] if d else panel.dets.values():
                if x.inject:
                    x.decay = True
        elif cmd == "callpoint" and d and d.kind == "mcp":
            d.latched = True
        elif cmd == "fault" and d:
            d.fault = True
        elif cmd == "restore" and d:
            d.fault = False
        elif cmd == "status":
            reply = json.dumps({str(n): {"name": str(x.obj.objectName), "state": str(x.obj.presentValue), "mode": str(x.obj.mode), "reading": round(x.value, 2)} for n, x in panel.dets.items()} | {"fire": str(panel.fire.presentValue), "silenced": str(panel.silenced.presentValue), "acked": str(panel.acked.presentValue), "sounder": str(panel.sounder.presentValue)})
        else:
            reply = "error: smoke <n> [peak] | clear [n] | callpoint <n> | fault <n> | restore <n> | status"
        if cmd != "status" and reply == "ok":
            log.info("bench: %s", " ".join(parts))
        writer.write((reply + "\n").encode())
        await writer.drain()
    writer.close()


async def main() -> None:
    ap = argparse.ArgumentParser(description="Simulated BACnet fire alarm panel")
    ap.add_argument("--address", default="127.0.0.1:47809", help="BACnet/IP address of the panel")
    ap.add_argument("--instance", type=int, default=1001)
    ap.add_argument("--control", default="127.0.0.1:47910", help="test bench control port (host:port)")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="[sim-panel] %(message)s")
    random.seed(1)
    panel = Panel(args.instance)
    app = PanelApp(panel.device, IPv4Address(args.address))
    app.panel = panel
    for obj in panel.objects():
        app.add_object(obj)
    host, _, port = args.control.rpartition(":")
    server = await asyncio.start_server(lambda r, w: control(panel, r, w), host, int(port))
    log.info("listening: BACnet/IP %s device %d, control %s", args.address, args.instance, args.control)
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    loop = asyncio.get_running_loop()
    last = loop.time()
    while not stop.is_set():
        await asyncio.sleep(0.25)
        t = loop.time()
        panel.step(t - last, t)
        last = t
    server.close()
    app.close()


if __name__ == "__main__":
    asyncio.run(main())

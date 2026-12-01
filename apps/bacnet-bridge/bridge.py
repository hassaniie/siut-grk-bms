#!/usr/bin/env python3
"""
BMS BACnet bridge: the gateway's way to BACnet/IP devices (the fire alarm panel, BACnet controllers).

The gateway's field-driver process connects over TCP (JSON, one message per line) and says which objects to watch on
which device. The bridge subscribes to changes of value (COV) where the device allows it, reads everything again on a
slower integrity cycle (and polls what cannot be subscribed), and sends the values back with a quality taken from the
object's status flags. Commands come the same way: WriteProperty with a priority, and LifeSafetyOperation (silence,
unsilence, reset), each answered with the device's own reply.

    .venv/bin/python bridge.py --listen 127.0.0.1:47900 --bacnet 10.20.4.5/24 --instance 47900

Set BMS_BRIDGE_KEY (the same value for the gateway) so that only the gateway can use the bridge: it can operate the
fire panel. See docs/INTEGRATION.md, section 4b.
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import json
import logging
import math
import os
import signal
import time
from typing import Any, Callable

from bacpypes3.apdu import (
    AbortPDU,
    ConfirmedServiceChoice,
    Error,
    ErrorRejectAbortNack,
    LifeSafetyOperationRequest,
    RejectPDU,
    SimpleAckPDU,
    SubscribeCOVRequest,
    error_types,
)
from bacpypes3.basetypes import ErrorType, PropertyIdentifier
from bacpypes3.constructeddata import Array
from bacpypes3.errors import ServicesError
from bacpypes3.ipv4.app import NormalApplication
from bacpypes3.local.device import DeviceObject
from bacpypes3.pdu import Address, IPv4Address
from bacpypes3.primitivedata import BitString, Boolean, Enumerated, Null, ObjectIdentifier, Real, Unsigned
from bacpypes3.vendor import get_vendor_info

VERSION = "1.0"
LIFE_SAFETY = {"life-safety-point", "life-safety-zone"}
COV_PROPS = {"present-value", "status-flags"}  # what a COV notification carries; anything else is polled
VENDOR = get_vendor_info(0)  # the standard (ASHRAE) object and property types
MISSING = object()
ERROR = object()
NO_ANSWER = object()
# LifeSafetyOperation and SubscribeCOVProperty answer errors with the plain BACnet-Error, which bacpypes3 0.0.110 does not
# register for them: without this a refused reset would be dropped and look like no answer at all
for _sc in (27, 28):
    error_types.setdefault(_sc, type(f"Error({ConfirmedServiceChoice(_sc)})", (Error,), {"service_choice": _sc}))
log = logging.getLogger("bacnet-bridge")


def now_ms() -> int:
    return int(time.time() * 1000)


def to_json(v: Any) -> Any:
    """a BACnet value as JSON: enumerations by their standard names ("pre-alarm", "active"), numbers, text"""
    if v is None or isinstance(v, Null):
        return None
    if isinstance(v, Boolean):
        return bool(v)
    if isinstance(v, Enumerated):
        return str(v)
    if isinstance(v, Real):  # single precision: 7 significant digits (0.18, not 0.18000000715255737)
        return float(f"{float(v):.7g}") if math.isfinite(v) else None
    if isinstance(v, float):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, int):
        return int(v)
    if isinstance(v, str):
        return str(v)
    if isinstance(v, BitString):
        return [int(b) for b in v]
    if isinstance(v, (list, tuple)):
        return [to_json(x) for x in v]
    return str(v)


def quality(obj_type: str, prop: str, flags: Any) -> str:
    """the value's quality from the object's status flags (in-alarm, fault, overridden, out-of-service)"""
    if not isinstance(flags, BitString):
        return "good"
    bits = list(flags) + [0, 0, 0, 0]
    fault, overridden, out_of_service = bits[1], bits[2], bits[3]
    if out_of_service or overridden:
        return "manual"
    # a fire detector's fault is its state (present-value "fault"), not a bad reading; its other properties are
    if fault and not (obj_type in LIFE_SAFETY and prop == "present-value"):
        return "bad"
    return "good"


def no_answer(r: Any) -> bool:
    return isinstance(r, AbortPDU) and str(r.apduAbortRejectReason) == "no-response"


def describe(r: Any) -> str:
    """a device's error reply in words"""
    if isinstance(r, AbortPDU):
        return f"aborted ({r.apduAbortRejectReason})"
    if isinstance(r, RejectPDU):
        return f"rejected ({r.apduAbortRejectReason})"
    cls, code = getattr(r, "errorClass", None), getattr(r, "errorCode", None)
    if cls is not None or code is not None:
        return f"{cls}: {code}"
    return str(r) or type(r).__name__


def not_offered(r: Any) -> bool:
    """the device does not offer the service at all"""
    if isinstance(r, RejectPDU):
        return str(r.apduAbortRejectReason) == "unrecognized-service"
    return str(getattr(r, "errorCode", "")) in ("service-request-denied", "optional-functionality-not-supported")


def unsupported(r: Any) -> bool:
    """the device will not subscribe this object (so it is polled)"""
    if isinstance(r, RejectPDU):
        return str(r.apduAbortRejectReason) in ("unrecognized-service", "other")
    return str(getattr(r, "errorCode", "")) in (
        "service-request-denied", "optional-functionality-not-supported", "cov-subscription-failed",
        "unknown-object", "not-cov-property", "reject-unrecognized-service",
    )


def prop_key(pid: Any, index: Any) -> str:
    return f"{pid}[{index}]" if index is not None else str(pid)


class BridgeApp(NormalApplication):
    """The bridge's own BACnet device. COV notifications go to the watch that subscribed."""

    def __init__(self, device: DeviceObject, local: IPv4Address) -> None:
        super().__init__(device, local)
        self.routes: dict[tuple[Any, int], Callable[[ObjectIdentifier, list], None]] = {}
        self._pid = 0

    def new_pid(self) -> int:
        self._pid = self._pid % 4_000_000 + 1
        return self._pid

    async def do_ConfirmedCOVNotificationRequest(self, apdu) -> None:  # noqa: N802 (bacpypes3's naming)
        cb = self.routes.get((apdu.pduSource, apdu.subscriberProcessIdentifier))
        if cb is None:
            raise ServicesError(errorCode="unknownSubscription")  # the device may drop an old subscription
        cb(apdu.monitoredObjectIdentifier, apdu.listOfValues)
        await self.response(SimpleAckPDU(context=apdu))

    async def do_UnconfirmedCOVNotificationRequest(self, apdu) -> None:  # noqa: N802
        cb = self.routes.get((apdu.pduSource, apdu.subscriberProcessIdentifier))
        if cb is not None:
            cb(apdu.monitoredObjectIdentifier, apdu.listOfValues)


async def ask(coro: Any, timeout: float) -> Any:
    """a request to a device: its reply (None is a write's simple acknowledgement), an error reply, or NO_ANSWER"""
    try:
        r = await asyncio.wait_for(coro, timeout)
    except asyncio.TimeoutError:
        return NO_ANSWER
    except ErrorRejectAbortNack as e:
        r = e
    return NO_ANSWER if no_answer(r) else r


class Point:
    __slots__ = ("id", "oid", "otype", "prop", "ref")

    def __init__(self, pid: str, oid: ObjectIdentifier, prop: str, index: Any) -> None:
        self.id = pid
        self.oid = oid
        self.otype = str(oid[0])
        self.prop = prop_key(prop, index)
        self.ref = f"{prop}[{index}]" if index is not None else prop


class DeviceWatch:
    """One BACnet device for one gateway session: subscriptions, integrity reads, values out, commands in."""

    def __init__(self, app: BridgeApp, send: Callable[[dict], None], spec: dict) -> None:
        self.app = app
        self.send = send
        self.addr = Address(str(spec["address"]))
        self.name = str(spec.get("name") or spec["address"])
        self.instance = spec.get("instance")
        self.cov = bool(spec.get("cov", True))
        self.confirmed = bool(spec.get("confirmed", True))
        self.lifetime = int(spec.get("covLifetime", 300))
        self.poll_s = max(0.2, float(spec.get("pollMs", 1000)) / 1000)
        self.integrity_s = max(self.poll_s, float(spec.get("integrityMs", 30000)) / 1000)
        self.timeout_s = max(0.5, float(spec.get("timeoutMs", 4000)) / 1000)
        self.by_obj: dict[ObjectIdentifier, list[Point]] = {}
        for p in spec.get("points", []):
            oid = ObjectIdentifier(str(p["object"]))
            prop = str(PropertyIdentifier(str(p.get("property") or "present-value")))
            self.by_obj.setdefault(oid, []).append(Point(str(p["id"]), oid, prop, p.get("index")))
        # objects with watched properties that COV does not report (a detector's direct-reading): polled even when subscribed
        self.extra = {oid for oid, ps in self.by_obj.items() if any(p.prop not in COV_PROPS for p in ps)}
        self.vals: dict[ObjectIdentifier, dict[str, Any]] = {}
        self.sent: dict[str, tuple] = {}
        self.subs: dict[ObjectIdentifier, int] = {}
        self.renew_at: dict[ObjectIdentifier, float] = {}
        self.no_cov: set[ObjectIdentifier] = set()
        self.rpm = True
        self.up: bool | None = None
        self.stopped = False
        self.task: asyncio.Task | None = None

    # ------------------------------------------------------------------ reading
    def props_for(self, oid: ObjectIdentifier) -> list[str]:
        """what to read of an object: its points' properties, its status flags, and a life-safety object's mode"""
        props = [p.ref for p in self.by_obj.get(oid, [])]
        cls = VENDOR.get_object_class(oid[0])
        if cls is not None and cls.get_property_type("statusFlags") is not None and "status-flags" not in props:
            props.append("status-flags")
        if str(oid[0]) in LIFE_SAFETY and "mode" not in props:
            props.append("mode")
        return list(dict.fromkeys(props))

    def store(self, oid: ObjectIdentifier, key: str, value: Any) -> None:
        self.vals.setdefault(oid, {})[key] = value

    async def read_objects(self, oids: list[ObjectIdentifier]) -> bool:
        """read the watched properties of these objects; False when the device does not answer"""
        specs = [(oid, self.props_for(oid)) for oid in oids]
        for i in range(0, len(specs), 8):
            chunk = specs[i : i + 8]
            if self.rpm:
                params: list[Any] = []
                for oid, props in chunk:
                    params += [oid, props]
                r = await ask(self.app.read_property_multiple(self.addr, params), self.timeout_s)
                if r is NO_ANSWER:
                    return False
                if isinstance(r, list):
                    for oid, pid, idx, val in r:
                        self.store(oid, prop_key(pid, idx), ERROR if isinstance(val, ErrorType) else val)
                    continue
                if not_offered(r):
                    log.info("%s: ReadPropertyMultiple not offered (%s); reading property by property", self.name, describe(r))
                    self.rpm = False
                # otherwise the request failed as a whole (an object the device does not have, say): this chunk one by one
            for oid, props in chunk:
                for prop in props:
                    r = await ask(self.app.read_property(self.addr, oid, prop), self.timeout_s)
                    if r is NO_ANSWER:
                        return False
                    self.store(oid, prop, ERROR if r is None or isinstance(r, ErrorRejectAbortNack) else r)
        return True

    def emit(self, oids: Any) -> None:
        """send what changed (value or quality) for the points of these objects"""
        rows, t = [], now_ms()
        for oid in oids:
            d = self.vals.get(oid, {})
            flags, mode = d.get("status-flags"), d.get("mode")
            for p in self.by_obj.get(oid, []):
                raw = d.get(p.prop, MISSING)
                if raw is MISSING or raw is ERROR:
                    v, q = None, "bad"
                else:
                    v, q = to_json(raw), quality(p.otype, p.prop, flags)
                    # a disabled (isolated) fire device reports "disabled", whatever its last state
                    if p.otype in LIFE_SAFETY and p.prop == "present-value" and mode is not None and mode is not ERROR and str(mode) == "disabled":
                        v = "disabled"
                if self.sent.get(p.id) != (v, q):
                    self.sent[p.id] = (v, q)
                    rows.append([p.id, v, q, t])
        if rows:
            self.send({"t": "values", "rows": rows})

    # ------------------------------------------------------------------ change of value
    def on_cov(self, oid: ObjectIdentifier, values: list) -> None:
        cls = VENDOR.get_object_class(oid[0])
        if cls is None or oid not in self.by_obj:
            return
        for el in values:
            ptype = cls.get_property_type(el.propertyIdentifier)
            if ptype is None:
                continue
            idx = el.propertyArrayIndex
            if issubclass(ptype, Array) and idx is not None:
                ptype = Unsigned if idx == 0 else ptype._subtype
            try:
                self.store(oid, prop_key(el.propertyIdentifier, idx), el.value.cast_out(ptype))
            except Exception as e:  # a value the standard types cannot decode: keep the last one
                log.warning("%s: cannot decode %s %s: %s", self.name, oid, el.propertyIdentifier, e)
        self.emit([oid])

    async def subscribe_due(self) -> None:
        """subscribe objects not yet subscribed, and renew subscriptions before they lapse"""
        t = asyncio.get_running_loop().time()
        for oid in list(self.by_obj):
            if self.stopped or oid in self.no_cov or (oid in self.subs and t < self.renew_at.get(oid, 0)):
                continue
            pid = self.subs.get(oid) or self.app.new_pid()
            self.app.routes[(self.addr, pid)] = self.on_cov  # before asking: the first notification comes at once
            req = SubscribeCOVRequest(
                subscriberProcessIdentifier=pid, monitoredObjectIdentifier=oid,
                issueConfirmedNotifications=self.confirmed, lifetime=self.lifetime, destination=self.addr,
            )
            r = await ask(self.app.request(req), self.timeout_s)
            if r is NO_ANSWER:
                return  # not answering: the read cycle decides whether the device is down
            if isinstance(r, SimpleAckPDU):
                self.subs[oid] = pid
                self.renew_at[oid] = t + max(5.0, self.lifetime * 0.6)
            else:
                self.app.routes.pop((self.addr, pid), None)
                self.subs.pop(oid, None)
                self.no_cov.add(oid)
                log.info("%s: no COV for %s (%s): polled every %g s", self.name, oid, describe(r), self.poll_s)

    def drop_subscriptions(self, cancel: bool) -> None:
        for oid, pid in list(self.subs.items()):
            self.app.routes.pop((self.addr, pid), None)
            if cancel:  # a subscription request without lifetime or confirmation cancels it
                req = SubscribeCOVRequest(subscriberProcessIdentifier=pid, monitoredObjectIdentifier=oid, destination=self.addr)
                fut = self.app.request(req)
                fut.add_done_callback(lambda f: f.cancelled() or f.exception())
        self.subs.clear()
        self.renew_at.clear()

    # ------------------------------------------------------------------ the cycle
    def set_up(self, up: bool, detail: str = "") -> None:
        if up == self.up:
            return
        self.up = up
        self.send({"t": "device", "name": self.name, "state": "up" if up else "down", "detail": detail})
        log.info("%s (%s): %s%s", self.name, self.addr, "online" if up else "offline", f" - {detail}" if detail else "")
        if not up:
            self.drop_subscriptions(cancel=False)
            self.vals.clear()
            self.emit(list(self.by_obj))

    async def contact(self) -> str:
        """'' when the address answers as the configured device instance, else why not"""
        if self.instance is None:
            return ""
        r = await ask(self.app.read_property(self.addr, f"device,{int(self.instance)}", "object-name"), self.timeout_s)
        if r is NO_ANSWER:
            return f"no answer from {self.addr} within {self.timeout_s:g} s"
        if r is None or isinstance(r, ErrorRejectAbortNack):
            return f"{self.addr} answered but is not device {self.instance} ({describe(r)})"
        return ""

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        next_full, wait = 0.0, 1.0
        while not self.stopped:
            try:
                if not self.up:
                    why = await self.contact()
                    if why:
                        self.set_up(False, why)
                        await asyncio.sleep(wait)
                        wait = min(wait * 2, 10.0)
                        continue
                    wait, next_full = 1.0, 0.0
                t = loop.time()
                full = t >= next_full
                oids = list(self.by_obj) if full else [o for o in self.by_obj if o not in self.subs or o in self.extra]
                if oids:
                    if not await self.read_objects(oids):
                        self.set_up(False, f"no answer from {self.addr} within {self.timeout_s:g} s")
                        continue
                    self.set_up(True)
                    self.emit(oids)
                if full:
                    next_full = t + self.integrity_s
                if self.cov:
                    await self.subscribe_due()
            except asyncio.CancelledError:
                raise
            except Exception as e:  # keep watching whatever happened
                log.exception("%s: %s", self.name, e)
            await asyncio.sleep(self.poll_s)

    def start(self) -> None:
        self.task = asyncio.create_task(self.run())

    def stop(self) -> None:
        self.stopped = True
        if self.task:
            self.task.cancel()
        self.drop_subscriptions(cancel=True)

    # ------------------------------------------------------------------ commands
    async def read(self, obj: str, prop: str, index: Any) -> dict:
        r = await ask(self.app.read_property(self.addr, obj, prop, index), self.timeout_s)
        if r is NO_ANSWER:
            return {"ok": False, "reason": f"no answer from {self.name}"}
        if r is None or isinstance(r, ErrorRejectAbortNack):
            return {"ok": False, "reason": describe(r)}
        return {"ok": True, "value": to_json(r)}

    async def write(self, obj: str, prop: str, value: Any, priority: Any, index: Any) -> dict:
        v = Null(()) if value is None else value  # null relinquishes a commanded value at that priority
        r = await ask(self.app.write_property(self.addr, obj, prop, v, index, priority), self.timeout_s)
        if r is NO_ANSWER:
            return {"ok": False, "reason": f"no answer from {self.name}"}
        if isinstance(r, ErrorRejectAbortNack):
            return {"ok": False, "reason": f"{self.name} refused: {describe(r)}"}
        await self.refresh(obj)
        return {"ok": True}

    async def operate(self, op: str, obj: Any, source: str) -> dict:
        req = LifeSafetyOperationRequest(
            requestingProcessIdentifier=1, requestingSource=source[:60], request=op, destination=self.addr,
        )
        if obj:
            req.objectIdentifier = ObjectIdentifier(str(obj))
        r = await ask(self.app.request(req), self.timeout_s)
        if r is NO_ANSWER:
            return {"ok": False, "reason": f"no answer from {self.name}"}
        if not isinstance(r, SimpleAckPDU):
            return {"ok": False, "reason": f"{self.name} refused {op}: {describe(r)}"}
        await self.refresh(obj)
        return {"ok": True}

    async def refresh(self, obj: Any) -> None:
        """after a command, read the object (or everything) again so its new state shows at once"""
        oids = [ObjectIdentifier(str(obj))] if obj else list(self.by_obj)
        oids = [o for o in oids if o in self.by_obj]
        if oids and await self.read_objects(oids):
            self.emit(oids)


class Session:
    """One connection from the gateway."""

    def __init__(self, app: BridgeApp, key: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.app, self.key, self.reader, self.writer = app, key, reader, writer
        self.watches: dict[str, DeviceWatch] = {}
        self.authed = not key
        self.peer = writer.get_extra_info("peername")

    def send(self, msg: dict) -> None:
        if self.writer.is_closing():
            return
        self.writer.write((json.dumps(msg, separators=(",", ":"), allow_nan=False) + "\n").encode())

    def device(self, spec: Any) -> DeviceWatch | None:
        if not isinstance(spec, dict):
            return None
        name = str(spec.get("name") or spec.get("address") or "")
        return self.watches.get(name)

    async def command(self, m: dict) -> None:
        rid = m.get("rid")
        try:
            w = self.device(m.get("device"))
            if w is None:
                res = {"ok": False, "reason": "unknown device: send a watch for it first"}
            elif m["t"] == "read":
                res = await w.read(str(m["object"]), str(m.get("property") or "present-value"), m.get("index"))
            elif m["t"] == "write":
                pr = m.get("priority")
                res = await w.write(str(m["object"]), str(m.get("property") or "present-value"), m.get("value"), int(pr) if pr else None, m.get("index"))
            else:
                res = await w.operate(str(m["op"]), m.get("object"), str(m.get("source") or "BMS"))
        except Exception as e:
            res = {"ok": False, "reason": f"{type(e).__name__}: {e}"}
        self.send({"t": "result", "rid": rid, **res})

    async def run(self) -> None:
        log.info("gateway connected from %s", self.peer)
        tasks: set[asyncio.Task] = set()
        try:
            while True:
                try:
                    line = await asyncio.wait_for(self.reader.readline(), 30)
                except asyncio.TimeoutError:
                    log.warning("gateway %s silent for 30 s: closing", self.peer)
                    break
                if not line:
                    break
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                t = m.get("t")
                if t == "hello":
                    self.authed = not self.key or hmac.compare_digest(str(m.get("key") or ""), self.key)
                    self.send({"t": "hello", "ok": self.authed, "bridge": "bms-bacnet-bridge", "version": VERSION, **({} if self.authed else {"reason": "wrong bridge key"})})
                    if not self.authed:
                        log.warning("gateway %s: wrong key", self.peer)
                        break
                elif not self.authed:
                    self.send({"t": "error", "reason": "hello with the bridge key first"})
                    break
                elif t == "ping":
                    self.send({"t": "pong", "at": m.get("at")})
                elif t == "watch":
                    spec = m.get("device") or {}
                    spec = {**spec, "points": m.get("points", []), **{k: m[k] for k in ("cov", "confirmed", "covLifetime", "pollMs", "integrityMs", "timeoutMs") if k in m}}
                    old = self.watches.pop(str(spec.get("name") or spec.get("address")), None)
                    if old:
                        old.stop()
                    w = DeviceWatch(self.app, self.send, spec)
                    self.watches[w.name] = w
                    w.start()
                    log.info("watching %s (%s, device %s): %d points on %d objects", w.name, w.addr, w.instance, sum(len(v) for v in w.by_obj.values()), len(w.by_obj))
                elif t in ("read", "write", "operate"):
                    task = asyncio.create_task(self.command(m))
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
                await self.writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            for w in self.watches.values():
                w.stop()
            for task in tasks:
                task.cancel()
            self.writer.close()
            log.info("gateway %s disconnected", self.peer)


def host_port(s: str, default_port: int) -> tuple[str, int]:
    host, _, port = s.rpartition(":")
    return (host, int(port)) if host else (s, default_port)


async def main() -> None:
    ap = argparse.ArgumentParser(description="BMS BACnet bridge (bacpypes3)")
    ap.add_argument("--listen", default=os.environ.get("BMS_BRIDGE_LISTEN", "127.0.0.1:47900"), help="where the gateway connects (host:port)")
    ap.add_argument("--bacnet", default=os.environ.get("BMS_BRIDGE_BACNET", "127.0.0.1:47808"), help="the bridge's BACnet/IP address, e.g. 10.20.4.5/24 or 10.20.4.5/24:47808")
    ap.add_argument("--instance", type=int, default=int(os.environ.get("BMS_BRIDGE_INSTANCE", "47900")), help="the bridge's BACnet device instance (unique on the site)")
    ap.add_argument("--apdu-timeout", type=int, default=2000, help="ms to wait for a device's reply")
    ap.add_argument("--apdu-retries", type=int, default=1)
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.debug else logging.INFO, format="[bacnet-bridge] %(message)s")
    key = os.environ.get("BMS_BRIDGE_KEY", "")

    device = DeviceObject(
        objectIdentifier=("device", args.instance), objectName=f"BMS-BACNET-BRIDGE-{args.instance}",
        vendorIdentifier=999, apduTimeout=args.apdu_timeout, numberOfApduRetries=args.apdu_retries,
    )
    app = BridgeApp(device, IPv4Address(args.bacnet))
    host, port = host_port(args.listen, 47900)

    async def on_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await Session(app, key, reader, writer).run()

    server = await asyncio.start_server(on_client, host, port, limit=1 << 20)
    log.info("listening on %s:%d for the gateway%s; BACnet/IP on %s as device %d", host, port, "" if key else " (no BMS_BRIDGE_KEY set)", args.bacnet, args.instance)
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    await stop.wait()
    server.close()
    app.close()
    log.info("stopped")


if __name__ == "__main__":
    asyncio.run(main())

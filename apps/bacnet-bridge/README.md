# BACnet bridge

The BMS gateway's way to BACnet/IP devices: the fire alarm panel first. A small Python service (bacpypes3 0.0.110, no
other packages) that is itself a BACnet device on the site network. The gateway connects to it on this host and tells
it what to watch; it subscribes to the devices' changes of value, reads everything again on an integrity cycle, and
carries out commands (WriteProperty, LifeSafetyOperation: silence, unsilence, reset).

```bash
npm run bridge:setup     # once: Python environment in .venv (from the repository root)
npm start                # runs the bridge with the gateway and HMI when data/field.json names a BACnet device
npm run bridge           # or the bridge alone
```

Settings (environment): `BMS_BRIDGE_BACNET` (its BACnet/IP address with the mask, e.g. `10.20.1.5/24`),
`BMS_BRIDGE_INSTANCE` (a device instance unique on the site), `BMS_BRIDGE_LISTEN` (default `127.0.0.1:47900`) and
`BMS_BRIDGE_KEY` (the same secret for the gateway: the bridge can silence and reset the fire panel).

`sim_panel.py` (`npm run bridge:panel`) is a simulated BACnet fire panel to test against, with a text control port:
`printf 'smoke 1\n' | nc 127.0.0.1 47910`.

Mapping, behaviour and what remains for the site: [docs/INTEGRATION.md, section 4b](../../docs/INTEGRATION.md#4b-bacnet-bridge-appsbacnet-bridge).

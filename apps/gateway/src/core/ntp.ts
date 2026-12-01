import dgram from "node:dgram";

/**
 * A minimal SNTP client (RFC 4330) to check the gateway's clock against the site time server (S11). It does not set
 * the clock — the operating system's time service does that; it reports how far off the clock is, so a drifting
 * server shows up as an alarm before sequence-of-events times go wrong.
 */
const NTP_EPOCH_S = 2208988800; // seconds from 1900 to 1970

function writeNtp(buf: Buffer, off: number, ms: number) {
  const s = Math.floor(ms / 1000) + NTP_EPOCH_S;
  const frac = Math.floor(((ms % 1000) / 1000) * 2 ** 32);
  buf.writeUInt32BE(s >>> 0, off);
  buf.writeUInt32BE(frac >>> 0, off + 4);
}
function readNtp(buf: Buffer, off: number) {
  return (buf.readUInt32BE(off) - NTP_EPOCH_S) * 1000 + (buf.readUInt32BE(off + 4) / 2 ** 32) * 1000;
}

export interface NtpReading {
  /** how far the server's time is ahead of ours, ms (positive: our clock is behind) */
  offsetMs: number;
  /** round trip, ms */
  delayMs: number;
  stratum: number;
}

/** one SNTP query; rejects on timeout, a malformed reply or a "kiss of death" (stratum 0) */
export function sntp(host: string, port = 123, timeoutMs = 3000, now: () => number = Date.now): Promise<NtpReading> {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket(host.includes(":") ? "udp6" : "udp4");
    const req = Buffer.alloc(48);
    req[0] = 0x23; // leap 0, version 4, mode 3 (client)
    const t1 = now();
    writeNtp(req, 40, t1); // transmit time: the server copies it into "originate"
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.close();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`no answer from ${host} within ${timeoutMs} ms`))), timeoutMs);
    sock.on("message", (res) => {
      const t4 = now();
      finish(() => {
        if (res.length < 48) return reject(new Error("short reply"));
        const mode = res[0] & 7, stratum = res[1];
        if (mode !== 4 && mode !== 5) return reject(new Error("not a server reply"));
        if (stratum === 0) return reject(new Error("server refused (kiss of death)"));
        if (Math.abs(readNtp(res, 24) - t1) > 1) return reject(new Error("reply does not match the request"));
        const t2 = readNtp(res, 32), t3 = readNtp(res, 40);
        resolve({ offsetMs: (t2 - t1 + (t3 - t4)) / 2, delayMs: t4 - t1 - (t3 - t2), stratum });
      });
    });
    sock.on("error", (e) => finish(() => reject(e)));
    sock.send(req, port, host, (e) => e && finish(() => reject(e)));
  });
}

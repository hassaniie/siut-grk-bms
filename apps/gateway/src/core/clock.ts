/** Simulated clock. Real time by default; can be accelerated or jumped for demos. */
export class SimClock {
  speed: number;
  private realBase = Date.now();
  private simBase = Date.now();
  constructor(speed = 1) {
    this.speed = speed;
  }
  now(): number {
    return this.simBase + (Date.now() - this.realBase) * this.speed;
  }
  setSpeed(speed: number) {
    const t = this.now();
    this.simBase = t;
    this.realBase = Date.now();
    this.speed = Math.max(0.1, Math.min(3600, speed));
  }
  jumpTo(t: number) {
    this.simBase = t;
    this.realBase = Date.now();
  }
  /** local hour (Asia/Karachi, UTC+5) as fractional hour */
  hourOfDay(t = this.now()): number {
    const d = new Date(t + 5 * 3600_000);
    return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  }
  weekday(t = this.now()): number {
    return new Date(t + 5 * 3600_000).getUTCDay();
  }
  dayOfYear(t = this.now()): number {
    const d = new Date(t + 5 * 3600_000);
    const start = Date.UTC(d.getUTCFullYear(), 0, 0);
    return Math.floor((d.getTime() - start) / 86400_000);
  }
  /** epoch ms of local (PKT) time today at hh:mm */
  todayAt(h: number, m = 0, t = this.now()): number {
    const d = new Date(t + 5 * 3600_000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - 5 * 3600_000;
  }
}

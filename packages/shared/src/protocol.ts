// WebSocket wire protocol between gateway and HMI.
import type { Alarm, BmsEvent, CERun, CommandRequest, CommandResult, Incident, Scalar, UserInfo } from "./types";

/** [idx, value, qualityCode, timestamp] */
export type WirePoint = [number, Scalar, number, number];

export interface SimInfo {
  speed: number; // time acceleration factor
  time: number; // simulated epoch ms
  scenario?: string | null;
}

export type ServerMsg =
  | { t: "hello"; v: 1; hash: string; user: UserInfo; serverTime: number; sim: SimInfo; role?: "primary" | "standby" | "active"; peer?: string }
  | { t: "snap"; points: WirePoint[]; alarms: Alarm[]; events: BmsEvent[]; ce: CERun[]; incidents: Incident[]; sim: SimInfo }
  | { t: "d"; p: WirePoint[]; sim?: SimInfo }
  | { t: "alarm"; a: Alarm }
  | { t: "alarmDel"; id: string }
  | { t: "evt"; e: BmsEvent }
  | { t: "cmd"; r: CommandResult }
  | { t: "ce"; run: CERun }
  /** `reauth`: the console was idle too long for control; confirm the user, then repeat the request */
  | { t: "error"; message: string; reauth?: boolean }
  | { t: "inc"; i: Incident }
  | { t: "incDel"; id: string };

export type ClientMsg =
  | { t: "cmd"; c: CommandRequest }
  | { t: "ack"; ids: string[] }
  | { t: "shelve"; id: string; minutes: number }
  | { t: "unshelve"; id: string }
  | { t: "incNote"; id: string; text: string }
  /** the user is at the console (pointer or keyboard), at most once a minute: keeps control without re-authentication */
  | { t: "active" }
  /** first message from a client without the session cookie (integrations, tests): its access token */
  | { t: "auth"; token: string }
  | { t: "ping" };

export const GATEWAY_PORT = 4100;

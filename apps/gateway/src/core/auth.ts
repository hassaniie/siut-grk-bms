import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jwtVerify, SignJWT } from "jose";
import type { Role, UserInfo } from "@bms/shared";
import { CONFIG } from "../config";

interface SeedUser {
  username: string;
  name: string;
  role: Role;
  salt: string;
  hash: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const seedFile = path.resolve(here, "../../seed/users.json");
const key = new TextEncoder().encode(CONFIG.jwtSecret);

let users: SeedUser[] = [];
export function loadUsers() {
  users = JSON.parse(fs.readFileSync(seedFile, "utf8")).users as SeedUser[];
}
export const hashPassword = (password: string, salt: string) => crypto.scryptSync(password, salt, 32).toString("hex");

export function verifyLogin(username: string, password: string): UserInfo | null {
  const u = users.find((x) => x.username.toLowerCase() === username.toLowerCase());
  // an unknown user costs the same scrypt as a known one, so response time does not reveal valid usernames
  const h = hashPassword(password, u?.salt ?? "no-such-user");
  if (!u) return null;
  if (!crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(u.hash, "hex"))) return null;
  return { username: u.username, name: u.name, role: u.role };
}
export function demoUser(role: Role): UserInfo | null {
  if (!CONFIG.demo) return null;
  const u = users.find((x) => x.role === role);
  return u ? { username: u.username, name: u.name, role: u.role } : null;
}
/** an access token bound to a server-side session (`sid`): it stops working when the session ends */
export async function issueToken(u: UserInfo, sid: string, ttl: string = CONFIG.jwtTtl): Promise<string> {
  return new SignJWT({ name: u.name, role: u.role, sid })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(u.username)
    .setIssuedAt()
    .setIssuer("siut-grk-bms")
    .setExpirationTime(ttl)
    .sign(key);
}
/** the token's user and session id when its signature and expiry hold (the caller checks the session still exists) */
export async function verifyToken(token: string | undefined | null): Promise<(UserInfo & { sid: string }) | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key, { issuer: "siut-grk-bms" });
    if (typeof payload.sid !== "string") return null; // tokens from before server-side sessions
    return { username: String(payload.sub), name: String(payload.name), role: payload.role as Role, sid: payload.sid };
  } catch {
    return null;
  }
}

/** the session cookie: HttpOnly (page scripts cannot read it), SameSite=Strict, Secure when the request came over TLS */
export const COOKIE = "bms_session";
export function sessionCookie(token: string, secure: boolean, maxAgeSec: number): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;
}
export function clearCookie(secure: boolean): string {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}
export function cookieToken(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim() || null;
  }
  return null;
}

// Creates seed/users.json (salted scrypt hashes) and seed/DEMO_CREDENTIALS.md with random demo passwords.
// Re-run to rotate: node apps/gateway/seed/make-users.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const people = [
  { username: "admin", name: "System Administrator", role: "admin" },
  { username: "supervisor", name: "Shift Supervisor", role: "supervisor" },
  { username: "operator", name: "Control Room Operator", role: "operator" },
  { username: "management", name: "Hospital Management", role: "management" },
  { username: "viewer", name: "Read-only Viewer", role: "viewer" },
];
const words = ["amber", "cedar", "delta", "ember", "falcon", "harbor", "indigo", "juniper", "kestrel", "lumen", "meadow", "nimbus", "onyx", "pylon", "quartz", "raven"];
const pw = () => `${words[crypto.randomInt(words.length)]}-${words[crypto.randomInt(words.length)]}-${crypto.randomInt(100, 999)}`;
const users = [];
const lines = ["# Demo credentials (local demo only — rotate before any real deployment)", "", "| Username | Role | Password |", "|---|---|---|"];
for (const p of people) {
  const password = pw();
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  users.push({ ...p, salt, hash });
  lines.push(`| ${p.username} | ${p.role} | \`${password}\` |`);
}
lines.push("", "In demo mode (BMS_DEMO=true, the default) the login screen also offers one-click role sign-in.");
fs.writeFileSync(path.join(here, "users.json"), JSON.stringify({ users }, null, 2));
fs.writeFileSync(path.join(here, "DEMO_CREDENTIALS.md"), lines.join("\n") + "\n");
console.log("wrote users.json and DEMO_CREDENTIALS.md");

import fs from "node:fs";
import path from "node:path";

/** Saves one style snapshot (a size and a theme) under tests/style/<label>/. Development builds only. */
export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") return new Response("Not found", { status: 404 });
  const body = (await req.json()) as { label?: string; name?: string; data?: unknown };
  const safe = /^[\w.-]{1,64}$/;
  if (!body.label || !body.name || !safe.test(body.label) || !safe.test(body.name) || !body.data) return new Response("label, name and data required", { status: 400 });
  // the dev server runs in apps/hmi; the snapshots live at the repository root
  const root = path.basename(process.cwd()) === "hmi" ? path.resolve(process.cwd(), "../..") : process.cwd();
  const dir = path.join(root, "tests", "style", body.label);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${body.name}.json`);
  fs.writeFileSync(file, JSON.stringify(body.data));
  return Response.json({ saved: path.relative(root, file), bytes: fs.statSync(file).size });
}

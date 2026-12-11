import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const ConfigSchema = z.object({
  location: z.string().min(1),
  signOff: z.array(z.string()).default([]),
  photosDir: z.string().default("~/iCloudPhotos/Photos"),
  itemsDir: z.string().default("~/SellFromPhotos"),
});
export type Config = z.infer<typeof ConfigSchema>;

const expand = (p: string) => (p === "~" || /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p);

/** True if `child` is strictly inside `parent` (case-insensitive on Windows, via path.relative). */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Repo root: one level up from src/ or dist/. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadConfig(file = process.env.SFP_CONFIG || path.join(ROOT, "config.local.json")): Config {
  if (!fs.existsSync(file)) {
    throw new Error(`No settings file at ${file}. Copy config.example.json to config.local.json and fill it in.`);
  }
  const parsed = ConfigSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".") || "(root)").join(", ");
    throw new Error(`Settings file ${file} is missing or has a bad value for: ${fields}`);
  }
  const c = parsed.data;
  return { ...c, photosDir: expand(c.photosDir), itemsDir: expand(c.itemsDir) };
}

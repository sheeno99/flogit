// Adapted from marketplace-lister-mcp (https://github.com/noobsplzwin/marketplace-lister-mcp),
// Copyright (c) 2026 Leo Zheng, MIT License. See NOTICE.
// Changed: one browser profile per site instead of one for Facebook only.
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { chromium, type BrowserContext, type Page } from "playwright";

export type Site = "facebook" | "adverts" | "vinted";

/**
 * Each site gets its own browser profile, outside the repo, so its login lives there and never in
 * your everyday Chrome or in git. You sign in once per site; the session persists across restarts.
 */
const ROOT = process.env.SFP_PROFILES_DIR || path.join(os.homedir(), ".sell-from-photos", "profiles");
export const profileDir = (site: Site) => path.join(ROOT, site);

// Optional: pin an installed browser ("chrome" | "msedge"); otherwise try Chrome, Edge, then bundled Chromium.
const CHANNEL = process.env.SFP_BROWSER_CHANNEL;

const contexts = new Map<Site, BrowserContext>();

async function isAlive(c: BrowserContext): Promise<boolean> {
  try {
    const p = c.pages()[0] ?? (await c.newPage());
    await p.evaluate(() => 1);
    return true;
  } catch {
    return false;
  }
}

export async function getContext(site: Site): Promise<BrowserContext> {
  const cached = contexts.get(site);
  if (cached) {
    if (await isAlive(cached)) return cached;
    await cached.close().catch(() => {});
    contexts.delete(site);
  }
  fs.mkdirSync(profileDir(site), { recursive: true });
  const order = CHANNEL ? [CHANNEL] : ["chrome", "msedge", undefined];
  let lastErr: unknown;
  for (const channel of order) {
    try {
      const ctx = await chromium.launchPersistentContext(profileDir(site), {
        headless: false,
        channel,
        viewport: null,
        args: ["--disable-blink-features=AutomationControlled"],
      });
      contexts.set(site, ctx);
      return ctx;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(
    `Could not launch a browser (tried: ${order.map((c) => c ?? "bundled Chromium").join(", ")}). ` +
      `Install Google Chrome, or set SFP_BROWSER_CHANNEL=msedge. Last error: ${String(lastErr)}`,
  );
}

export async function getPage(site: Site): Promise<Page> {
  const c = await getContext(site);
  return c.pages()[0] ?? (await c.newPage());
}

export async function closeAll(): Promise<void> {
  for (const c of contexts.values()) await c.close().catch(() => {});
  contexts.clear();
}

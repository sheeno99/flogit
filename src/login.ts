// Adapted from marketplace-lister-mcp (https://github.com/noobsplzwin/marketplace-lister-mcp),
// Copyright (c) 2026 Leo Zheng, MIT License. See NOTICE.
// Changed: works for any site given its login URL and a logged-in check.
import { getContext, getPage, type Site } from "./browser.ts";
import type { BrowserContext } from "playwright";

export interface SiteAuth {
  site: Site;
  loginUrl: string;
  homeUrl: string;
  /** Pages that are part of signing in, so a repeat call doesn't interrupt the seller mid-login. */
  loginPages: RegExp;
  isLoggedIn: (ctx: BrowserContext) => Promise<boolean>;
}

export interface LoginResult {
  status: "already_logged_in" | "logged_in" | "pending";
  message: string;
}

/**
 * Opens the site's own login page in that site's browser window and waits up to waitMs (under the usual
 * 60s tool timeout) for the seller to finish, including any 2FA or captcha. If they haven't finished,
 * returns "pending": call again to keep waiting. The password is only ever typed on the site's page.
 */
export async function smoothLogin(auth: SiteAuth, waitMs = 45_000): Promise<LoginResult> {
  const ctx = await getContext(auth.site);
  const page = await getPage(auth.site);
  if (await auth.isLoggedIn(ctx)) return { status: "already_logged_in", message: "Already logged in." };

  if (!auth.loginPages.test(page.url())) {
    await page.goto(auth.loginUrl, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
  }
  await page.bringToFront().catch(() => {});

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    if (await auth.isLoggedIn(ctx)) {
      await page.goto(auth.homeUrl, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
      return { status: "logged_in", message: "Logged in. The session is saved, so this is a one-off." };
    }
  }
  return {
    status: "pending",
    message: `The ${auth.site} login window is open. Finish signing in there (including any code or captcha), then call this again.`,
  };
}

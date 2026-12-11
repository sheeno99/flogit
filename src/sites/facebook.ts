// Adapted from marketplace-lister-mcp (https://github.com/noobsplzwin/marketplace-lister-mcp),
// Copyright (c) 2026 Leo Zheng, MIT License. See NOTICE.
// Changed: takes our site-neutral listing, adds the sign-off and location, and splits
// preview from publish with the title/price check moved into publish.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";
import { getPage } from "../browser.ts";
import type { SiteAuth } from "../login.ts";
import { type Listing, fullDescription, facebookCondition, pageShowsPrice } from "../listing.ts";

const CREATE_URL = "https://www.facebook.com/marketplace/create/item";
const SELLING_URL = "https://www.facebook.com/marketplace/you/selling";

export const facebookAuth: SiteAuth = {
  site: "facebook",
  loginUrl: "https://www.facebook.com/login",
  homeUrl: "https://www.facebook.com/marketplace/",
  loginPages: /facebook\.com\/(login|checkpoint|two_factor)/,
  isLoggedIn: async (ctx) => (await ctx.cookies("https://www.facebook.com")).some((c) => c.name === "c_user" && !!c.value),
};

/**
 * Open the create form, waiting for the form itself rather than the URL. Facebook bounces this route back
 * to the feed fairly often, and persistently after many attempts in a short window, so back off and say so.
 */
async function gotoCreate(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.goto(CREATE_URL, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(3000 + attempt * 2000);
    if (page.url().includes("/marketplace/create/item") && (await page.locator("label[role=combobox]").count()) > 0) return;
  }
  throw new Error(
    `Facebook kept redirecting away from the create-listing form (now at ${page.url()}). This usually means too many ` +
      "listing attempts in a short window. Wait 20-30 minutes and try again; the login itself is still fine.",
  );
}

/**
 * Choose an option from one of the form's comboboxes. The option list is virtualised (off-screen entries are not
 * in the DOM), so scroll until it appears, match case-insensitively, and if it really isn't there, list what is.
 */
/** Click normally; if an invisible Facebook layer swallows the pointer, send the click event straight to the element. */
async function clickSafely(loc: ReturnType<Page["locator"]>): Promise<void> {
  await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  try {
    await loc.click({ timeout: 5000 });
  } catch {
    await loc.dispatchEvent("click", undefined, { timeout: 5000 });
  }
}

async function pickFromCombobox(page: Page, comboLabel: string, optionText: string): Promise<void> {
  await clickSafely(page.locator(`label[role=combobox]:has-text("${comboLabel}")`).first());
  await page.waitForTimeout(1200);
  const seen = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const options: string[] = await page.evaluate(() =>
      [...document.querySelectorAll("span")]
        .filter((s) => (s as HTMLElement).offsetParent && !s.children.length)
        .map((s) => (s.textContent || "").trim())
        .filter((t) => t.length > 0 && t.length < 40),
    );
    options.forEach((o) => seen.add(o));
    // Facebook's labels vary in case and dash style ("Used – good" vs "Used - Good").
    const norm = (t: string) => t.toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
    const match = options.find((o) => norm(o) === norm(optionText));
    if (match) {
      await clickSafely(page.locator(`span:text-is("${match}")`).first());
      await page.waitForTimeout(800);
      return;
    }
    const moved = await page.evaluate(() => {
      const anchor = [...document.querySelectorAll("span")].find(
        (s) => (s as HTMLElement).offsetParent && !s.children.length && /^(Tools|Furniture|Household|Garden|Appliances)$/.test((s.textContent || "").trim()),
      );
      let el: HTMLElement | null = (anchor?.parentElement as HTMLElement) ?? null;
      while (el && el.scrollHeight <= el.clientHeight + 4) el = el.parentElement;
      if (!el) return false;
      const before = el.scrollTop;
      el.scrollTop += 220;
      return el.scrollTop !== before;
    });
    await page.waitForTimeout(350);
    if (!moved && i > 3) break;
  }
  throw new Error(`"${optionText}" is not an option for ${comboLabel}. Available: ${[...seen].join(", ") || "(none found)"}`);
}

/**
 * Set the location if the form shows a Location field. Facebook often fills it from the profile, and its markup
 * changes, so this never fails the listing: it reports what happened instead.
 */
async function setLocation(page: Page, location: string): Promise<string> {
  const input = page.locator('label:has-text("Location") input').first();
  if ((await input.count()) === 0) return "No Location field on the form; Facebook will use your profile location.";
  const current = await input.inputValue().catch(() => "");
  const town = location.split(",")[0].trim().toLowerCase();
  if (current.toLowerCase().includes(town)) return `Location already set to "${current}".`;
  await input.fill(location);
  await page.waitForTimeout(1500);
  const option = page.locator('[role=listbox] [role=option], ul[role=listbox] li').first();
  if ((await option.count()) === 0) return `Typed "${location}" but Facebook offered no suggestions; check the location on the preview.`;
  await option.click({ timeout: 5000 });
  await page.waitForTimeout(800);
  return `Location set to "${await input.inputValue().catch(() => location)}".`;
}

/** Fill the whole form and stop at the review step. Nothing is published. Returns a screenshot and notes. */
export async function previewFacebook(
  l: Listing,
  photos: string[],
  opts: { signOff: string[]; location: string },
): Promise<{ screenshot: Buffer; notes: string[] }> {
  if (!l.category.facebook) throw new Error('This listing has no Facebook category. Set category.facebook (e.g. "Furniture") and save it again.');
  if (!photos.length) throw new Error("No photos for this item.");
  for (const p of photos) if (!fs.existsSync(p)) throw new Error(`Photo not found: ${p}`);

  const page = await getPage("facebook");
  try {
    return await fillForm(page, l, photos, opts);
  } catch (e) {
    // Facebook changes this form often: say what was on screen so the selectors can be fixed.
    const shot = path.join(os.tmpdir(), `sfp-facebook-error-${Date.now()}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    const fields = await page
      .evaluate(() =>
        [...document.querySelectorAll("input:not([type=hidden]):not([type=file]), textarea, [role=combobox]")]
          .filter((el) => (el as HTMLElement).offsetParent)
          .map((el) => ((el.closest("label") as HTMLElement | null)?.innerText || el.getAttribute("aria-label") || el.tagName).replace(/\s+/g, " ").slice(0, 40)),
      )
      .catch(() => []);
    throw new Error(`${e instanceof Error ? e.message.split("\n")[0] : String(e)}\nVisible fields: ${fields.join(" | ")}\nScreenshot: ${shot}`);
  }
}

async function fillForm(page: Page, l: Listing, photos: string[], opts: { signOff: string[]; location: string }) {
  await gotoCreate(page);
  await page.waitForTimeout(2500);

  await page.setInputFiles('input[type=file][accept*="image"]', photos, { timeout: 20_000 });
  await page.waitForTimeout(3500);
  await page.fill('label:has-text("Title") input', l.title, { timeout: 10_000 });
  await page.fill('label:has-text("Price") input', String(l.price), { timeout: 10_000 });
  await pickFromCombobox(page, "Category", l.category.facebook!);
  await page.waitForTimeout(2000); // choosing a category adds fields, Description among them
  await pickFromCombobox(page, "Condition", facebookCondition(l.condition));
  await page.fill('label:has-text("Description") textarea', fullDescription(l, opts.signOff), { timeout: 10_000 });
  const notes = [await setLocation(page, opts.location)];

  await page.click('div[role=button]:has-text("Next"), span:text-is("Next")', { timeout: 10_000 });
  await page.waitForTimeout(2500);
  return { screenshot: await page.screenshot(), notes };
}

/**
 * Publish the draft that previewFacebook left on screen, after checking the page still shows this listing's
 * title and price. The draft only lives in the open browser, so this must follow a preview in the same run.
 */
export async function publishFacebook(l: Listing): Promise<string> {
  const page = await getPage("facebook");
  const publish = page.locator('div[role=button]:has-text("Publish"), span:text-is("Publish")').first();
  if ((await publish.count()) === 0) {
    throw new Error(`No draft is waiting to be published (browser is at ${page.url()}). Preview the item again first.`);
  }
  const body = await page.innerText("body");
  const missing = [];
  if (!body.includes(l.title.slice(0, 40))) missing.push("title");
  if (!pageShowsPrice(body, l.price)) missing.push("price");
  if (missing.length) {
    throw new Error(`Not publishing: the page on screen doesn't show this item's ${missing.join(" or ")}. Nothing was posted. Preview it again.`);
  }
  await publish.click({ timeout: 10_000 });
  // Only report success once Facebook has left the form; an error dialog or a stuck button means it didn't post.
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(1000);
    if (!page.url().includes("/marketplace/create/")) return page.url();
  }
  throw new Error(
    "Clicked Publish but Facebook stayed on the form, so it may not have posted. Check the browser window " +
      "and the Selling page (facebook_my_listings) before trying again.",
  );
}

/** The seller's current listings on the Selling page, as text plus a screenshot. */
export async function facebookMyListings(): Promise<{ text: string; screenshot: Buffer }> {
  const page = await getPage("facebook");
  await page.goto(SELLING_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(4000);
  return { text: await page.innerText("body"), screenshot: await page.screenshot() };
}

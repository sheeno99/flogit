import fs from "node:fs";
import type { Page } from "playwright";
import { getPage } from "../browser.ts";
import type { SiteAuth } from "../login.ts";
import { clickSafely, withDiagnostics } from "./common.ts";
import {
  type Listing,
  fullDescription,
  pageShowsPrice,
  pageShowsTitle,
  advertsCategoryPath,
  advertsBrandNew,
  advertsPlace,
  sameLabel,
} from "../listing.ts";
import type { Config } from "../config.ts";

const SELL_URL = "https://www.adverts.ie/sell/";
/** Shown on the "Preview your ad" page, which is where adverts_preview stops. */
const NOT_SAVED = "has not been saved yet";

export const advertsAuth: SiteAuth = {
  site: "adverts",
  loginUrl: "https://www.adverts.ie/login",
  homeUrl: "https://www.adverts.ie/dashboard",
  loginPages: /adverts\.ie\/(login|signup|forgotpassword|mfa)/,
  isLoggedIn: async (ctx) => (await ctx.cookies("https://www.adverts.ie")).some((c) => c.name === "adverts_uid" && !!c.value),
};

const SHIPPING_BOX: Record<Config["advertsDelivery"][number], string> = {
  collection: "#so_collection",
  delivery: "#so_delivery",
  post: "#so_post",
  arranged: "#so_TBA",
};

/** Adverts asks for a text-message code before the first ad of a session. Only the seller can do that. */
function checkNotBlocked(page: Page): void {
  const url = page.url();
  if (url.includes("/mfa")) {
    throw new Error(
      "Adverts.ie wants a text-message code before you can place an ad. In the Adverts window, click 'Send code', " +
        "type the code from your phone, then run adverts_preview again.",
    );
  }
  if (/\/login/.test(url)) throw new Error("Adverts.ie signed you out. Call adverts_login first.");
}

/** Walk the category tree by name: each click loads the next level, the last one opens the ad form. */
async function chooseCategory(page: Page, names: string[]): Promise<void> {
  // When Adverts suggests categories for the title, the full list sits behind "None of these seem right".
  const list = page.locator("#category-list-holder a.category").filter({ visible: true });
  const notThese = page.getByText("None of these seem right").filter({ visible: true });
  await list.or(notThese).first().waitFor({ timeout: 15_000 });
  if ((await list.count()) === 0) await clickSafely(notThese.first());
  for (const name of names) {
    const links = page.locator("#category-list-holder a.category");
    await list.first().waitFor({ timeout: 15_000 });
    const options: { name: string; id: string }[] = await links.evaluateAll((as) =>
      as
        .filter((a) => (a as HTMLElement).offsetParent)
        .map((a) => ({ name: (a as HTMLElement).dataset.categoryName ?? "", id: (a as HTMLElement).dataset.categoryId ?? "" })),
    );
    const match = options.find((o) => sameLabel(o.name, name));
    if (!match) throw new Error(`"${name}" is not an Adverts category here. Options: ${options.map((o) => o.name).join(", ")}`);
    await clickSafely(page.locator(`#category-list-holder a.category[data-category-id="${match.id}"]`).first());
    await page.waitForURL(new RegExp(`/sell/${match.id}(?:[/?#]|$)`), { timeout: 15_000 });
    await page.waitForTimeout(1500);
  }
  if ((await page.locator("#advert-form #title").count()) === 0) {
    const more = await page
      .locator("#category-list-holder a.category")
      .evaluateAll((as) => as.filter((a) => (a as HTMLElement).offsetParent).map((a) => (a as HTMLElement).dataset.categoryName));
    throw new Error(`"${names.join(" > ")}" needs a more specific category. Next level: ${more.join(", ") || "(none shown)"}`);
  }
}

/** Pick a dropdown option by its visible label; returns the label chosen, or undefined if there is none like it. */
async function selectByLabel(page: Page, selector: string, label: string): Promise<string | undefined> {
  const options: string[] = await page.locator(`${selector} option`).evaluateAll((os) => os.map((o) => (o.textContent ?? "").trim()));
  const match = options.find((o) => sameLabel(o, label));
  if (match) await page.selectOption(selector, { label: match });
  return match;
}

const selectedLabel = (page: Page, selector: string) =>
  page.locator(selector).evaluate((s) => ((s as HTMLSelectElement).selectedOptions[0]?.textContent ?? "").trim());

async function setPlace(page: Page, location: string): Promise<string> {
  const { area, county } = advertsPlace(location);
  // Choosing a county reloads the area list (even the same county), so only change it if it differs, then wait for the new list.
  if (!sameLabel(await selectedLabel(page, "#county"), county)) {
    const before = await page.locator("#area").innerText();
    if (!(await selectByLabel(page, "#county", county))) return `Adverts has no county "${county}"; check the location on the preview.`;
    await page
      .waitForFunction((old) => (document.querySelector("#area") as HTMLSelectElement | null)?.innerText !== old, before, { timeout: 10_000 })
      .catch(() => {});
    await page.waitForTimeout(500);
  }
  if (!area) return `County set to ${county}; no area in your location setting.`;
  const chosen = await selectByLabel(page, "#area", area);
  if (!chosen) return `County set to ${county}, but Adverts has no area "${area}" there; check the area on the preview.`;
  await page.waitForTimeout(800);
  if (!sameLabel(await selectedLabel(page, "#area"), area)) throw new Error(`Adverts cleared the area after choosing "${chosen}".`);
  return `Location set to ${chosen}, ${county}.`;
}

/** Every photo must upload: the seller approves what the preview shows, and publish checks all of them were sent. */
async function uploadPhotos(page: Page, photos: string[]): Promise<void> {
  // Dropzone's own input sits at the end of <body>, outside #photoUpload; the basic uploader's inputs are not "multiple".
  await page.locator("input[type=file][multiple]").last().setInputFiles(photos, { timeout: 20_000 });
  let done = 0;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(1000);
    done = await page.locator("#photoUpload .dz-preview.dz-success").count();
    const failed = await page.locator("#photoUpload .dz-preview.dz-error").count();
    if (failed) throw new Error(`Adverts rejected ${failed} of ${photos.length} photos (too many, or too large?). Use fewer photos and preview again.`);
    if (done >= photos.length) return;
  }
  throw new Error(`Only ${done} of ${photos.length} photos had uploaded after a minute. Use fewer photos and preview again.`);
}

/** Fill the whole form and stop on Adverts' own "Preview your ad" page. Nothing is saved or published. */
export async function previewAdverts(
  l: Listing,
  photos: string[],
  opts: { signOff: string[]; location: string; delivery: Config["advertsDelivery"] },
): Promise<{ screenshot: Buffer; notes: string[] }> {
  if (!l.category.adverts) {
    throw new Error('This listing has no Adverts category. Set category.adverts (e.g. "Home & Garden > Furniture > Armchairs") and save it again.');
  }
  const categories = advertsCategoryPath(l.category.adverts);
  if (!photos.length) throw new Error("No photos for this item.");
  for (const p of photos) if (!fs.existsSync(p)) throw new Error(`Photo not found: ${p}`);

  const page = await getPage("adverts");
  return withDiagnostics(page, "adverts", async () => {
    try {
      return await fillForm(page, l, photos, categories, opts);
    } catch (e) {
      checkNotBlocked(page); // a text-message check can appear at any step; say so instead of a timeout
      throw e;
    }
  });
}

async function fillForm(
  page: Page,
  l: Listing,
  photos: string[],
  categories: string[],
  opts: { signOff: string[]; location: string; delivery: Config["advertsDelivery"] },
) {
  await page.goto(SELL_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(2500);
  checkNotBlocked(page);

  // "Start with a title" (not the AI photo flow), then choose the category from the list.
  await page.fill("#ad-entry-title", l.title, { timeout: 15_000 });
  await clickSafely(page.locator("button:has-text('Continue')").first());
  await chooseCategory(page, categories);

  const notes: string[] = [];
  await page.fill("#advert-form #title", l.title);
  await page.fill("#advert-form #description", fullDescription(l, opts.signOff));
  const quick = { timeout: 10_000 };
  await page.setChecked("#brand_new", advertsBrandNew(l.condition), quick);
  for (const [key, box] of Object.entries(SHIPPING_BOX)) {
    await page.setChecked(box, opts.delivery.includes(key as Config["advertsDelivery"][number]), quick);
  }
  await uploadPhotos(page, photos);
  await page.setChecked("#isFree", false, quick);
  await page.fill("#price", String(l.price), quick);
  notes.push(await setPlace(page, opts.location));
  // Paid extra (auto-listing on DoneDeal): always no. The seller can add it on the site themselves.
  if ((await page.locator("#donedeal_paid_share_no").count()) > 0) await page.check("#donedeal_paid_share_no");

  await clickSafely(page.locator("#btn-preview"));
  await page.waitForLoadState("domcontentloaded");
  await page.getByText(NOT_SAVED).first().waitFor({ timeout: 20_000 }).catch(async (e) => {
    // Usually the form's own validation stopped it: pass on what it says.
    const problems = await page
      .locator(".error, .validation-error, label.error")
      .filter({ visible: true })
      .allInnerTexts()
      .catch(() => [] as string[]);
    const said = problems.map((t) => t.trim()).filter((t) => t.length > 1);
    throw said.length ? new Error(`Adverts didn't accept the form: ${said.join(" / ")}`) : e;
  });
  await page.waitForTimeout(1500);
  return { screenshot: await page.screenshot({ fullPage: true }), notes };
}

/**
 * Place the ad that previewAdverts left on screen, after checking the page still shows this listing's title and
 * price. The draft only lives in the open browser, so this must follow a preview in the same run. `onSaved` runs as
 * soon as Adverts has the ad, so a failure after that point is never mistaken for "nothing was posted".
 */
export async function publishAdverts(l: Listing, onSaved: () => void): Promise<string> {
  const page = await getPage("adverts");
  const next = page.locator("#btn-finish");
  const body = await page.innerText("body").catch(() => "");
  if (!body.includes(NOT_SAVED) || (await next.count()) === 0) {
    throw new Error(`No Adverts preview is waiting (browser is at ${page.url()}). Run adverts_preview again first.`);
  }
  const missing = [];
  if (!pageShowsTitle(body, l.title)) missing.push("title");
  if (!pageShowsPrice(body, l.price)) missing.push("price");
  if (missing.length) {
    throw new Error(`Not placing the ad: the page on screen doesn't show this item's ${missing.join(" or ")}. Nothing was posted. Preview it again.`);
  }
  return withDiagnostics(page, "adverts", async () => {
    await clickSafely(next);
    onSaved();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(3000);
    checkNotBlocked(page);
    return finishAdType(page, l);
  });
}

/** Steps after "Next step: Choose ad type". Filled in once that page has been seen live. */
async function finishAdType(page: Page, _l: Listing): Promise<string> {
  throw new Error(`Saved the ad and reached ${page.url()}, but this tool doesn't handle the ad-type step yet. Finish it in the Adverts window.`);
}

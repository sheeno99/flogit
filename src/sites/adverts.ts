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
  freeAdTypeProblem,
  advertsPlaced,
  advertsDetailValue,
  advertsFieldName,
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

/**
 * Fill the category's own dropdowns (a laptop has Make, Memory, Processor…) from listing.advertsDetails, Make from the brand.
 * Returns notes, plus one line per dropdown left empty with its options, so the listing can be completed and previewed again.
 */
async function setDetails(page: Page, l: Listing): Promise<{ notes: string[]; unset: string[] }> {
  // The form holds hidden dropdowns for every category: only visible ones count. Indexes follow the same filter below.
  const selects = page.locator("#advert-form select:not(#county):not(#area)").filter({ visible: true });
  const fields: { label: string; value: string; options: string[] }[] = await selects.evaluateAll((ss) =>
    (ss as HTMLSelectElement[]).map((s) => ({
      label: (s.labels?.[0]?.innerText ?? s.name ?? s.id).trim(),
      value: s.value,
      options: [...s.options].filter((o) => o.value).map((o) => (o.textContent ?? "").trim()),
    })),
  );
  const notes: string[] = [];
  const unset: string[] = [];
  for (const [i, f] of fields.entries()) {
    const name = advertsFieldName(f.label);
    const want = advertsDetailValue(f.label, l.advertsDetails, l.brand);
    const match = want ? f.options.find((o) => sameLabel(o, want)) : undefined;
    if (match) {
      await selects.nth(i).selectOption({ label: match });
      notes.push(`${name}: ${match}`);
    } else if (want || !f.value) {
      // Only report what is still empty (or what we couldn't set); a value Adverts preset is left alone.
      unset.push(`${name}${want ? ` ("${want}" isn't an option)` : ""}: ${f.options.join(" | ")}`);
    }
  }
  return { notes, unset };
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
  const details = await setDetails(page, l);
  notes.push(...details.notes);
  if (details.unset.length) notes.push(`Left empty (set them with adverts_details if they matter): ${details.unset.join(" / ")}`);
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
    const options = details.unset.length ? `\nDropdowns left empty, with their options: ${details.unset.join(" / ")}` : "";
    if (said.length) throw new Error(`Adverts didn't accept the form: ${said.join(" / ")}${options}`);
    throw options && e instanceof Error ? new Error(`${e.message.split("\n")[0]}${options}`) : e;
  });
  await page.waitForTimeout(1500);
  return { screenshot: await page.screenshot({ fullPage: true }), notes };
}

/** clicked: "Confirm and post" was pressed, so the ad may be live even though it couldn't be confirmed. */
export type AdvertsPublishResult =
  | { placed: true; pending: boolean; url: string; screenshot: Buffer }
  | { placed: false; clicked: boolean; reason: string; url: string; screenshot: Buffer };

const shot = (page: Page, fullPage = false) => page.screenshot({ fullPage }).catch(() => Buffer.alloc(0));

/**
 * Place the ad that previewAdverts left on screen as a free Basic ad, after checking the page still shows this
 * listing's title and price. "Next step: Choose ad type" saves nothing (checked live 2026-12-11); the ad goes live on
 * "Confirm and post". If the free option isn't clearly there, stop on the ad-type page and hand over: never pay.
 * `onBeforePost` runs just before that click, so any failure after it is recorded as "may be live", never "not posted".
 */
export async function publishAdverts(l: Listing, onBeforePost: () => void): Promise<AdvertsPublishResult> {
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
    throw new Error(`Not continuing: the page on screen doesn't show this item's ${missing.join(" or ")}. Nothing was posted. Preview it again.`);
  }
  return withDiagnostics(page, "adverts", async () => {
    await clickSafely(next);
    await page.waitForLoadState("domcontentloaded");
    try {
      await page.locator("#ad-type-form").waitFor({ timeout: 20_000 });
    } catch (e) {
      checkNotBlocked(page);
      throw e;
    }
    const handOver = async (reason: string, clicked = false): Promise<AdvertsPublishResult> => {
      await page.bringToFront().catch(() => {});
      return { placed: false, clicked, reason, url: page.url(), screenshot: await shot(page, true) };
    };

    // Paid extras (auto bump, quick sale) must stay unticked; the state check below re-reads every box.
    await page.evaluate(() => {
      for (const c of document.querySelectorAll<HTMLInputElement>("#ad-type-form #upgrade input[type=checkbox]")) if (c.checked) c.click();
    });
    const basic = page.locator("#ad-type-form #priority_standard");
    if ((await basic.count()) === 0) return handOver("Adverts showed no Basic ad option");
    await clickSafely(basic);
    await page.waitForTimeout(1000);
    const state = await page.evaluate(() => {
      const sel = document.querySelector("#ad-type-form .priority_info_block.selected");
      return {
        heading: (sel?.querySelector(".heading") as HTMLElement | null)?.innerText ?? "",
        price: sel?.querySelector(".price")?.textContent ?? "",
        priority: (document.querySelector("#priority-selection-value") as HTMLInputElement | null)?.value ?? "",
        button: (document.querySelector("#btn-payment-method") as HTMLElement | null)?.innerText ?? "",
        // Any ticked box or radio anywhere on the form could be a paid option.
        extrasTicked: [...document.querySelectorAll<HTMLInputElement>("#ad-type-form input[type=checkbox], #ad-type-form input[type=radio]")]
          .filter((c) => c.checked)
          .map((c) => c.name || c.id),
      };
    });
    const problem = freeAdTypeProblem(state);
    if (problem) return handOver(`Stopped before posting: ${problem}`);

    // One plain click, no fallback: a second click event could post the ad twice.
    onBeforePost();
    try {
      await page.locator("#btn-payment-method").click({ timeout: 10_000, noWaitAfter: true });
    } catch (e) {
      return handOver(`"Confirm and post" click may not have gone through (${e instanceof Error ? e.message.split("\n")[0] : e})`, true);
    }
    return confirmPlaced(page, l, handOver);
  });
}

/** Only report success once Adverts shows the ad's own page with its "you're done" banner (checked live 2026-12-11). */
async function confirmPlaced(
  page: Page,
  l: Listing,
  handOver: (reason: string, clicked: boolean) => Promise<AdvertsPublishResult>,
): Promise<AdvertsPublishResult> {
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1500);
    const placed = advertsPlaced(page.url(), await page.innerText("body").catch(() => ""), l.title);
    if (placed) return { placed: true, pending: placed.pending, url: page.url().split(/[?#]/)[0], screenshot: await shot(page) };
  }
  return handOver(`Clicked "Confirm and post" but couldn't confirm the ad was placed (now at ${page.url()})`, true);
}

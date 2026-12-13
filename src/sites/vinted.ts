// Vinted (vinted.ie). Selectors follow Vinted's data-testid / id attributes, checked live 2026-12-12.
// The idea of driving its form by data-testid comes from revinted (https://github.com/gniax/revinted, MIT); no code is copied.
import fs from "node:fs";
import type { Locator, Page, Request, Response } from "playwright";
import { getPage } from "../browser.ts";
import type { SiteAuth } from "../login.ts";
import { clickSafely, withDiagnostics } from "./common.ts";
import {
  type Listing,
  fullDescription,
  pageShowsTitle,
  sameLabel,
  vintedCategoryPath,
  vintedCondition,
  vintedColours,
  vintedParcelLabel,
  vintedLoggedIn,
  vintedItemId,
  vintedItemUrl,
  vintedItemIdFromUrl,
  vintedUploadReply,
  vintedFormProblems,
  vintedNewItem,
  vintedFieldName,
  vintedFieldRequired,
  vintedDetailValue,
  vintedRefused,
  type VintedForm,
} from "../listing.ts";

const SITE = "https://www.vinted.ie";
const NEW_URL = `${SITE}/items/new`;
const UPLOAD = '[data-testid="upload-form-save-button"]';

export const vintedAuth: SiteAuth = {
  site: "vinted",
  loginUrl: `${SITE}/member/signup/select_type?ref_url=%2F`,
  homeUrl: `${SITE}/`,
  loginPages: /vinted\.ie\/(member\/(signup|register|login)|session|oauth|auth)/,
  // Anonymous visitors get an access token too; only a signed-in one names the user.
  isLoggedIn: async (ctx) => vintedLoggedIn((await ctx.cookies(SITE)).find((c) => c.name === "access_token_web")?.value),
};

/** Vinted's bot protection (DataDome) can put a captcha over any page. Only the seller may solve it. */
async function checkNotBlocked(page: Page): Promise<void> {
  const captcha = await page.locator('iframe[src*="captcha-delivery.com"], iframe[src*="datadome"]').count().catch(() => 0);
  if (captcha) {
    await page.bringToFront().catch(() => {});
    throw new Error("Vinted is showing a security check (captcha). Ask the seller to complete it in the Vinted window, then try again.");
  }
  if (vintedAuth.loginPages.test(page.url())) throw new Error("Vinted signed you out. Call vinted_login first.");
}

const titleOf = (cell: Locator) =>
  cell.evaluate((e) => ((e.querySelector(".web_ui__Cell__title") ?? e) as HTMLElement).innerText.replace(/\s+/g, " ").trim());

/** Visible option cells and their titles; click the one whose title is exactly `want` (no substring matches: "Good" ≠ "Very good"). */
async function pickCell(page: Page, cells: Locator, want: string, what: string): Promise<void> {
  const shown = cells.filter({ visible: true });
  await shown.first().waitFor({ timeout: 10_000 });
  const names: string[] = [];
  for (let i = 0; i < (await shown.count()); i++) {
    const name = await titleOf(shown.nth(i));
    if (sameLabel(name, want)) {
      await clickSafely(shown.nth(i));
      await page.waitForTimeout(1000);
      return;
    }
    names.push(name);
  }
  throw new Error(`"${want}" is not a Vinted ${what} option here. Options: ${names.filter(Boolean).join(", ")}`);
}

async function closeDropdown(page: Page): Promise<void> {
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(400);
}

const value = (page: Page, sel: string) => page.locator(sel).inputValue({ timeout: 3000 }).catch(() => "");
const has = async (page: Page, sel: string) => (await page.locator(sel).filter({ visible: true }).count()) > 0;

/** Walk the catalogue: branches open the next level, the last name must be a leaf (it fills #category). */
async function chooseCategory(page: Page, names: string[]): Promise<void> {
  await clickSafely(page.locator("#category"));
  const cells = page.locator('[id^="catalog-"]:not(#catalog-search-input)');
  for (const [i, name] of names.entries()) {
    await pickCell(page, cells, name, "category");
    if (i < names.length - 1 && sameLabel(await value(page, "#category"), name)) {
      throw new Error(`"${name}" is already the last level of Vinted's catalogue: drop "${names.slice(i + 1).join(" > ")}" from the category.`);
    }
  }
  if (!sameLabel(await value(page, "#category"), names.at(-1)!)) {
    const next: string[] = [];
    const shown = cells.filter({ visible: true });
    for (let i = 0; i < (await shown.count()); i++) next.push(await titleOf(shown.nth(i)));
    throw new Error(`"${names.join(" > ")}" needs a more specific Vinted category. Next level: ${next.join(", ") || "(none shown)"}`);
  }
  await closeDropdown(page);
}

async function setBrand(page: Page, brand: string | undefined): Promise<string> {
  await clickSafely(page.locator("#brand"));
  if (!brand) {
    await clickSafely(page.locator("#empty-brand"));
    await closeDropdown(page);
    return "Brand: none (\"List without brand\").";
  }
  await page.locator("#brand-search-input").fill(brand);
  await page.waitForTimeout(2000);
  const options = page.locator('[id^="brand-"][role="radio"]').filter({ visible: true });
  for (let i = 0; i < (await options.count()); i++) {
    if (sameLabel((await options.nth(i).getAttribute("aria-label")) ?? "", brand)) {
      await clickSafely(options.nth(i));
      await closeDropdown(page);
      return `Brand: ${brand}.`;
    }
  }
  // Not in Vinted's list: it offers to use the typed name as is.
  if (await has(page, "#custom-select-brand")) {
    await clickSafely(page.locator("#custom-select-brand"));
    await closeDropdown(page);
    return `Brand: "${brand}" isn't in Vinted's list, so it was entered as a custom brand; check it on the preview.`;
  }
  throw new Error(`Couldn't choose the brand "${brand}" on Vinted.`);
}

/** Sizes are chips grouped in tabs (S/M/L, EU, UK…); their labels say which system ("M", "UK 10"). */
async function setSize(page: Page, size: string | undefined): Promise<string> {
  await clickSafely(page.locator("#size"));
  await page.waitForTimeout(800);
  const chips = page.locator('[data-testid*="-grid-option-"], [data-testid^="size-"][role="radio"]').filter({ visible: true });
  const tabs = page.locator('[data-testid="size-grid-chips"] button').filter({ visible: true });
  const seen: string[] = [];
  const tabCount = await tabs.count();
  for (let t = 0; t <= tabCount; t++) {
    if (t > 0) {
      await clickSafely(tabs.nth(t - 1));
      await page.waitForTimeout(600);
    }
    for (let i = 0; i < (await chips.count()); i++) {
      const label = (await chips.nth(i).innerText()).replace(/\s+/g, " ").trim();
      if (size && sameLabel(label, size)) {
        await clickSafely(chips.nth(i));
        await page.waitForTimeout(600);
        await closeDropdown(page);
        return `Size: ${label}.`;
      }
      if (!seen.includes(label)) seen.push(label);
    }
  }
  await closeDropdown(page);
  throw new Error(
    `${size ? `"${size}" is not a Vinted size here` : "Vinted needs a size for this category"}. Save the listing with one of: ${seen.join(", ")}`,
  );
}

/** Fields every category handles above; the rest are the category's own (Model, RAM… on Laptops). */
const COMMON_FIELDS = ["search_text", "title", "description", "category", "brand", "size", "condition", "color", "price"];

/** The category's own dropdown fields on screen: read-only inputs whose label says what they are. */
const detailFields = (page: Page) =>
  page.evaluate((common) => {
    const out: { id: string; label: string; value: string }[] = [];
    for (const e of document.querySelectorAll<HTMLInputElement>("input[id][readonly]")) {
      if (!e.offsetParent || common.includes(e.id)) continue;
      const label = document.querySelector<HTMLElement>(`label[for="${CSS.escape(e.id)}"]`)?.innerText.replace(/\s+/g, " ").trim();
      if (label) out.push({ id: e.id, label, value: e.value });
    }
    return out;
  }, COMMON_FIELDS);

const byId = (page: Page, id: string) => page.locator(`[id="${id}"]`);
/** One-choice option cells of a detail dropdown. Multi-choice fields (checkboxes, e.g. Material) have none and are left alone. */
const detailCells = (page: Page, id: string) => page.locator(`[id^="${id}-"][role="radio"]`).filter({ visible: true });

/** Option titles of one detail dropdown, at most 40 (it is left closed); empty if it isn't a one-choice list. */
async function detailOptions(page: Page, id: string): Promise<string[]> {
  await clickSafely(byId(page, id));
  const cells = detailCells(page, id);
  await cells.first().waitFor({ timeout: 5_000 }).catch(() => {});
  const total = await cells.count();
  const names: string[] = [];
  for (let i = 0; i < Math.min(total, 40); i++) names.push(await titleOf(cells.nth(i)));
  if (total > 40) names.push(`… ${total - 40} more`);
  await closeDropdown(page);
  return names;
}

/**
 * Fill the category's own fields (checked live 2026-12-12 on Laptops) from vintedDetails. Each is a dropdown of radio
 * cells with ids "<field>-<id>"; long lists (Model, Processor) have a search box "<field>-search-input".
 * A required one-choice field left empty stops the preview with its options, so the listing can be saved with a value.
 */
async function setDetails(page: Page, l: Listing): Promise<string[]> {
  const notes: string[] = [];
  const missing: string[] = [];
  const recommended: string[] = [];
  const fields = await detailFields(page);
  for (const f of fields) {
    const name = vintedFieldName(f.label);
    const want = vintedDetailValue(f.label, l.vintedDetails);
    if (want && !sameLabel(f.value, want)) {
      await clickSafely(byId(page, f.id));
      const search = byId(page, `${f.id}-search-input`).filter({ visible: true });
      if (await search.count()) {
        await search.fill(want);
        await page.waitForTimeout(1500);
      }
      if (await detailCells(page, f.id).first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
        await pickCell(page, detailCells(page, f.id), want, `"${name}"`);
      } else notes.push(`${name} isn't a one-choice list, so "${want}" wasn't set; check it on the preview.`);
      await closeDropdown(page);
    }
    const now = await value(page, `[id="${f.id}"]`);
    if (now) notes.push(`${name}: ${now}.`);
    else {
      const options = vintedFieldRequired(f.label) ? await detailOptions(page, f.id) : [];
      if (options.length) missing.push(`${name} (options: ${options.join(", ")})`);
      else recommended.push(name);
    }
  }
  if (missing.length) {
    throw new Error(`Vinted needs these for this category; save them with vinted_details, using an option exactly as written: ${missing.join("; ")}`);
  }
  if (recommended.length) notes.push(`Left empty (set with vinted_details if they matter): ${recommended.join(", ")}.`);
  const unused = Object.keys(l.vintedDetails ?? {}).filter((k) => !fields.some((f) => sameLabel(vintedFieldName(f.label), vintedFieldName(k))));
  if (unused.length) notes.push(`Not a field in this category, so not used: ${unused.join(", ")}.`);
  return notes;
}

/** Colour cells toggle, and Vinted pre-selects colours it guesses from the photos: untick unwanted ones, then tick missing ones. */
async function setColours(page: Page, colours: string[]): Promise<void> {
  await clickSafely(page.locator("#color"));
  // Colour cells are data-testid="color-<id>"; "color_code_*" are their swatches.
  const cells = page.locator('[data-testid^="color-"]:not([data-testid^="color-select"])');
  const chosen = async () => (await value(page, "#color")).split(",").map((c) => c.trim()).filter(Boolean);
  for (const c of await chosen()) if (!colours.some((w) => sameLabel(w, c))) await pickCell(page, cells, c, "colour");
  for (const c of colours) if (!(await chosen()).some((v) => sameLabel(v, c))) await pickCell(page, cells, c, "colour");
  await closeDropdown(page);
}

async function setParcel(page: Page, parcel: string | undefined): Promise<string> {
  const cells = page.locator('[id^="package-size-"]').filter({ visible: true });
  const options: { label: string; checked: boolean }[] = [];
  for (let i = 0; i < (await cells.count()); i++) {
    options.push({
      label: vintedParcelLabel(await cells.nth(i).innerText()),
      checked: await cells.nth(i).locator("input[type=radio]").isChecked().catch(() => false),
    });
  }
  if (!options.length) return "No parcel size asked for.";
  if (!parcel) {
    const chosen = options.find((o) => o.checked);
    if (!chosen) throw new Error(`Vinted needs a parcel size here: save the listing with parcel set to one of ${options.map((o) => o.label).join(", ")}.`);
    return `Parcel size: ${chosen.label} (Vinted's recommendation).`;
  }
  const i = options.findIndex((o) => sameLabel(o.label, parcel));
  if (i < 0) throw new Error(`"${parcel}" is not a Vinted parcel size here. Options: ${options.map((o) => o.label).join(", ")}`);
  await cells.nth(i).locator("input[type=radio]").check({ timeout: 5000 }).catch(() => clickSafely(cells.nth(i)));
  return `Parcel size: ${options[i].label}.`;
}

/** Every photo must upload: the seller approves what the preview shows. Wait for loaded thumbnails and no spinners. */
async function uploadPhotos(page: Page, photos: string[]): Promise<void> {
  await page.locator('[data-testid="add-photos-input"]').setInputFiles(photos, { timeout: 20_000 });
  const state = () =>
    page.evaluate(() => {
      const grid = document.querySelector('[data-testid="media-upload-grid"]');
      const loaded = [...(grid?.querySelectorAll("img") ?? [])].filter((i) => i.complete && i.naturalWidth > 0).length;
      const busy = !!grid?.querySelector('[role="progressbar"], [class*="spinner" i], [class*="loader" i], [aria-busy="true"]');
      return { loaded, busy };
    });
  let last = -1;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(1000);
    const { loaded, busy } = await state();
    if (loaded >= photos.length && !busy && loaded === last) return; // same count twice in a row: settled
    last = loaded;
  }
  throw new Error(`Only ${(await state()).loaded} of ${photos.length} photos finished uploading to Vinted after a minute. Use fewer photos and preview again.`);
}

/** Validation messages Vinted shows under fields. */
const formErrors = (page: Page) =>
  page
    .locator('[data-testid$="--error"], .web_ui__Input__note.web_ui__Input__warning, .web_ui__InputError__error')
    .filter({ visible: true })
    .allInnerTexts()
    .then((t) => t.map((s) => s.trim()).filter(Boolean))
    .catch(() => [] as string[]);

/**
 * After an Upload click only: also the notes under dropdown fields, where the red "Select a model…" messages appeared
 * (seen 2026-12-12; the element is a guess, its class has a build prefix). Not used before the click, as a note could hold help text.
 */
const fieldErrors = async (page: Page) => [
  ...new Set([
    ...(await formErrors(page)),
    ...(await page
      .locator('[class*="input-dropdown__note"]')
      .filter({ visible: true })
      .allInnerTexts()
      .then((t) => t.map((s) => s.trim()).filter(Boolean))
      .catch(() => [] as string[])),
  ]),
];

/**
 * Ticked boxes that could cost money. Any ticked checkbox on the form counts (the cookie banner's don't), and anything
 * named like a bump or promotion is checked whatever kind of control it is.
 */
const paidExtrasTicked = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const c of document.querySelectorAll<HTMLInputElement>("main input[type=checkbox], form input[type=checkbox]")) {
      if (c.checked && !c.closest("#onetrust-consent-sdk")) out.push(c.name || c.id || "checkbox");
    }
    for (const e of document.querySelectorAll<HTMLElement>('#bump, [id*="bump" i], [data-testid*="bump" i], [name*="bump" i], [data-testid*="promot" i]')) {
      const on = e instanceof HTMLInputElement ? e.checked : e.getAttribute("aria-checked") === "true" || !!e.querySelector("input:checked");
      if (on) out.push(e.id || e.getAttribute("data-testid") || "bump");
    }
    return [...new Set(out)];
  });

/** Fill the whole new-listing form and stop before "Upload". Nothing is saved or published. */
export async function previewVinted(l: Listing, photos: string[], opts: { signOff: string[] }): Promise<{ screenshot: Buffer; notes: string[] }> {
  if (!l.category.vinted) {
    throw new Error('This listing has no Vinted category. Set category.vinted (e.g. "Women > Clothing > Outerwear > Coats > Parkas") and save it again.');
  }
  const categories = vintedCategoryPath(l.category.vinted);
  const colours = vintedColours(l);
  if (!photos.length) throw new Error("No photos for this item.");
  if (photos.length > 20) throw new Error(`Vinted takes at most 20 photos; this item has ${photos.length}.`);
  for (const p of photos) if (!fs.existsSync(p)) throw new Error(`Photo not found: ${p}`);

  const page = await getPage("vinted");
  return withDiagnostics(page, "vinted", async () => {
    try {
      return await fillForm(page, l, photos, categories, colours, opts);
    } catch (e) {
      await checkNotBlocked(page); // a captcha can appear at any step; say so instead of a timeout
      throw e;
    }
  });
}

async function fillForm(page: Page, l: Listing, photos: string[], categories: string[], colours: string[], opts: { signOff: string[] }) {
  await page.goto(NEW_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(3000);
  await checkNotBlocked(page);
  await page.locator("#title").waitFor({ timeout: 20_000 });

  await uploadPhotos(page, photos);
  await page.fill("#title", l.title);
  await page.fill("#description", fullDescription(l, opts.signOff));
  await chooseCategory(page, categories);
  await page.waitForTimeout(2000); // the category decides which fields follow

  const notes: string[] = [];
  if (await has(page, "#brand")) notes.push(await setBrand(page, l.brand));
  if (await has(page, "#size")) notes.push(await setSize(page, l.size));
  if (await has(page, "#condition")) {
    await clickSafely(page.locator("#condition"));
    await pickCell(page, page.locator('[data-testid^="condition-"]:not([data-testid^="condition-select"])'), vintedCondition(l.condition), "condition");
    await closeDropdown(page);
  }
  if (await has(page, "#color")) {
    if (colours.length) await setColours(page, colours);
    else {
      const guessed = await value(page, "#color");
      notes.push(guessed ? `No colour given; Vinted guessed "${guessed}" from the photos.` : "No colour given; Vinted's colour field is left empty.");
    }
  } else if (colours.length) notes.push("This category has no colour field, so the colours are left out.");
  notes.push(...(await setDetails(page, l)));

  await page.fill("#price", l.price.toFixed(2));
  await page.locator("#price").blur();
  await page.waitForTimeout(800);
  notes.push(await setParcel(page, l.parcel));
  // Paid extra ("Sell faster with a Bump"): always off. The seller can buy one on the site themselves.
  if ((await paidExtrasTicked(page)).length && (await has(page, "#bump"))) await clickSafely(page.locator("#bump"));

  const shown = await readForm(page);
  const problems = vintedFormProblems(shown, l);
  const ticked = await paidExtrasTicked(page);
  if (ticked.length) problems.push(`paid extras are ticked (${ticked.join(", ")})`);
  const errors = await formErrors(page);
  if (errors.length) problems.push(`Vinted says: ${errors.join(" / ")}`);
  if (problems.length) throw new Error(`The Vinted form isn't right yet: ${problems.join("; ")}`);
  const { details: _, ...fields } = shown;
  notes.push(`Filled: ${Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `${k} "${v!.slice(0, 60)}"`).join(", ")}.`);
  await page.locator("#title").scrollIntoViewIfNeeded().catch(() => {});
  return { screenshot: await page.screenshot({ fullPage: true }), notes };
}

/** The form's values; a field the chosen category doesn't have is left out. */
async function readForm(page: Page): Promise<VintedForm> {
  const read = async (f: string) => ((await page.locator(`#${f}`).count()) ? await value(page, `#${f}`) : undefined);
  return {
    title: (await read("title")) ?? "",
    price: (await read("price")) ?? "",
    category: await read("category"),
    condition: await read("condition"),
    brand: await read("brand"),
    size: await read("size"),
    color: await read("color"),
    details: Object.fromEntries((await detailFields(page)).map((f) => [vintedFieldName(f.label), f.value])),
  };
}

/** The seller's newest items, read with the window's own session (the wardrobe API, checked live 2026-12-12). */
async function wardrobe(page: Page): Promise<{ id: number; title: string }[] | undefined> {
  const token = (await page.context().cookies(SITE)).find((c) => c.name === "access_token_web")?.value ?? "";
  let uid = "";
  try {
    uid = String(JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub ?? "");
  } catch {}
  if (!/^\d+$/.test(uid)) return undefined;
  return page
    .evaluate(async (url) => {
      const r = await fetch(url, { credentials: "include", headers: { accept: "application/json" } });
      if (!r.ok) return undefined;
      const j = await r.json();
      return Array.isArray(j.items) ? j.items.map((i: { id: number; title: string }) => ({ id: Number(i.id), title: String(i.title) })) : undefined;
    }, `${SITE}/api/v2/wardrobe/${uid}/items?order=newest_first&per_page=40`)
    .catch(() => undefined);
}

export type VintedPublishResult =
  | { placed: true; url: string; screenshot: Buffer }
  | { placed: false; refused: boolean; reason: string; url: string; screenshot: Buffer };

const shot = (page: Page) => page.screenshot().catch(() => Buffer.alloc(0));

/**
 * Upload the listing previewVinted left on screen, after checking the form still holds exactly this listing and nothing
 * paid is ticked. `onBeforePost` runs just before the one click on "Upload", so anything after it counts as "may be live".
 * Success is only reported once the new item's own page shows the title.
 */
export async function publishVinted(l: Listing, onBeforePost: () => void): Promise<VintedPublishResult> {
  const page = await getPage("vinted");
  const upload = page.locator(UPLOAD).filter({ visible: true }).first();
  if (!page.url().startsWith(NEW_URL) || (await upload.count()) === 0) {
    throw new Error(`No Vinted preview is waiting (browser is at ${page.url()}). Run vinted_preview again first.`);
  }
  await checkNotBlocked(page);
  const wrong = vintedFormProblems(await readForm(page), l);
  const ticked = await paidExtrasTicked(page);
  if (ticked.length) wrong.push(`paid extras are ticked: ${ticked.join(", ")}`);
  const errors = await formErrors(page);
  if (errors.length) wrong.push(`Vinted says: ${errors.join(" / ")}`);
  if (wrong.length) throw new Error(`Not uploading: the form on screen isn't right (${wrong.join("; ")}). Nothing was posted. Preview it again.`);
  // Make sure the button can be clicked (no overlay in the way) before recording "may be live"; this doesn't click.
  await upload.click({ trial: true, timeout: 10_000 });
  // The items already there, so the new one can be told apart if Vinted's reply isn't understood.
  const before = (await wardrobe(page))?.map((i) => i.id);

  // Vinted answers the Upload click with JSON naming the new item, or opens the item's page.
  let itemId: number | undefined;
  // Once the upload request has left the browser the item may be created, whatever the page shows next.
  let uploadSent = false;
  const onRequest = (r: Request) => {
    if (vintedUploadReply(r.method(), 200, r.url())) uploadSent = true;
  };
  const onResponse = async (r: Response) => {
    if (!vintedUploadReply(r.request().method(), r.status(), r.url())) return;
    itemId ??= vintedItemId(await r.json().catch(() => null));
  };
  const handOver = async (reason: string, refused = false): Promise<VintedPublishResult> => {
    page.off("request", onRequest);
    page.off("response", onResponse);
    await page.bringToFront().catch(() => {});
    return { placed: false, refused, reason, url: page.url(), screenshot: await shot(page) };
  };

  // One plain click, no fallback: a second click event could list the item twice.
  onBeforePost();
  page.on("request", onRequest);
  page.on("response", onResponse);
  try {
    await upload.click({ timeout: 10_000, noWaitAfter: true });
  } catch (e) {
    return handOver(`"Upload" click may not have gone through (${e instanceof Error ? e.message.split("\n")[0] : e})`);
  }
  for (let i = 0; i < 40 && !itemId; i++) {
    await page.waitForTimeout(1500);
    itemId ??= vintedItemIdFromUrl(page.url());
    // Vinted opens the seller's profile after uploading; look in the wardrobe every few seconds.
    if (!itemId && before && i % 3 === 2) itemId = vintedNewItem(before, (await wardrobe(page)) ?? [], l.title);
    // Vinted shows errors under empty required fields instead of uploading: no need to wait the full minute.
    if (i >= 3 && !itemId && !uploadSent && page.url().startsWith(NEW_URL) && (await fieldErrors(page)).length) break;
  }
  page.off("request", onRequest);
  page.off("response", onResponse);
  if (!itemId) {
    const after = await fieldErrors(page);
    const captcha = await checkNotBlocked(page).then(() => "", (e: Error) => ` ${e.message}`);
    // Refused only when nothing can have been created (see vintedRefused); otherwise it may still be live.
    const items = before && !uploadSent ? await wardrobe(page) : undefined;
    if (!captcha && vintedRefused({ url: page.url(), uploadSent, before, after: items })) {
      return handOver(`Vinted refused the upload${after.length ? `: ${after.join(" / ")}` : ""}`, true);
    }
    return handOver(`Clicked "Upload" but Vinted didn't confirm a new item (now at ${page.url()}).${after.length ? ` Vinted says: ${after.join(" / ")}.` : ""}${captcha}`);
  }
  if (vintedItemIdFromUrl(page.url()) !== itemId) {
    await page.waitForTimeout(2000);
    await page.goto(`${SITE}/items/${itemId}`, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
  }
  await page.waitForTimeout(3000);
  const body = await page.innerText("body").catch(() => "");
  if (!vintedItemUrl(page.url()) || vintedItemIdFromUrl(page.url()) !== itemId || !pageShowsTitle(body, l.title)) {
    return handOver(`Vinted reported item ${itemId}, but its page didn't show this title (now at ${page.url()})`);
  }
  return { placed: true, url: page.url().split(/[?#]/)[0], screenshot: await shot(page) };
}

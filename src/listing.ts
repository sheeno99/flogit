import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const CONDITIONS = ["new", "like_new", "good", "fair"] as const;
export type Condition = (typeof CONDITIONS)[number];

const SiteState = z.object({
  /** handed_over: left on the site's last step for the seller to finish there; may or may not be live. */
  status: z.enum(["previewed", "handed_over", "published"]),
  url: z.string().optional(),
  at: z.string(),
});

/** One item, written once and mapped to each site's own form. Saved as listing.json in the item's folder. */
export const ListingSchema = z.object({
  title: z.string().trim().min(3).max(100),
  description: z.string().trim().min(1),
  price: z.number().positive(), // euro
  condition: z.enum(CONDITIONS),
  category: z
    .object({
      facebook: z.string().optional(),
      /** Adverts.ie category path as shown on its site, e.g. "Home & Garden > Furniture > Armchairs". */
      adverts: z.string().optional(),
      /** Vinted catalogue path as shown on its site, e.g. "Women > Clothing > Outerwear > Coats". */
      vinted: z.string().optional(),
    })
    .default({}),
  brand: z.string().optional(),
  /** Adverts.ie category-specific dropdowns, by the label Adverts shows, e.g. { Memory: "8GB", Processor: "AMD" }. Make defaults to the brand. */
  advertsDetails: z.record(z.string(), z.string()).optional(),
  /** Vinted category-specific fields, by label, with values as Vinted names its options, e.g. { Model: "IdeaPad Flex 5", RAM: "8 GB" }. */
  vintedDetails: z.record(z.string(), z.string()).optional(),
  size: z.string().optional(),
  colours: z.array(z.string()).optional(),
  /** Vinted parcel size as its form names it ("Small", "Medium", "10 kg"…); Vinted's recommended one if unset. */
  parcel: z.string().trim().min(1).optional(),
  sites: z.record(z.string(), SiteState).default({}),
});
export type Listing = z.infer<typeof ListingSchema>;

export const parseListing = (x: unknown): Listing => ListingSchema.parse(x);

/** Description as posted: the item text, a blank line, then the sign-off lines it doesn't already contain. */
export function fullDescription(l: Listing, signOff: string[]): string {
  const extra = signOff.filter((s) => s.trim() && !l.description.includes(s.trim()));
  return extra.length ? `${l.description}\n\n${extra.join("\n")}` : l.description;
}

const FB_CONDITION: Record<Condition, string> = {
  new: "New",
  like_new: "Used - Like New",
  good: "Used - Good",
  fair: "Used - Fair",
};
export const facebookCondition = (c: Condition) => FB_CONDITION[c];

/** Site labels vary in case, dash style, spacing and "&" vs "and". */
const normLabel = (t: string) =>
  t.toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/&/g, "and").replace(/\s+/g, " ").trim();
export const sameLabel = (a: string, b: string) => normLabel(a) === normLabel(b);

function categoryPath(site: string, example: string, category: string): string[] {
  const parts = category.split(">").map((p) => p.trim());
  if (parts.some((p) => !p)) throw new Error(`Bad ${site} category "${category}": use names joined by " > ", e.g. "${example}".`);
  return parts;
}

/** "Home & Garden > Furniture > Armchairs" -> the category names to click, top level first. */
export const advertsCategoryPath = (category: string) => categoryPath("Adverts", "Home & Garden > Furniture > Armchairs", category);
export const vintedCategoryPath = (category: string) => categoryPath("Vinted", "Women > Clothing > Outerwear > Coats", category);

const VINTED_CONDITION: Record<Condition, string> = {
  new: "New with tags",
  like_new: "Very good",
  good: "Good",
  fair: "Satisfactory",
};
export const vintedCondition = (c: Condition) => VINTED_CONDITION[c];

/** Vinted lets a listing have at most two colours. */
export function vintedColours(l: Listing): string[] {
  const c = l.colours ?? [];
  if (c.length > 2) throw new Error(`Vinted takes at most two colours; this listing has ${c.length} (${c.join(", ")}). Save it with two.`);
  return c;
}

/** "Recommended Medium For items that'd fit in a shoebox…" -> "Medium". */
export const vintedParcelLabel = (optionText: string) =>
  optionText.replace(/\s+/g, " ").replace(/^recommended\s*/i, "").split(/\s+for items\b/i)[0].trim();

/** The new item's id from the JSON Vinted answers the Upload click with ({ item: { id } }). */
export function vintedItemId(body: unknown): number | undefined {
  const id = Number((body as { item?: { id?: unknown } } | null)?.item?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Vinted gives anonymous visitors an access token too; a signed-in one names the user (sub). */
export function vintedLoggedIn(accessToken: string | undefined): boolean {
  try {
    const claims = JSON.parse(Buffer.from(accessToken!.split(".")[1], "base64url").toString());
    const fresh = typeof claims.exp !== "number" || claims.exp * 1000 > Date.now();
    return /^\d+$/.test(String(claims.sub ?? "")) && claims.scope !== "public" && fresh;
  } catch {
    return false;
  }
}

/** A listed item's own page: https://www.vinted.ie/items/<id>-<slug>. */
export const vintedItemUrl = (url: string) => /^https:\/\/www\.vinted\.ie\/items\/\d+-[^/?#]+\/?(?:[?#].*)?$/.test(url);
export const vintedItemIdFromUrl = (url: string) => (vintedItemUrl(url) ? Number(url.match(/\/items\/(\d+)-/)![1]) : undefined);

/** Vinted's successful reply to "Upload": a POST to its item-creation API (not drafts, favourites or other item actions). */
export const vintedUploadReply = (method: string, status: number, url: string) =>
  method === "POST" && status >= 200 && status < 300 && /^https:\/\/(?:www|core)\.vinted\.ie\/api\/v2\/(?:item_upload\/)?items\/?(?:\?.*)?$/.test(url);

/** The one item in the seller's wardrobe that wasn't there before the click and has this title (else undefined). */
export function vintedNewItem(before: number[], items: { id: number; title: string }[], title: string): number | undefined {
  const fresh = items.filter((i) => !before.includes(i.id) && i.title.trim() === title.trim());
  return fresh.length === 1 ? fresh[0].id : undefined;
}

/** The form's field values as read from the page; undefined for a field this category doesn't have. */
export type VintedForm = { title: string; price: string; details?: Record<string, string> } & Partial<
  Record<"category" | "condition" | "brand" | "size" | "color", string>
>;

/** A Vinted field label without its marker: "Screen size (recommended)" -> "Screen size". */
export const vintedFieldName = (label: string) => label.replace(/\((?:recommended|optional)\)/gi, "").trim();
/** Vinted marks the fields it can do without; the others stop the upload when empty (Model, Storage capacity on Laptops). */
export const vintedFieldRequired = (label: string) => !/\((?:recommended|optional)\)/i.test(label);
/** The saved value for one of Vinted's category-specific fields, matched on its name. */
export function vintedDetailValue(label: string, details: Record<string, string> | undefined): string | undefined {
  const key = Object.keys(details ?? {}).find((k) => sameLabel(k, vintedFieldName(label)));
  return key === undefined ? undefined : details![key];
}

/**
 * Vinted turned the Upload down (a required field empty) and certainly created nothing: still on the form, the upload
 * request never left the browser, and the wardrobe, read before and after, has no new item of any title.
 */
export const vintedRefused = (s: { url: string; uploadSent: boolean; before?: number[]; after?: { id: number }[] }) =>
  !s.uploadSent &&
  !!s.before &&
  !!s.after &&
  !s.after.some((i) => !s.before!.includes(i.id)) &&
  /^https:\/\/www\.vinted\.ie\/items\/new(?:[?#]|$)/.test(s.url);

/** What on the form differs from the listing. Empty means it matches. */
export function vintedFormProblems(f: VintedForm, l: Listing): string[] {
  const p: string[] = [];
  const list = (v: string | undefined) => (v ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  if (f.title.trim() !== l.title.trim()) p.push(`title is "${f.title}"`);
  if (!pageShowsPrice(f.price, l.price)) p.push(`price is "${f.price}"`);
  if (!sameLabel(f.category ?? "", vintedCategoryPath(l.category.vinted ?? "-").at(-1)!)) p.push(`category is "${f.category ?? ""}"`);
  if (f.condition !== undefined && !sameLabel(f.condition, vintedCondition(l.condition))) p.push(`condition is "${f.condition}"`);
  if (f.size !== undefined && l.size && !sameLabel(f.size, l.size)) p.push(`size is "${f.size}"`);
  if (f.brand !== undefined && l.brand && !sameLabel(f.brand, l.brand)) p.push(`brand is "${f.brand}"`);
  for (const [k, want] of Object.entries(l.vintedDetails ?? {})) {
    const shown = vintedDetailValue(k, f.details);
    if (shown !== undefined && !sameLabel(shown, want)) p.push(`${vintedFieldName(k)} is "${shown}"`);
  }
  const colours = list(f.color);
  if (f.color !== undefined && (l.colours ?? []).some((c) => !colours.some((v) => sameLabel(v, c)))) p.push(`colours are "${f.color ?? ""}"`);
  return p;
}

/** An Adverts field label without its trailing colon or required/optional marker: "Make: *" -> "Make". */
export const advertsFieldName = (label: string) =>
  label.replace(/\((?:required|optional)\)/gi, "").replace(/[\s:*]+$/, "").trim();

/** The value to choose for one of Adverts' category-specific dropdowns, matched on its label; Make falls back to the brand. */
export function advertsDetailValue(label: string, details: Record<string, string> | undefined, brand: string | undefined): string | undefined {
  const name = advertsFieldName(label);
  const key = Object.keys(details ?? {}).find((k) => sameLabel(k, name));
  if (key) return details![key];
  return sameLabel(name, "Make") ? brand : undefined;
}

/** Adverts has no condition list, only a "Brand new item, unused with original packing" box. */
export const advertsBrandNew = (c: Condition) => c === "new";

/** "Townsville, Dublin 4" -> area "Townsville", county "Dublin" (Adverts' County and Area dropdowns). */
export function advertsPlace(location: string): { area: string | undefined; county: string } {
  const parts = location.split(",").map((p) => p.trim()).filter((p) => p && !/^ireland$/i.test(p));
  const county = (parts.at(-1) ?? "").replace(/^(county\s+|co\.\s*|co\s+)/i, "").replace(/\s+\d+\w?$/, "");
  return { area: parts.length > 1 ? parts[0] : undefined, county };
}

/** Everything that ends up in the post, so publish can refuse if it changed since the preview. */
export function fingerprint(l: Listing, photos: string[]): string {
  const { sites: _ignored, ...posted } = l;
  return crypto.createHash("sha256").update(JSON.stringify({ posted, photos })).digest("hex");
}

/** What Adverts' ad-type page shows once a type is picked. */
export interface AdTypeState {
  heading: string;
  price: string;
  priority: string;
  button: string;
  extrasTicked: string[];
}

/** Why the chosen ad type might cost money, or undefined if it is clearly the free Basic ad posted straight away. */
export function freeAdTypeProblem(s: AdTypeState): string | undefined {
  if (!/\bbasic\b/i.test(s.heading)) return `the selected ad type is "${s.heading}", not Basic`;
  const price = s.price.replace(/[€\s]/g, "");
  if (!/^0(?:\.0+)?$/.test(price)) return price ? `the Basic ad costs €${price}` : "the Basic ad shows no price";
  if (s.priority !== "free") return `Adverts did not mark the choice as free ("${s.priority}")`;
  if (!/^confirm and post$/i.test(s.button.trim())) return `the next button says "${s.button.trim()}", which may lead to a payment step`;
  if (s.extrasTicked.length) return `paid extras are ticked: ${s.extrasTicked.join(", ")}`;
  return undefined;
}

/** Adverts' page after "Confirm and post": the ad's own URL (…/<slug>/<id>) with a "you're done" banner. */
export function advertsPlaced(url: string, pageText: string, title: string): { pending: boolean } | undefined {
  if (!/^https:\/\/www\.adverts\.ie\/[^?#]+\/\d{5,}\/?(?:[?#].*)?$/.test(url)) return undefined;
  if (!pageShowsTitle(pageText, title)) return undefined;
  const m = pageText.match(/you[\u2019']re done,? your ad is now (pending|live)/i);
  return m ? { pending: m[1].toLowerCase() === "pending" } : undefined;
}

/** True if the page text shows the title's first 40 characters, ignoring case and spacing (sites may cut long titles). */
export function pageShowsTitle(pageText: string, title: string): boolean {
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
  return norm(pageText).includes(norm(title).slice(0, 40).trim());
}

/** True if the page text shows this exact price: "20" must not match "120" or "200"; "1000" matches "1,000". */
export function pageShowsPrice(pageText: string, price: number): boolean {
  const [whole, cents] = price.toFixed(2).split(".");
  const wholePat = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",?");
  const centsPat = cents === "00" ? "(?:\\.00)?" : `\\.${cents[0]}${cents[1] === "0" ? "0?" : cents[1]}`;
  return new RegExp(`(?<![\\d.,])${wholePat}${centsPat}(?![\\d,])`).test(pageText);
}

const file = (folder: string) => path.join(folder, "listing.json");

export function readListing(folder: string): Listing {
  if (!fs.existsSync(file(folder))) throw new Error(`No listing.json in ${folder}. Save the listing first.`);
  return parseListing(JSON.parse(fs.readFileSync(file(folder), "utf8")));
}

export function writeListing(folder: string, l: Listing): void {
  fs.writeFileSync(file(folder), JSON.stringify(l, null, 2) + "\n");
}

/** save_listing's adverts_details: merged into the saved ones; an empty value removes that one. */
export function mergeDetails(saved: Record<string, string> | undefined, given: Record<string, string> | undefined) {
  const out = Object.fromEntries(Object.entries({ ...saved, ...given }).filter(([, v]) => v.trim()));
  return Object.keys(out).length ? out : undefined;
}

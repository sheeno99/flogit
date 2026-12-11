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
    })
    .default({}),
  brand: z.string().optional(),
  size: z.string().optional(),
  colours: z.array(z.string()).optional(),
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

/** "Home & Garden > Furniture > Armchairs" -> the category names to click, top level first. */
export function advertsCategoryPath(category: string): string[] {
  const parts = category.split(">").map((p) => p.trim());
  if (parts.some((p) => !p)) throw new Error(`Bad Adverts category "${category}": use names joined by " > ", e.g. "Home & Garden > Furniture > Armchairs".`);
  return parts;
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

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const CONDITIONS = ["new", "like_new", "good", "fair"] as const;
export type Condition = (typeof CONDITIONS)[number];

const SiteState = z.object({
  status: z.enum(["previewed", "published"]),
  url: z.string().optional(),
  at: z.string(),
});

/** One item, written once and mapped to each site's own form. Saved as listing.json in the item's folder. */
export const ListingSchema = z.object({
  title: z.string().trim().min(3).max(100),
  description: z.string().trim().min(1),
  price: z.number().positive(), // euro
  condition: z.enum(CONDITIONS),
  category: z.object({ facebook: z.string().optional() }).default({}),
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

/** Everything that ends up in the post, so publish can refuse if it changed since the preview. */
export function fingerprint(l: Listing, photos: string[]): string {
  const { sites: _ignored, ...posted } = l;
  return crypto.createHash("sha256").update(JSON.stringify({ posted, photos })).digest("hex");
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

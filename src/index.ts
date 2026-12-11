#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, isInside } from "./config.ts";
import { resolveWindow } from "./timewindow.ts";
import { findInWindow, findInFolder, copyToBatch, makeItems } from "./photos.ts";
import { CONDITIONS, parseListing, readListing, writeListing, fullDescription, fingerprint, type Listing } from "./listing.ts";
import { getContext, closeAll } from "./browser.ts";
import { smoothLogin } from "./login.ts";
import { facebookAuth, previewFacebook, publishFacebook, facebookMyListings } from "./sites/facebook.ts";
import { searchComps } from "./sites/facebook-comps.ts";

const server = new McpServer({ name: "sell-from-photos", version: "0.1.0" });

const text = (s: string) => ({ type: "text" as const, text: s });
const img = (b: Buffer) => ({ type: "image" as const, data: b.toString("base64"), mimeType: "image/png" });
const fail = (e: unknown) => ({ content: [text(e instanceof Error ? e.message : String(e))], isError: true });
const json = (x: unknown) => text(JSON.stringify(x, null, 2));

const itemPhotos = (folder: string) =>
  fs.readdirSync(folder).filter((f) => /\.jpe?g$/i.test(f)).sort().map((f) => path.join(folder, f));

/** Item and batch folders must be ones this tool made, so originals (with GPS data) are never uploaded or written to. */
function ourFolder(folder: string): string {
  const { itemsDir } = loadConfig();
  if (!isInside(folder, itemsDir)) throw new Error(`${folder} isn't a folder made by pick_photos/make_items (under ${itemsDir}).`);
  return path.resolve(folder);
}

function markSite(folder: string, l: Listing, site: string, status: "previewed" | "published", url?: string) {
  writeListing(folder, { ...l, sites: { ...l.sites, [site]: { status, url, at: new Date().toISOString() } } });
}

server.registerTool(
  "pick_photos",
  {
    description:
      "Gather the seller's photos of things to sell into a new batch folder, as upright JPEGs with location data removed. " +
      "Give EITHER a time window (exactly one of today / last_minutes / since, optionally with until) to search their iCloud Photos, " +
      "OR a folder to take every photo in it. Returns the batch folder and the photos oldest first, with the seconds since the previous " +
      "photo (a big gap often means a new item). Next: look at the photos, group them into items, confirm the grouping with the seller, then call make_items.",
    inputSchema: {
      today: z.boolean().optional(),
      last_minutes: z.number().optional().describe("e.g. 60 for 'the last hour'"),
      since: z.string().optional().describe('"14:00" (today) or an ISO date-time like "2026-10-04T14:00"'),
      until: z.string().optional(),
      folder: z.string().optional().describe("Absolute path of a folder of photos, instead of a time window"),
    },
  },
  async ({ today, last_minutes, since, until, folder }) => {
    try {
      const cfg = loadConfig();
      if (folder && (today || last_minutes !== undefined || since || until)) {
        throw new Error("Give either a folder or a time window, not both.");
      }
      let found;
      if (folder) found = await findInFolder(folder);
      else {
        const { from, to } = resolveWindow({ today, lastMinutes: last_minutes, since, until });
        found = await findInWindow(cfg.photosDir, from, to);
        if (!found.length) {
          return { content: [text(`No photos taken between ${from.toLocaleString()} and ${to.toLocaleString()} in ${cfg.photosDir}. If they were taken on the phone just now, iCloud may not have synced them to this PC yet.`)] };
        }
      }
      return { content: [json(await copyToBatch(found, cfg.itemsDir))] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "make_items",
  {
    description:
      "Split a batch into one folder per item, after the seller has confirmed the grouping. Each item lists its photos (file names from pick_photos) " +
      "with the best cover photo first. Returns each item's folder; save a listing into each with save_listing.",
    inputSchema: {
      batch: z.string().describe("The batch folder from pick_photos"),
      items: z.array(z.object({ name: z.string().describe("Short name, e.g. 'grey armchair'"), photos: z.array(z.string()).min(1) })).min(1),
    },
  },
  async ({ batch, items }) => {
    try {
      return { content: [json(makeItems(ourFolder(batch), items))] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "save_listing",
  {
    description:
      "Save (or update) the listing for one item folder as listing.json. Write it in English; price is in euro. The seller's sign-off line is " +
      "added automatically when posting, so leave it out of the description. Returns the description exactly as it will be posted.",
    inputSchema: {
      folder: z.string(),
      title: z.string(),
      description: z.string(),
      price: z.number().describe("Euro. The seller's own price, or your suggestion that they have agreed to."),
      condition: z.enum(CONDITIONS),
      facebook_category: z.string().optional().describe('Marketplace category, e.g. "Furniture", "Household", "Electronics & computers"'),
      brand: z.string().optional(),
      size: z.string().optional(),
      colours: z.array(z.string()).optional(),
    },
  },
  async ({ folder: given, facebook_category, ...fields }) => {
    try {
      const cfg = loadConfig();
      const folder = ourFolder(given);
      if (!itemPhotos(folder).length) throw new Error(`No photos in ${folder}.`);
      const old = fs.existsSync(path.join(folder, "listing.json")) ? readListing(folder) : undefined;
      const l = parseListing({
        ...fields,
        category: { ...old?.category, ...(facebook_category ? { facebook: facebook_category } : {}) },
        sites: old?.sites ?? {},
      });
      writeListing(folder, l);
      return { content: [text(`Saved ${path.join(folder, "listing.json")}.\n\nAs posted:\n${l.title} — €${l.price}\n\n${fullDescription(l, cfg.signOff)}`)] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "facebook_login",
  {
    description:
      "Open the Facebook browser window and sign in. Returns at once if already signed in. Otherwise the seller signs in on Facebook's own page " +
      "(the password is never seen by this tool); if it returns 'pending', call it again to keep waiting.",
  },
  async () => {
    try {
      const r = await smoothLogin(facebookAuth);
      return { content: [text(`${r.status}: ${r.message}`)] };
    } catch (e) {
      return fail(e);
    }
  },
);

async function needFacebook() {
  if (!(await facebookAuth.isLoggedIn(await getContext("facebook")))) throw new Error("Not signed in to Facebook. Call facebook_login first.");
}

server.registerTool(
  "facebook_price_check",
  {
    description:
      "What similar items are listed for on Marketplace near the seller, as reference only. Search is fuzzy, so generic terms pull in cheap " +
      "entry-level items: show the numbers to the seller and let them decide the price.",
    inputSchema: {
      query: z.string().describe("Few words, e.g. 'IKEA Poang chair'"),
      max_results: z.number().optional(),
    },
  },
  async ({ query, max_results }) => {
    try {
      await needFacebook();
      const r = await searchComps({ query, maxResults: max_results });
      return {
        content: [
          json({
            query: r.query,
            close_match_stats: r.closeStats,
            all_active_stats: r.activeStats,
            sold_stats: r.soldStats,
            observation: r.observation,
            close_matches: r.close.map((c) => ({ price: c.price, title: c.title, location: c.location })),
          }),
        ],
      };
    } catch (e) {
      return fail(e);
    }
  },
);

/** The item whose draft is on screen, and exactly what was filled in, so publish can't post something else. */
let previewed: { folder: string; print: string } | null = null;

server.registerTool(
  "facebook_preview",
  {
    description:
      "Fill in the Marketplace form for one saved item and stop at the final step WITHOUT publishing. Returns a screenshot: show it to the " +
      "seller and publish only after they say yes. The draft lives only in the open browser window, so publish in the same session.",
    inputSchema: {
      folder: z.string(),
      again: z.boolean().optional().describe("Set only if the seller wants an item that is already live on Facebook posted a second time"),
    },
  },
  async ({ folder: given, again }) => {
    try {
      previewed = null;
      const folder = ourFolder(given);
      await needFacebook();
      const cfg = loadConfig();
      const l = readListing(folder);
      const fb = l.sites.facebook;
      if (fb?.status === "published" && !again) {
        throw new Error(`"${l.title}" is already on Facebook (${fb.url ?? "published " + fb.at}). Ask the seller before posting it again.`);
      }
      const photos = itemPhotos(folder);
      const { screenshot, notes } = await previewFacebook(l, photos, { signOff: cfg.signOff, location: cfg.location });
      previewed = { folder, print: fingerprint(l, photos) };
      if (fb?.status !== "published") markSite(folder, l, "facebook", "previewed");
      return { content: [text(`Draft ready, not published: "${l.title}" — €${l.price}.\n${notes.join("\n")}\nShow the seller this screenshot; call facebook_publish only if they approve.`), img(screenshot)] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "facebook_publish",
  {
    description: "Publish the draft that facebook_preview just filled in for this folder. Only after the seller has approved the screenshot.",
    inputSchema: { folder: z.string() },
  },
  async ({ folder: given }) => {
    try {
      const folder = ourFolder(given);
      if (previewed?.folder !== folder) {
        throw new Error("The draft on screen isn't this item (or there is none). Run facebook_preview for it first.");
      }
      const l = readListing(folder);
      if (fingerprint(l, itemPhotos(folder)) !== previewed.print) {
        throw new Error("The listing or its photos changed since the preview. Run facebook_preview again so the seller sees what will be posted.");
      }
      const url = await publishFacebook(l);
      previewed = null;
      markSite(folder, l, "facebook", "published", url);
      return { content: [text(`Published "${l.title}" on Facebook. Browser is now at ${url}`)] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "facebook_my_listings",
  { description: "The seller's Marketplace 'Selling' page, as text plus a screenshot, to check what is live or under review." },
  async () => {
    try {
      await needFacebook();
      const { text: t, screenshot } = await facebookMyListings();
      return { content: [text(t.slice(0, 4000)), img(screenshot)] };
    } catch (e) {
      return fail(e);
    }
  },
);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await closeAll();
    process.exit(0);
  });
}

await server.connect(new StdioServerTransport());
console.error("sell-from-photos running on stdio");

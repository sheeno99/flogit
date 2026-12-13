#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, isInside } from "./config.ts";
import { resolveWindow } from "./timewindow.ts";
import { findInWindow, findInFolder, copyToBatch, makeItems } from "./photos.ts";
import { CONDITIONS, parseListing, readListing, writeListing, fullDescription, fingerprint, mergeDetails, type Listing } from "./listing.ts";
import { getContext, closeAll, type Site } from "./browser.ts";
import { smoothLogin } from "./login.ts";
import { facebookAuth, previewFacebook, publishFacebook, facebookMyListings } from "./sites/facebook.ts";
import { searchComps } from "./sites/facebook-comps.ts";
import { advertsAuth, previewAdverts, publishAdverts } from "./sites/adverts.ts";
import { vintedAuth, previewVinted, publishVinted } from "./sites/vinted.ts";

const server = new McpServer({ name: "flogit", version: "0.1.0" });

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

/** Re-reads listing.json so a status written meanwhile (another site's publish, or save_listing) isn't lost. */
function markSite(folder: string, _l: Listing, site: string, status: "previewed" | "handed_over" | "published", url?: string) {
  const l = readListing(folder);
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
      adverts_category: z
        .string()
        .optional()
        .describe('Adverts.ie category path, names joined by " > " down to the most specific level, e.g. "Home & Garden > Furniture > Armchairs"'),
      vinted_category: z
        .string()
        .optional()
        .describe('Vinted catalogue path, names joined by " > " down to the last level, e.g. "Women > Clothing > Outerwear > Coats > Parkas"'),
      brand: z.string().optional(),
      adverts_details: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'Adverts.ie category dropdowns by label, values as Adverts words them, e.g. {"Memory": "8GB", "Processor": "AMD"}. Make uses the brand. ' +
            "adverts_preview lists any it left empty, with their options. Merged into the saved ones; \"\" removes one; a new adverts_category starts afresh.",
        ),
      vinted_details: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'Vinted category fields by label, values exactly as Vinted names its options, e.g. {"Model": "IdeaPad Flex 5", "Storage capacity": "256 GB", "RAM": "8 GB", "Charger included": "Included"}. ' +
            "vinted_preview lists the required ones it couldn't fill, with their options. Merged into the saved ones; \"\" removes one; a new vinted_category starts afresh.",
        ),
      size: z.string().optional().describe('As Vinted labels it, e.g. "M", "UK 10", "EU 38" (Vinted needs one for clothes and shoes)'),
      colours: z.array(z.string()).optional().describe("Vinted takes at most two, named as Vinted does, e.g. Black, Navy, Light blue"),
      parcel: z.string().optional().describe('Vinted parcel size as its form names it, e.g. "Small", "Medium", "10 kg"; leave out for Vinted\'s recommendation'),
    },
  },
  async ({ folder: given, facebook_category, adverts_category, vinted_category, adverts_details, vinted_details, ...fields }) => {
    try {
      const cfg = loadConfig();
      const folder = ourFolder(given);
      if (!itemPhotos(folder).length) throw new Error(`No photos in ${folder}.`);
      const old = fs.existsSync(path.join(folder, "listing.json")) ? readListing(folder) : undefined;
      const l = parseListing({
        ...fields,
        category: {
          ...old?.category,
          ...(facebook_category ? { facebook: facebook_category } : {}),
          ...(adverts_category ? { adverts: adverts_category } : {}),
          ...(vinted_category ? { vinted: vinted_category } : {}),
        },
        advertsDetails: mergeDetails(
          adverts_category && adverts_category !== old?.category.adverts ? undefined : old?.advertsDetails,
          adverts_details,
        ),
        vintedDetails: mergeDetails(vinted_category && vinted_category !== old?.category.vinted ? undefined : old?.vintedDetails, vinted_details),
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

/** Per site: the item whose draft is on screen, and exactly what was filled in, so publish can't post something else. */
const previewed: Partial<Record<Site, { folder: string; print: string }>> = {};

/** Publish only the item that site's preview showed, unchanged since. */
function checkPreviewed(site: Site, folder: string, l: Listing): void {
  const p = previewed[site];
  if (p?.folder !== folder) throw new Error(`The ${site} draft on screen isn't this item (or there is none). Run ${site}_preview for it first.`);
  if (fingerprint(l, itemPhotos(folder)) !== p.print) {
    throw new Error(`The listing or its photos changed since the preview. Run ${site}_preview again so the seller sees what will be posted.`);
  }
}

/** Refuse to post an item a second time unless the seller asked for that. */
function checkNotPublished(site: Site, l: Listing, again: boolean | undefined): void {
  const s = l.sites[site];
  if ((s?.status === "published" || s?.status === "handed_over") && !again) {
    const what =
      s.status === "handed_over"
        ? `was left on ${site}'s last step for the seller at ${s.at} and may be live; check the seller's ads there`
        : `is already on ${site} (${s.url ?? "published " + s.at})`;
    throw new Error(`"${l.title}" ${what}. Ask the seller before posting it again.`);
  }
}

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
      delete previewed.facebook;
      const folder = ourFolder(given);
      await needFacebook();
      const cfg = loadConfig();
      const l = readListing(folder);
      checkNotPublished("facebook", l, again);
      const photos = itemPhotos(folder);
      const { screenshot, notes } = await previewFacebook(l, photos, { signOff: cfg.signOff, location: cfg.location });
      previewed.facebook = { folder, print: fingerprint(l, photos) };
      if (l.sites.facebook?.status !== "published") markSite(folder, l, "facebook", "previewed");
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
      const l = readListing(folder);
      checkPreviewed("facebook", folder, l);
      const url = await publishFacebook(l);
      delete previewed.facebook;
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

server.registerTool(
  "adverts_login",
  {
    description:
      "Open the Adverts.ie browser window and sign in. Returns at once if already signed in. Otherwise the seller signs in on Adverts' own page " +
      "(the password is never seen by this tool); if it returns 'pending', call it again to keep waiting.",
  },
  async () => {
    try {
      const r = await smoothLogin(advertsAuth);
      return { content: [text(`${r.status}: ${r.message}`)] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "adverts_preview",
  {
    description:
      "Fill in the Adverts.ie 'Place ad' form for one saved item (it needs an Adverts category) and stop on Adverts' own preview page, " +
      "which says the ad has not been saved. Returns a screenshot: show it to the seller and publish only after they say yes. " +
      "If Adverts asks for a text-message code, the seller enters it in the window, then preview again.",
    inputSchema: {
      folder: z.string(),
      again: z.boolean().optional().describe("Set only if the seller wants an item that is already live on Adverts posted a second time"),
    },
  },
  async ({ folder: given, again }) => {
    try {
      delete previewed.adverts;
      const folder = ourFolder(given);
      if (!(await advertsAuth.isLoggedIn(await getContext("adverts")))) throw new Error("Not signed in to Adverts.ie. Call adverts_login first.");
      const cfg = loadConfig();
      const l = readListing(folder);
      checkNotPublished("adverts", l, again);
      const photos = itemPhotos(folder);
      const { screenshot, notes } = await previewAdverts(l, photos, { signOff: cfg.signOff, location: cfg.location, delivery: cfg.advertsDelivery });
      previewed.adverts = { folder, print: fingerprint(l, photos) };
      if (!l.sites.adverts || l.sites.adverts.status === "previewed") markSite(folder, l, "adverts", "previewed");
      return {
        content: [
          text(`Preview ready, not saved or published: "${l.title}" — €${l.price}.\n${notes.join("\n")}\nShow the seller this screenshot; call adverts_publish only if they approve.`),
          img(screenshot),
        ],
      };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "adverts_publish",
  {
    description:
      "Place the ad that adverts_preview just filled in for this folder, as a free Basic ad (€0). Only after the seller has approved the " +
      "preview. If the free option isn't clearly there, or anything could cost money, it stops on the ad-type page and hands over with a " +
      "screenshot instead (item marked 'handed_over', so it isn't posted twice by accident).",
    inputSchema: { folder: z.string() },
  },
  async ({ folder: given }) => {
    let clicked = false;
    try {
      const folder = ourFolder(given);
      const l = readListing(folder);
      checkPreviewed("adverts", folder, l);
      delete previewed.adverts; // one approval, one attempt: a retry needs a fresh preview
      // From the moment "Confirm and post" is clicked, treat the ad as possibly live, whatever happens next.
      const r = await publishAdverts(l, () => {
        clicked = true;
        markSite(folder, l, "adverts", "handed_over");
      });
      if (r.placed) {
        markSite(folder, l, "adverts", "published", r.url);
        const when = r.pending ? " Adverts says it is pending a quick check and will be live shortly." : "";
        return { content: [text(`Placed "${l.title}" on Adverts.ie as a free Basic ad: ${r.url}.${when}`), ...(r.screenshot.length ? [img(r.screenshot)] : [])] };
      }
      // The seller may finish it in the window, so treat it as possibly live from here on.
      markSite(folder, l, "adverts", "handed_over", r.url);
      const say = r.clicked
        ? `UNCONFIRMED, MAY BE LIVE: ${r.reason}. Ask the seller to check My ads on Adverts. Do NOT post this item again.`
        : `NOT placed: ${r.reason}. The Adverts window is left on the ad-type page. The seller can pick BASIC AD (€0) and post it ` +
          "there themselves; never choose a paid option or enter payment details for them.";
      return { content: [text(say), ...(r.screenshot.length ? [img(r.screenshot)] : [])] };
    } catch (e) {
      if (clicked) return fail(new Error(`UNCONFIRMED, MAY BE LIVE: "Confirm and post" was clicked, then: ${e instanceof Error ? e.message : e}\nAsk the seller to check My ads. Do NOT post this item again.`));
      return fail(e);
    }
  },
);

server.registerTool(
  "vinted_login",
  {
    description:
      "Open the Vinted browser window and sign in. Returns at once if already signed in. Otherwise the seller signs in on Vinted's own page " +
      "(the password is never seen by this tool), including any captcha; if it returns 'pending', call it again to keep waiting.",
  },
  async () => {
    try {
      const r = await smoothLogin(vintedAuth);
      return { content: [text(`${r.status}: ${r.message}`)] };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "vinted_preview",
  {
    description:
      "Fill in Vinted's new-listing form for one saved item (it needs a Vinted category, and a size for clothes and shoes) and stop before " +
      "'Upload'. Nothing is saved. Returns a screenshot and the values filled: show them to the seller and publish only after they say yes. " +
      "If Vinted shows a captcha, the seller completes it in the window, then preview again.",
    inputSchema: {
      folder: z.string(),
      again: z.boolean().optional().describe("Set only if the seller wants an item that is already live on Vinted posted a second time"),
    },
  },
  async ({ folder: given, again }) => {
    try {
      delete previewed.vinted;
      const folder = ourFolder(given);
      if (!(await vintedAuth.isLoggedIn(await getContext("vinted")))) throw new Error("Not signed in to Vinted. Call vinted_login first.");
      const cfg = loadConfig();
      const l = readListing(folder);
      checkNotPublished("vinted", l, again);
      const photos = itemPhotos(folder);
      const { screenshot, notes } = await previewVinted(l, photos, { signOff: cfg.signOff });
      previewed.vinted = { folder, print: fingerprint(l, photos) };
      if (!l.sites.vinted || l.sites.vinted.status === "previewed") markSite(folder, l, "vinted", "previewed");
      return {
        content: [
          text(`Form filled, not uploaded: "${l.title}" — €${l.price}.\n${notes.join("\n")}\nShow the seller this screenshot; call vinted_publish only if they approve.`),
          img(screenshot),
        ],
      };
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "vinted_publish",
  {
    description:
      "Upload the listing that vinted_preview just filled in for this folder. Only after the seller has approved the preview. Never buys " +
      "bumps or promotions. Reports success only once the new item's page shows the title; otherwise it says the item MAY be live.",
    inputSchema: { folder: z.string() },
  },
  async ({ folder: given }) => {
    let clicked = false;
    try {
      const folder = ourFolder(given);
      const l = readListing(folder);
      checkPreviewed("vinted", folder, l);
      delete previewed.vinted; // one approval, one attempt: a retry needs a fresh preview
      const r = await publishVinted(l, () => {
        markSite(folder, l, "vinted", "handed_over"); // if this write fails, nothing is clicked
        clicked = true;
      });
      if (r.placed) {
        markSite(folder, l, "vinted", "published", r.url);
        return { content: [text(`Listed "${l.title}" on Vinted: ${r.url}`), ...(r.screenshot.length ? [img(r.screenshot)] : [])] };
      }
      if (r.refused) {
        // Nothing new was created: put back what was recorded before the click (an earlier posting stays recorded).
        const prior = l.sites.vinted;
        markSite(folder, l, "vinted", prior?.status ?? "previewed", prior?.url);
        const say = `NOT posted: ${r.reason}. Nothing was listed. Save the missing fields (vinted_details) and preview again.`;
        return { content: [text(say), ...(r.screenshot.length ? [img(r.screenshot)] : [])], isError: true };
      }
      markSite(folder, l, "vinted", "handed_over", r.url);
      const say = `UNCONFIRMED, MAY BE LIVE: ${r.reason}. Ask the seller to check their Vinted wardrobe. Do NOT post this item again.`;
      return { content: [text(say), ...(r.screenshot.length ? [img(r.screenshot)] : [])] };
    } catch (e) {
      if (clicked) return fail(new Error(`UNCONFIRMED, MAY BE LIVE: "Upload" was clicked, then: ${e instanceof Error ? e.message : e}\nAsk the seller to check their Vinted wardrobe. Do NOT post this item again.`));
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
console.error("flogit running on stdio");

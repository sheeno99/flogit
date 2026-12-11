---
name: flogit
description: Turn the seller's phone photos into secondhand listings and post them to Facebook Marketplace and Adverts.ie. Use when they say things like "list what I photographed today", "sell the stuff in the last hour's photos", or "list the photos in this folder".
---

# Flogit: sell from photos

Photos → items → listings → seller approves → post. Nothing is published until the seller has seen the filled-in form and said yes.

## 1. Pick the photos
Call `pick_photos` with what the seller said:
- "today" → `today: true`; "the last hour" → `last_minutes: 60`; "since 2pm" → `since: "14:00"`; a date range → `since` + `until`.
- "this folder" → `folder`.
If nothing matches a time window, say so and mention iCloud may not have synced yet. If some photos `failed`, tell the seller which and why.

## 2. Group into items
Read the batch photos in order. People shoot each item as overview → details → label, so an item's photos are consecutive; a big `secondsAfterPrevious` usually starts a new item, but the images decide. Propose the grouping as a short list ("1. grey armchair: 001, 002, 003"), pick the clearest overview as each cover, and confirm with the seller. Then `make_items`.

## 3. Draft each listing
Look closely at each item's photos, zooming into labels for brand, model, size and material. For each item write:
- **Title**: what a buyer would search. Brand + item + key detail, e.g. "IKEA Poäng armchair, birch, beige cushion". No ALL CAPS, no emojis.
- **Description**: 2–5 short lines: what it is, size/dimensions if known, condition with honest flaws, anything included. Don't add the collection/postage line: it's added from the seller's settings.
- **Condition**: new (unused, tags/box), like_new, good (normal use), fair (visible wear).
- **Facebook category**: e.g. Furniture, Household, Electronics & computers, Clothing & accessories, Baby & kids, Toys & games, Sports & outdoors, Garden.
- **Adverts.ie category** (if posting there): the category path as Adverts shows it, names joined by " > ", down to the most specific level, e.g. "Home & Garden > Furniture > Armchairs", "Computers > Laptops and Netbooks > Laptops", "Baby & Nursery > Pushchairs & Prams". Top levels: Antiques & Collectables, Art & Crafts, Baby & Nursery, Books & Magazines, Business & Office, Clothes, Shoes & Accessories, Computers, Consoles & Games, Crazy Random Stuff, DIY & Renovation, DVD, CD & Movies, Electronics, Farming, Health & Beauty, Home & Garden, Jewellery & Watches, Mobile Phones & Accessories, Music Instruments & Equipment, Pets, Photography, Sports & Fitness, Tickets, Toys & Games, Wedding. If a name is wrong or too general, adverts_preview says which options exist at that level: fix the path with save_listing and preview again.
- **Price** in euro: suggest one. `facebook_price_check` gives reference prices; treat them as rough (search is fuzzy) and give the seller your reasoning.

Show all drafts together and let the seller change anything. Then `save_listing` for each.

## 4. Post to Facebook
`facebook_login` first (if it says pending, the seller is signing in: wait and call again). Then, one item at a time:
1. `facebook_preview` and show the seller the screenshot and any notes (e.g. location).
2. Only after they say yes for that item: `facebook_publish`.
Don't batch approvals unless the seller explicitly says "publish them all". If Facebook shows a captcha or a checkpoint, ask the seller to complete it in the window, then carry on. If Facebook redirects away from the form repeatedly, stop and suggest waiting 20–30 minutes.

## 5. Post to Adverts.ie
`adverts_login` first, as for Facebook. Then, one item at a time:
1. `adverts_preview`: it fills the form and stops on Adverts' own preview page ("Your ad has not been saved yet"). Show the seller the screenshot and notes.
2. Only after they say yes for that item: `adverts_publish`. It places the ad as a free **Basic ad (€0)** and returns the ad's link; Adverts may say it is pending a quick check before going live. If the free option isn't clearly there or anything could cost money, it stops on Adverts' ad-type page and says why: tell the seller, who can finish in the window. Never choose Priority, Premium, paid extras or payment details for them. If it says "UNCONFIRMED, MAY BE LIVE", ask the seller to check My ads on Adverts and never post that item again.
If Adverts asks for a text-message code, ask the seller to click "Send code" in the Adverts window and type the code there, then preview again. Never choose a paid option (featured ads, DoneDeal auto-listing) for the seller; they can add those on the site themselves.

If a site says an item is already live, ask the seller before passing `again: true`.

## Settings
If the tools are missing, the plugin hasn't been built: run `npm ci --ignore-scripts && npm run build` in the plugin folder.
Location, sign-off lines, folders and the Adverts delivery options (`advertsDelivery`: collection, delivery, post, arranged) live in `config.local.json` in the plugin folder (copy `config.example.json`). Item folders live in `itemsDir`, outside the repo.

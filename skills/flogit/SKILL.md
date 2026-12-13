---
name: flogit
description: Turn the seller's phone photos into secondhand listings and post them to Facebook Marketplace, Adverts.ie and Vinted. Use when they say things like "list what I photographed today", "sell the stuff in the last hour's photos", or "list the photos in this folder".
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
- **Adverts details** (`adverts_details`): some categories add their own dropdowns, e.g. Laptops has Make, Display Size, Memory, Hard disk capacity, Operating System and Processor. Give values as Adverts words them (`{"Memory": "8GB", "Hard disk capacity": "200GB - 500GB", "Operating System": "Other"}`); Make uses the brand. adverts_preview notes any it left empty with their options; Adverts refuses the form when a required one (such as Make) is empty.
- **Vinted** (if posting there; best for clothes, shoes, kids' things, small homeware):
  - **Category**: the catalogue path as Vinted shows it, names joined by " > ", down to the last level, e.g. "Women > Clothing > Outerwear > Coats > Parkas", "Home > Home accessories > Vases". Top levels: Women, Men, Kids, Home, Electronics, Books & Media, Hobbies & collectables, Sports, Fashion accessories. If a name is wrong or too general, vinted_preview lists the options at that level.
  - **Size** (clothes and shoes): exactly as Vinted labels it, e.g. "M", "UK 10", "EU 38", "One size". If it's wrong, vinted_preview lists the sizes on offer.
  - **Brand**: from the label. One Vinted doesn't know is entered as a custom brand; none means "List without brand".
  - **Colours**: at most two, named as Vinted does (Black, Grey, White, Cream, Beige, Navy, Light blue, Dark green, Khaki, Multi…).
  - **Details** (`vinted_details`): some categories add their own fields, e.g. Laptops has Model and Storage capacity (required), RAM, Charger included, and recommended Operating system, Processor, Screen size, Keyboard layout. Give values exactly as Vinted names its options (`{"Model": "IdeaPad Flex 5", "Storage capacity": "256 GB", "RAM": "8 GB", "Charger included": "Included", "Screen size": "14\"-15.9\" (35-39cm)"}`). vinted_preview stops with the options of any required field left empty, and notes the recommended ones it left empty.
  - **Parcel**: optional; Vinted's own size names for that category ("Small", "Medium", "Large", or "5 kg", "10 kg"…). Left out, Vinted's recommended size is used.
  - Condition maps to Vinted's: new → New with tags, like_new → Very good, good → Good, fair → Satisfactory.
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

## 6. Post to Vinted
`vinted_login` first, as for Facebook. Then, one item at a time:
1. `vinted_preview`: it fills Vinted's "Sell an item" form and stops before **Upload** (nothing is saved). Show the seller the screenshot and the filled values in the notes.
2. Only after they say yes for that item: `vinted_publish`. It clicks Upload once and returns the item's link once its page shows the title. If it says "UNCONFIRMED, MAY BE LIVE", ask the seller to check their wardrobe on Vinted and never post that item again.
Vinted's bot protection may show a captcha: ask the seller to complete it in the Vinted window, then try again. Never buy a Bump or any promotion for the seller; they can add one on the site themselves.

If a site says an item is already live, ask the seller before passing `again: true`.

## Settings
If the tools are missing, the plugin hasn't been built: run `npm ci --ignore-scripts && npm run build` in the plugin folder.
Location, sign-off lines, folders and the Adverts delivery options (`advertsDelivery`: collection, delivery, post, arranged) live in `config.local.json` in the plugin folder (copy `config.example.json`). Item folders live in `itemsDir`, outside the repo.

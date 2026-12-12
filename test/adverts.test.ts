import { test } from "node:test";
import assert from "node:assert/strict";
import { parseListing, advertsCategoryPath, advertsBrandNew, advertsPlace, sameLabel, advertsDetailValue, advertsFieldName, mergeDetails } from "../src/listing.ts";

const base = { title: "IKEA Poäng armchair", description: "Comfy.", price: 40, condition: "good" };

test("a listing can carry an Adverts category next to the Facebook one", () => {
  const l = parseListing({ ...base, category: { facebook: "Furniture", adverts: "Home & Garden > Furniture > Armchairs" } });
  assert.equal(l.category.adverts, "Home & Garden > Furniture > Armchairs");
});

test("splits an Adverts category path into the names to click", () => {
  assert.deepEqual(advertsCategoryPath("Home & Garden > Furniture > Armchairs"), ["Home & Garden", "Furniture", "Armchairs"]);
  assert.deepEqual(advertsCategoryPath(" Computers >  Desktops & Monitors "), ["Computers", "Desktops & Monitors"]);
  assert.deepEqual(advertsCategoryPath("Crazy Random Stuff"), ["Crazy Random Stuff"]);
});

test("rejects an empty Adverts category or an empty step", () => {
  assert.throws(() => advertsCategoryPath(""), /category/);
  assert.throws(() => advertsCategoryPath("Home & Garden > > Armchairs"), /category/);
});

test("only 'new' ticks Adverts' brand-new box (Adverts has no other condition field)", () => {
  assert.equal(advertsBrandNew("new"), true);
  assert.equal(advertsBrandNew("like_new"), false);
  assert.equal(advertsBrandNew("good"), false);
  assert.equal(advertsBrandNew("fair"), false);
});

test("reads area and county from the location setting", () => {
  assert.deepEqual(advertsPlace("Townsville, Dublin"), { area: "Townsville", county: "Dublin" });
  assert.deepEqual(advertsPlace("Townsville, Dublin 4"), { area: "Townsville", county: "Dublin" });
  assert.deepEqual(advertsPlace("Townsville, Co. Cork"), { area: "Townsville", county: "Cork" });
  assert.deepEqual(advertsPlace("Townsville, County Cork"), { area: "Townsville", county: "Cork" });
  assert.deepEqual(advertsPlace("Cork"), { area: undefined, county: "Cork" });
});

test("matches site labels regardless of case, dashes, spaces and & vs and", () => {
  assert.equal(sameLabel("Home & Garden", "home and garden"), true);
  assert.equal(sameLabel("Used – good", "Used - Good"), true);
  assert.equal(sameLabel("  Dining  Tables & Chairs", "Dining Tables & Chairs"), true);
  assert.equal(sameLabel("Furniture", "Office Furniture"), false);
});

test("location parsing tolerates 'Co.Cork' and a trailing 'Ireland'", () => {
  assert.deepEqual(advertsPlace("Townsville, Co.Cork"), { area: "Townsville", county: "Cork" });
  assert.deepEqual(advertsPlace("Townsville, Dublin, Ireland"), { area: "Townsville", county: "Dublin" });
});

import { pageShowsTitle } from "../src/listing.ts";

test("pageShowsTitle ignores case and spacing, and checks the first 40 characters", () => {
  assert.equal(pageShowsTitle("Ad: IKEA  Poäng armchair\n€40", "IKEA Poäng armchair"), true);
  assert.equal(pageShowsTitle("IKEA POÄNG ARMCHAIR", "IKEA Poäng armchair"), true);
  const long = "A very long title that the site may cut short somewhere after forty";
  assert.equal(pageShowsTitle(`x ${long.slice(0, 45)} y`, long), true);
  assert.equal(pageShowsTitle("Office chair", "Armchair, birch"), false);
});

test("a site can be marked handed_over (left on the site's last step for the seller to finish)", () => {
  const l = parseListing({ ...base, sites: { adverts: { status: "handed_over", at: "x" } } });
  assert.equal(l.sites.adverts.status, "handed_over");
  assert.throws(() => parseListing({ ...base, sites: { adverts: { status: "saved", at: "x" } } }));
});

import { freeAdTypeProblem } from "../src/listing.ts";

const freeState = { heading: "BASIC AD", price: "0", priority: "free", button: "Confirm and post", extrasTicked: [] as string[] };

test("the free Basic ad type passes the free-path guard", () => {
  assert.equal(freeAdTypeProblem(freeState), undefined);
  assert.equal(freeAdTypeProblem({ ...freeState, heading: "Basic Ad", button: "Confirm and Post" }), undefined);
  assert.equal(freeAdTypeProblem({ ...freeState, price: "€0" }), undefined);
  assert.equal(freeAdTypeProblem({ ...freeState, price: " 0.00 " }), undefined);
});

test("anything that could cost money stops the free path", () => {
  assert.match(freeAdTypeProblem({ ...freeState, price: "4" })!, /€4/);
  assert.match(freeAdTypeProblem({ ...freeState, price: "0.50" })!, /€0.50/);
  assert.match(freeAdTypeProblem({ ...freeState, price: "" })!, /price/);
  assert.match(freeAdTypeProblem({ ...freeState, heading: "PRIORITY AD" })!, /Basic/);
  assert.match(freeAdTypeProblem({ ...freeState, priority: "priority" })!, /free/);
  assert.match(freeAdTypeProblem({ ...freeState, button: "Next step: Payment method" })!, /payment/i);
  assert.match(freeAdTypeProblem({ ...freeState, extrasTicked: ["auto_bump"] })!, /auto_bump/);
});

import { advertsPlaced } from "../src/listing.ts";

test("recognises Adverts' 'ad placed' page and only that", () => {
  const ok = "Congratulations! You're done, your ad is now pending and will be live shortly.\nTEST - please ignore";
  const t = "TEST - please ignore";
  assert.deepEqual(advertsPlaced("https://www.adverts.ie/armchairs/test-please-ignore/12345678", ok, t), { pending: true });
  assert.deepEqual(advertsPlaced("https://www.adverts.ie/armchairs/x/12345678/", `You\u2019re done, your ad is now live. ${t}`, t), { pending: false });
  assert.equal(advertsPlaced("https://www.adverts.ie/sell/", ok, t), undefined);
  assert.equal(advertsPlaced("https://www.adverts.ie/armchairs/x/12345678", "Something went wrong", t), undefined);
  assert.equal(advertsPlaced("https://www.adverts.ie/armchairs/x/12345678", ok, "Grey sofa"), undefined, "must be this item's page");
});

test("a listing can carry Adverts' category-specific details", () => {
  const l = parseListing({ ...base, advertsDetails: { Memory: "8GB", "Display Size": '14" or more' } });
  assert.deepEqual(l.advertsDetails, { Memory: "8GB", "Display Size": '14" or more' });
});

test("finds the detail for an Adverts field by its label, ignoring the colon and case", () => {
  const d = { memory: "8GB", "Hard disk capacity": "200GB - 500GB" };
  assert.equal(advertsDetailValue("Memory:", d, undefined), "8GB");
  assert.equal(advertsDetailValue("Hard disk capacity:", d, undefined), "200GB - 500GB");
  assert.equal(advertsDetailValue("Processor:", d, undefined), undefined);
});

test("a Make field falls back to the brand, but an explicit Make wins", () => {
  assert.equal(advertsDetailValue("Make:", {}, "Lenovo"), "Lenovo");
  assert.equal(advertsDetailValue("Make:", undefined, "Lenovo"), "Lenovo");
  assert.equal(advertsDetailValue("Make:", { Make: "Other" }, "Lenovo"), "Other");
  assert.equal(advertsDetailValue("Memory:", {}, "Lenovo"), undefined);
});

test("Adverts field labels match with required markers or a trailing colon", () => {
  assert.equal(advertsFieldName("Make: *"), "Make");
  assert.equal(advertsFieldName("Make (required)"), "Make");
  assert.equal(advertsFieldName(" Memory: "), "Memory");
  assert.equal(advertsDetailValue("Make *", {}, "Lenovo"), "Lenovo");
  assert.equal(advertsDetailValue("Memory:*", { Memory: "8GB" }, undefined), "8GB");
});

test("new Adverts details merge into the saved ones, and an empty value removes one", () => {
  assert.deepEqual(mergeDetails({ Memory: "8GB", Make: "HP" }, { Make: "Other" }), { Memory: "8GB", Make: "Other" });
  assert.deepEqual(mergeDetails({ Memory: "8GB" }, { Memory: "" }), undefined);
  assert.deepEqual(mergeDetails(undefined, undefined), undefined);
  assert.deepEqual(mergeDetails({ Memory: "8GB" }, undefined), { Memory: "8GB" });
});

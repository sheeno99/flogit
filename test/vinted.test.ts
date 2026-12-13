import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseListing,
  vintedCategoryPath,
  vintedCondition,
  vintedColours,
  vintedParcelLabel,
  vintedItemId,
  vintedLoggedIn,
  vintedItemUrl,
  vintedItemIdFromUrl,
  vintedUploadReply,
  vintedFormProblems,
  vintedNewItem,
  vintedFieldName,
  vintedFieldRequired,
  vintedDetailValue,
  vintedRefused,
} from "../src/listing.ts";

const base = { title: "Zara wool coat", description: "Warm.", price: 25, condition: "good" };
const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;

test("a listing can carry a Vinted category and a parcel size", () => {
  const l = parseListing({ ...base, category: { vinted: "Women > Clothing > Coats" }, parcel: "Medium" });
  assert.equal(l.category.vinted, "Women > Clothing > Coats");
  assert.equal(l.parcel, "Medium");
});

test("splits a Vinted catalogue path into the names to click", () => {
  assert.deepEqual(vintedCategoryPath("Women > Clothing > Coats"), ["Women", "Clothing", "Coats"]);
  assert.throws(() => vintedCategoryPath("Women > > Coats"), /Vinted category/);
  assert.throws(() => vintedCategoryPath(""), /Vinted category/);
});

test("maps conditions to Vinted's labels", () => {
  assert.equal(vintedCondition("new"), "New with tags");
  assert.equal(vintedCondition("like_new"), "Very good");
  assert.equal(vintedCondition("good"), "Good");
  assert.equal(vintedCondition("fair"), "Satisfactory");
});

test("Vinted takes at most two colours", () => {
  assert.deepEqual(vintedColours(parseListing(base)), []);
  assert.deepEqual(vintedColours(parseListing({ ...base, colours: ["Black", "White"] })), ["Black", "White"]);
  assert.throws(() => vintedColours(parseListing({ ...base, colours: ["Black", "White", "Red"] })), /two colours/);
});

test("reads the parcel size name from Vinted's option text", () => {
  assert.equal(vintedParcelLabel("Recommended Medium For items that\u2019d fit in a shoebox. See sizing and compensation details"), "Medium");
  assert.equal(vintedParcelLabel("Small For items that\u2019d fit in a large envelope."), "Small");
  assert.equal(vintedParcelLabel("Large and heavy For items over 2kg that\u2019d fit in a moving box."), "Large and heavy");
  assert.equal(vintedParcelLabel("Recommended 5 kg For items that weigh about as much as a packed backpack."), "5 kg");
  assert.equal(vintedParcelLabel("Recommended\n10 kg\nFor items that weigh"), "10 kg");
});

test("finds the new item's id in Vinted's upload response", () => {
  assert.equal(vintedItemId({ item: { id: 7012345678, title: "x" } }), 7012345678);
  assert.equal(vintedItemId({ item: { id: "7012345678" } }), 7012345678);
  assert.equal(vintedItemId({ item: {} }), undefined);
  assert.equal(vintedItemId({ errors: [] }), undefined);
  assert.equal(vintedItemId(null), undefined);
});

test("signed in only when the access token belongs to a user, not an anonymous visitor", () => {
  assert.equal(vintedLoggedIn(jwt({ scope: "public", sid: "abc" })), false);
  assert.equal(vintedLoggedIn(jwt({ scope: "user", sub: "12345" })), true);
  assert.equal(vintedLoggedIn(jwt({ scope: "user", sub: "12345", exp: Date.now() / 1000 + 3600 })), true);
  assert.equal(vintedLoggedIn(jwt({ scope: "user", sub: "12345", exp: Date.now() / 1000 - 60 })), false);
  assert.equal(vintedLoggedIn(undefined), false);
  assert.equal(vintedLoggedIn("garbage"), false);
});

test("recognises a listed item's own page", () => {
  assert.equal(vintedItemUrl("https://www.vinted.ie/items/1234567890-zara-wool-coat"), true);
  assert.equal(vintedItemUrl("https://www.vinted.ie/items/1234567890-zara-wool-coat?referrer=x"), true);
  assert.equal(vintedItemUrl("https://www.vinted.ie/items/new"), false);
  assert.equal(vintedItemUrl("https://www.vinted.ie/items/1234567890/edit"), false);
  assert.equal(vintedItemUrl("https://evil.example/www.vinted.ie/items/1234567890-x"), false);
});

test("reads the item id from an item page link", () => {
  assert.equal(vintedItemIdFromUrl("https://www.vinted.ie/items/7012345678-test-please-ignore?x=1"), 7012345678);
  assert.equal(vintedItemIdFromUrl("https://www.vinted.ie/items/new"), undefined);
  assert.equal(vintedItemIdFromUrl("https://www.vinted.ie/member/123-me"), undefined);
});

test("only a successful POST to Vinted's item API counts as the upload reply", () => {
  assert.equal(vintedUploadReply("POST", 200, "https://www.vinted.ie/api/v2/item_upload/items"), true);
  // Seen live 2026-12-12: the upload goes to core.vinted.ie.
  assert.equal(vintedUploadReply("POST", 200, "https://core.vinted.ie/api/v2/item_upload/items"), true);
  assert.equal(vintedUploadReply("POST", 200, "https://core.vinted.ie.evil.example/api/v2/items"), false);
  assert.equal(vintedUploadReply("POST", 201, "https://www.vinted.ie/api/v2/items"), true);
  assert.equal(vintedUploadReply("POST", 422, "https://www.vinted.ie/api/v2/item_upload/items"), false);
  assert.equal(vintedUploadReply("GET", 200, "https://www.vinted.ie/api/v2/items"), false);
  assert.equal(vintedUploadReply("POST", 200, "https://www.vinted.ie/api/v2/items/123/favourite"), false);
  assert.equal(vintedUploadReply("POST", 200, "https://www.vinted.ie/api/v2/item_upload/drafts"), false);
  assert.equal(vintedUploadReply("POST", 200, "https://evil.example/api/v2/items"), false);
});

test("compares the form on screen with the listing", () => {
  const l = parseListing({ ...base, category: { vinted: "Women > Clothing > Outerwear > Coats > Parkas" }, brand: "Zara", size: "M", colours: ["Black", "Navy"] });
  const ok = { title: "Zara wool coat", price: "€25.00", category: "Parkas", condition: "Good", brand: "Zara", size: "M", color: "Black, Navy" };
  assert.deepEqual(vintedFormProblems(ok, l), []);
  assert.match(vintedFormProblems({ ...ok, title: "Other" }, l).join(), /title/);
  assert.match(vintedFormProblems({ ...ok, price: "€250.00" }, l).join(), /price/);
  assert.match(vintedFormProblems({ ...ok, category: "" }, l).join(), /category/);
  assert.match(vintedFormProblems({ ...ok, condition: "Very good" }, l).join(), /condition/);
  assert.match(vintedFormProblems({ ...ok, color: "White, Navy" }, l).join(), /colours/);
  assert.match(vintedFormProblems({ ...ok, size: "L" }, l).join(), /size/);
  assert.match(vintedFormProblems({ ...ok, brand: "Mango" }, l).join(), /brand/);
  // Fields the category doesn't have are absent (undefined), not wrong.
  const vase = parseListing({ ...base, title: "Vase", category: { vinted: "Home > Home accessories > Vases" } });
  assert.deepEqual(vintedFormProblems({ title: "Vase", price: "€25.00", category: "Vases", condition: "Good", brand: "List without brand", color: "White" }, vase), []);
  // Laptops have no colour field (seen live 2026-12-12): saved colours don't count against it.
  const laptop = parseListing({ ...base, title: "Laptop", brand: "Lenovo", colours: ["Grey"], category: { vinted: "Electronics > Computers & accessories > Laptops" } });
  assert.deepEqual(vintedFormProblems({ title: "Laptop", price: "€25.00", category: "Laptops", condition: "Good", brand: "Lenovo", color: undefined }, laptop), []);
});

test("finds the new item in the wardrobe: not there before the click, same title", () => {
  const before = [111, 222];
  const items = [
    { id: 333, title: "TEST - please ignore" },
    { id: 222, title: "TEST - please ignore" },
    { id: 111, title: "Other" },
  ];
  assert.equal(vintedNewItem(before, items, "TEST - please ignore"), 333);
  assert.equal(vintedNewItem([111, 222, 333], items, "TEST - please ignore"), undefined);
  assert.equal(vintedNewItem(before, [{ id: 444, title: "Something else" }], "TEST - please ignore"), undefined);
  // Two new ones with this title: can't tell which, so no answer.
  assert.equal(vintedNewItem([], [{ id: 1, title: "A coat" }, { id: 2, title: "A coat" }], "A coat"), undefined);
});

// Category-specific fields (seen live 2026-12-12 on Laptops: Model, Operating system (recommended), Storage capacity, RAM…).
test("Vinted detail fields: names, required or not, saved values", () => {
  assert.equal(vintedFieldName("Operating system (recommended)"), "Operating system");
  assert.equal(vintedFieldName(" Storage capacity "), "Storage capacity");
  assert.equal(vintedFieldRequired("Storage capacity"), true);
  assert.equal(vintedFieldRequired("Screen size (recommended)"), false);
  const d = { "storage capacity": "256 GB", RAM: "8 GB" };
  assert.equal(vintedDetailValue("Storage capacity", d), "256 GB");
  assert.equal(vintedDetailValue("Processor (recommended)", d), undefined);
  assert.equal(vintedDetailValue("RAM", undefined), undefined);
  assert.deepEqual(parseListing({ ...base, vintedDetails: d }).vintedDetails, d);
});

test("the form check compares Vinted detail fields that the listing sets", () => {
  const l = parseListing({ ...base, title: "Laptop", brand: "Lenovo", category: { vinted: "Electronics > Computers & accessories > Laptops" }, vintedDetails: { Model: "IdeaPad Flex 5", RAM: "8 GB" } });
  const ok = { title: "Laptop", price: "€25.00", category: "Laptops", condition: "Good", brand: "Lenovo", details: { Model: "IdeaPad Flex 5", RAM: "8 GB", "Screen size": "" } };
  assert.deepEqual(vintedFormProblems(ok, l), []);
  assert.match(vintedFormProblems({ ...ok, details: { Model: "IdeaPad 5", RAM: "8 GB" } }, l).join(), /Model is "IdeaPad 5"/);
  // A saved detail the category doesn't have isn't checked (the preview says so instead).
  assert.deepEqual(vintedFormProblems({ ...ok, details: { Model: "IdeaPad Flex 5" } }, l), []);
});

test("an Upload Vinted refused: still on the form, the upload request never sent, no new item of any title", () => {
  const form = "https://www.vinted.ie/items/new";
  const ok = { url: form, uploadSent: false, before: [1, 2], after: [{ id: 2, title: "x" }, { id: 1, title: "y" }] };
  assert.equal(vintedRefused(ok), true);
  assert.equal(vintedRefused({ ...ok, uploadSent: true }), false); // it may still be created
  assert.equal(vintedRefused({ ...ok, after: [{ id: 3, title: "Other title" }, ...ok.after] }), false); // a new id, whatever its title
  assert.equal(vintedRefused({ ...ok, before: undefined }), false); // the wardrobe couldn't be read before
  assert.equal(vintedRefused({ ...ok, after: undefined }), false); // nor after
  assert.equal(vintedRefused({ ...ok, url: "https://www.vinted.ie/member/123?promo_shown=true" }), false);
});

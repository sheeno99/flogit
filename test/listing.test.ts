import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseListing, fullDescription, facebookCondition, readListing, writeListing } from "../src/listing.ts";

const good = {
  title: "IKEA Poäng armchair, birch",
  description: "Comfy, no marks.",
  price: 40,
  condition: "good",
  category: { facebook: "Furniture" },
};

test("accepts a valid listing and defaults sites to empty", () => {
  const l = parseListing(good);
  assert.equal(l.price, 40);
  assert.deepEqual(l.sites, {});
});

test("rejects missing title, zero price and unknown condition", () => {
  assert.throws(() => parseListing({ ...good, title: "" }));
  assert.throws(() => parseListing({ ...good, price: 0 }));
  assert.throws(() => parseListing({ ...good, condition: "mint" }));
});

test("appends each sign-off line after a blank line", () => {
  const d = fullDescription(parseListing(good), ["Collection from Townsville.", "Can post."]);
  assert.equal(d, "Comfy, no marks.\n\nCollection from Townsville.\nCan post.");
});

test("does not repeat a sign-off already in the description", () => {
  const l = parseListing({ ...good, description: "Comfy.\n\nCollection from Townsville." });
  assert.equal(fullDescription(l, ["Collection from Townsville."]), "Comfy.\n\nCollection from Townsville.");
});

test("maps conditions to Facebook's labels", () => {
  assert.equal(facebookCondition("new"), "New");
  assert.equal(facebookCondition("like_new"), "Used - Like New");
  assert.equal(facebookCondition("good"), "Used - Good");
  assert.equal(facebookCondition("fair"), "Used - Fair");
});

test("round-trips listing.json in an item folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  writeListing(dir, parseListing(good));
  assert.equal(readListing(dir).title, good.title);
  assert.throws(() => readListing(path.join(dir, "missing")), /No listing\.json/);
});

import { fingerprint, pageShowsPrice } from "../src/listing.ts";

test("fingerprint changes when anything that gets posted changes, not when site state does", () => {
  const l = parseListing(good);
  const f = fingerprint(l, ["a.jpg", "b.jpg"]);
  assert.equal(f, fingerprint({ ...l, sites: { facebook: { status: "previewed", at: "x" } } }, ["a.jpg", "b.jpg"]));
  assert.notEqual(f, fingerprint({ ...l, description: "Changed." }, ["a.jpg", "b.jpg"]));
  assert.notEqual(f, fingerprint(l, ["b.jpg", "a.jpg"]));
});

test("pageShowsPrice matches the whole price, with or without a thousands comma", () => {
  assert.equal(pageShowsPrice("Price €20 · Listed", 20), true);
  assert.equal(pageShowsPrice("€120 · 2 photos", 20), false);
  assert.equal(pageShowsPrice("€200", 20), false);
  assert.equal(pageShowsPrice("€1,000", 1000), true);
  assert.equal(pageShowsPrice("€12.50", 12.5), true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";

test("loads config and expands ~ in folders", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sfp-")), "c.json");
  fs.writeFileSync(f, JSON.stringify({ location: "Townsville, County", signOff: ["Bye"], photosDir: "~/P", itemsDir: "~/I" }));
  const c = loadConfig(f);
  assert.equal(c.photosDir, path.join(os.homedir(), "P"));
  assert.equal(c.location, "Townsville, County");
});

test("explains what is missing", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sfp-")), "c.json");
  assert.throws(() => loadConfig(f), /config\.example\.json/);
  fs.writeFileSync(f, JSON.stringify({ signOff: [] }));
  assert.throws(() => loadConfig(f), /location/);
});

import { isInside } from "../src/config.ts";

test("isInside only accepts paths under the folder", () => {
  const base = path.join(os.tmpdir(), "items");
  assert.equal(isInside(path.join(base, "batch-1", "01-chair"), base), true);
  assert.equal(isInside(base, base), false);
  assert.equal(isInside(path.join(os.tmpdir(), "items-other"), base), false);
  assert.equal(isInside(path.join(base, "..", "x"), base), false);
});

test("Adverts delivery options default to collection and post, and reject unknown ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  const f = path.join(dir, "c.json");
  fs.writeFileSync(f, JSON.stringify({ location: "Townsville, County" }));
  assert.deepEqual(loadConfig(f).advertsDelivery, ["collection", "post"]);
  fs.writeFileSync(f, JSON.stringify({ location: "Townsville, County", advertsDelivery: ["collection"] }));
  assert.deepEqual(loadConfig(f).advertsDelivery, ["collection"]);
  fs.writeFileSync(f, JSON.stringify({ location: "Townsville, County", advertsDelivery: ["teleport"] }));
  assert.throws(() => loadConfig(f), /advertsDelivery/);
});

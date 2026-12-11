import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { selectInWindow, toJpeg, makeItems, copyToBatch } from "../src/photos.ts";

const at = (h: number, m: number) => new Date(2026, 11, 10, h, m, 0);

test("selectInWindow keeps photos inside the window, oldest first, with gaps", () => {
  const metas = [
    { path: "c.jpg", taken: at(14, 10), source: "exif" as const },
    { path: "old.jpg", taken: at(9, 0), source: "exif" as const },
    { path: "a.jpg", taken: at(14, 0), source: "exif" as const },
    { path: "b.jpg", taken: at(14, 1), source: "file" as const },
  ];
  const out = selectInWindow(metas, at(13, 0), at(15, 0));
  assert.deepEqual(out.map((p) => p.path), ["a.jpg", "b.jpg", "c.jpg"]);
  assert.deepEqual(out.map((p) => p.secondsAfterPrevious), [null, 60, 540]);
});

test("toJpeg auto-rotates, shrinks to 2048px and strips EXIF/GPS", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  const src = path.join(dir, "in.jpg");
  // 3000x1000 landscape pixels tagged orientation 6 (rotate 90), with an EXIF block that must not survive
  const plain = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: "#888" } }).jpeg().toBuffer();
  await sharp(plain).withMetadata({ orientation: 6 }).withExif({ IFD0: { Make: "TestCam" } }).jpeg().toFile(src);
  assert.equal((await sharp(src).metadata()).orientation, 6);
  const dest = path.join(dir, "out.jpg");
  await toJpeg(src, dest);
  const meta = await sharp(dest).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 683); // rotated to portrait, long side 2048
  assert.equal(meta.height, 2048);
  assert.equal(meta.exif, undefined);
});

test("makeItems moves photos into numbered item folders", () => {
  const batch = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  for (const f of ["p1.jpg", "p2.jpg", "p3.jpg"]) fs.writeFileSync(path.join(batch, f), f);
  const items = makeItems(batch, [
    { name: "Poäng chair!", photos: ["p2.jpg", "p1.jpg"] },
    { name: "Lamp", photos: [path.join(batch, "p3.jpg")] },
  ]);
  assert.deepEqual(items.map((i) => path.basename(i.folder)), ["01-poang-chair", "02-lamp"]);
  assert.deepEqual(fs.readdirSync(items[0].folder).sort(), ["01.jpg", "02.jpg"]);
  assert.equal(fs.readFileSync(path.join(items[0].folder, "01.jpg"), "utf8"), "p2.jpg"); // first = cover
});

test("makeItems refuses photos outside the batch or used twice, and moves nothing", () => {
  const batch = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  fs.writeFileSync(path.join(batch, "p1.jpg"), "x");
  assert.throws(() => makeItems(batch, [{ name: "a", photos: ["p1.jpg"] }, { name: "b", photos: ["p1.jpg"] }]), /more than one/);
  assert.throws(() => makeItems(batch, [{ name: "a", photos: ["nope.jpg"] }]), /not in this batch/);
  assert.deepEqual(fs.readdirSync(batch), ["p1.jpg"]);
});

test("copyToBatch converts what it can and reports the rest", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  const okSrc = path.join(dir, "ok.jpg");
  await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).jpeg().toFile(okSrc);
  const bad = path.join(dir, "bad.jpg");
  fs.writeFileSync(bad, "not an image");
  const when = new Date(2026, 11, 10, 12, 0, 0);
  const res = await copyToBatch(
    [
      { path: okSrc, taken: when, source: "file", secondsAfterPrevious: null },
      { path: bad, taken: when, source: "file", secondsAfterPrevious: 0 },
    ],
    path.join(dir, "items"),
    when,
  );
  assert.equal(res.photos.length, 1);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].original, bad);
});

test("makeItems treats names case-insensitively and refuses folders", () => {
  const batch = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  fs.writeFileSync(path.join(batch, "001-a.jpg"), "x");
  fs.mkdirSync(path.join(batch, "01-old"));
  assert.throws(() => makeItems(batch, [{ name: "a", photos: ["001-a.jpg", "001-A.JPG"] }]), /more than one/);
  assert.throws(() => makeItems(batch, [{ name: "a", photos: ["01-old"] }]), /not in this batch/);
});

test("makeItems puts everything back if a move fails partway", () => {
  const batch = fs.mkdtempSync(path.join(os.tmpdir(), "sfp-"));
  for (const f of ["p1.jpg", "p2.jpg"]) fs.writeFileSync(path.join(batch, f), f);
  const realRename = fs.renameSync;
  let calls = 0;
  (fs as any).renameSync = (a: string, b: string) => {
    if (++calls === 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return realRename(a, b);
  };
  try {
    assert.throws(() => makeItems(batch, [{ name: "a", photos: ["p1.jpg"] }, { name: "b", photos: ["p2.jpg"] }]), /busy/);
  } finally {
    (fs as any).renameSync = realRename;
  }
  assert.deepEqual(fs.readdirSync(batch).sort(), ["p1.jpg", "p2.jpg"]);
});

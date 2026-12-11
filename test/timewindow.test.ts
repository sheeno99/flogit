import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveWindow } from "../src/timewindow.ts";

const now = new Date(2026, 11, 10, 15, 30, 0); // 10 Dec 2026, 15:30 local

test("today runs from local midnight to now", () => {
  const w = resolveWindow({ today: true }, now);
  assert.deepEqual(w.from, new Date(2026, 11, 10, 0, 0, 0));
  assert.deepEqual(w.to, now);
});

test("lastMinutes counts back from now", () => {
  const w = resolveWindow({ lastMinutes: 60 }, now);
  assert.deepEqual(w.from, new Date(2026, 11, 10, 14, 30, 0));
  assert.deepEqual(w.to, now);
});

test("since accepts a bare time meaning today", () => {
  const w = resolveWindow({ since: "14:00" }, now);
  assert.deepEqual(w.from, new Date(2026, 11, 10, 14, 0, 0));
  assert.deepEqual(w.to, now);
});

test("since/until accept full dates", () => {
  const w = resolveWindow({ since: "2026-10-04T10:00:00", until: "2026-10-04T18:00:00" }, now);
  assert.deepEqual(w.from, new Date(2026, 9, 4, 10, 0, 0));
  assert.deepEqual(w.to, new Date(2026, 9, 4, 18, 0, 0));
});

test("rejects no window, two windows, bad input and reversed ranges", () => {
  assert.throws(() => resolveWindow({}, now), /one of/);
  assert.throws(() => resolveWindow({ today: true, lastMinutes: 5 }, now), /one of/);
  assert.throws(() => resolveWindow({ since: "yesterday-ish" }, now), /time/);
  assert.throws(() => resolveWindow({ lastMinutes: -5 }, now), /positive/);
  assert.throws(() => resolveWindow({ since: "16:00" }, now), /after/);
});

test("date-only since/until mean local start and end of that day", () => {
  const w = resolveWindow({ since: "2026-10-04", until: "2026-10-04" }, now);
  assert.deepEqual(w.from, new Date(2026, 9, 4, 0, 0, 0));
  assert.deepEqual(w.to, new Date(2026, 9, 4, 23, 59, 59, 999));
});

test("rejects impossible clock times", () => {
  assert.throws(() => resolveWindow({ since: "25:99" }, now), /time/);
});

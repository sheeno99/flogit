/** Which photos to pick, as the seller says it: "today", "the last hour", "since 2pm". */
export interface WindowSpec {
  today?: boolean;
  lastMinutes?: number;
  since?: string; // "14:00" (today) or an ISO date-time
  until?: string; // same formats; defaults to now
}

function parseTime(s: string, now: Date, endOfDay = false): Date {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (hm) {
    const [h, m] = [Number(hm[1]), Number(hm[2])];
    if (h > 23 || m > 59) throw new Error(`Not a time: "${s}".`);
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0);
  }
  // A bare date is a local day (new Date("2026-10-04") would be UTC midnight); as an end it means the whole day.
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (ymd) {
    const [y, mo, d] = [Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])];
    return endOfDay ? new Date(y, mo, d, 23, 59, 59, 999) : new Date(y, mo, d);
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a time: "${s}". Use "14:00" or "2026-10-04T14:00".`);
  return d;
}

export function resolveWindow(spec: WindowSpec, now = new Date()): { from: Date; to: Date } {
  const chosen = [spec.today, spec.lastMinutes !== undefined, spec.since !== undefined].filter(Boolean).length;
  if (chosen !== 1) throw new Error("Give exactly one of: today, lastMinutes, since.");

  let from: Date;
  if (spec.today) from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  else if (spec.lastMinutes !== undefined) {
    if (!(spec.lastMinutes > 0)) throw new Error("lastMinutes must be positive.");
    from = new Date(now.getTime() - spec.lastMinutes * 60_000);
  } else from = parseTime(spec.since!, now);

  const to = spec.until ? parseTime(spec.until, now, true) : now;
  if (from > to) throw new Error(`The start (${from.toLocaleString()}) is after the end (${to.toLocaleString()}).`);
  return { from, to };
}

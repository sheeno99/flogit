import fs from "node:fs";
import path from "node:path";
import exifr from "exifr";
import heicConvert from "heic-convert";
import sharp from "sharp";

const IMAGE = /\.(jpe?g|png|heic|heif|webp)$/i;
const MAX_PHOTOS = 150; // each pick downloads the originals from iCloud, so keep batches sane
const PREFILTER_MS = 36 * 3600_000;

export interface PhotoMeta {
  path: string;
  taken: Date;
  source: "exif" | "file";
}
export interface PickedPhoto extends PhotoMeta {
  secondsAfterPrevious: number | null;
}

/** Photos taken inside [from, to], oldest first, with the gap since the previous one (a big gap often means a new item). */
export function selectInWindow(metas: PhotoMeta[], from: Date, to: Date): PickedPhoto[] {
  const inside = metas.filter((m) => m.taken >= from && m.taken <= to).sort((a, b) => +a.taken - +b.taken);
  return inside.map((m, i) => ({
    ...m,
    secondsAfterPrevious: i === 0 ? null : Math.round((+m.taken - +inside[i - 1].taken) / 1000),
  }));
}

async function readMeta(p: string): Promise<PhotoMeta> {
  try {
    const e = await exifr.parse(p, ["DateTimeOriginal", "CreateDate"]);
    const d: unknown = e?.DateTimeOriginal ?? e?.CreateDate;
    if (d instanceof Date && !Number.isNaN(d.getTime())) return { path: p, taken: d, source: "exif" };
  } catch {
    /* fall back to the file date */
  }
  return { path: p, taken: fs.statSync(p).mtime, source: "file" };
}

function images(dir: string): string[] {
  if (!fs.existsSync(dir)) throw new Error(`Folder not found: ${dir}`);
  return fs.readdirSync(dir).filter((f) => IMAGE.test(f)).map((f) => path.join(dir, f));
}

function guardCount(n: number, what: string) {
  if (n > MAX_PHOTOS) throw new Error(`${n} photos match ${what}. That's more than ${MAX_PHOTOS}; narrow it down.`);
}

/**
 * Photos in `dir` taken inside the window. iCloud for Windows keeps most photos online-only and sets each
 * file's date to roughly when it was taken, so filter on that first: only the near matches get opened
 * (which downloads them), never the whole library.
 */
export async function findInWindow(dir: string, from: Date, to: Date): Promise<PickedPhoto[]> {
  const near = images(dir).filter((p) => {
    const m = +fs.statSync(p).mtime;
    return m >= +from - PREFILTER_MS && m <= +to + PREFILTER_MS;
  });
  guardCount(near.length, "around that time");
  const metas = [];
  for (const p of near) metas.push(await readMeta(p));
  return selectInWindow(metas, from, to);
}

/** Every photo in a folder the seller pointed at, oldest first. */
export async function findInFolder(dir: string): Promise<PickedPhoto[]> {
  const all = images(dir);
  guardCount(all.length, "in that folder");
  const metas = [];
  for (const p of all) metas.push(await readMeta(p));
  return selectInWindow(metas, new Date(0), new Date(8.64e15));
}

/** Upload-ready JPEG: upright, long side at most 2048px, and no EXIF (so no GPS location). */
export async function toJpeg(src: string, dest: string): Promise<void> {
  const input = /\.hei[cf]$/i.test(src)
    ? Buffer.from(await heicConvert({ buffer: fs.readFileSync(src), format: "JPEG", quality: 0.95 }))
    : src;
  await sharp(input)
    .rotate()
    .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toFile(dest);
}

/** iCloud keeps photos online-only; when it can't fetch one, Windows refuses the read. Say that plainly. */
function explain(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EIO")
    return "Windows refused to read it. It is probably online-only and iCloud couldn't download it: open iCloud for Windows and check it is signed in and syncing.";
  return e instanceof Error ? e.message : String(e);
}

const stamp = (d: Date) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-` +
  `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;

/** Copy picked photos into a new batch folder as JPEGs. The originals are only read, never changed. */
export async function copyToBatch(photos: PickedPhoto[], itemsDir: string, now = new Date()) {
  if (photos.length === 0) throw new Error("No photos matched, so no batch was made.");
  let batch = path.join(itemsDir, `batch-${stamp(now)}`);
  for (let n = 2; fs.existsSync(batch); n++) batch = path.join(itemsDir, `batch-${stamp(now)}-${n}`);
  fs.mkdirSync(batch, { recursive: true });
  const out = [];
  const failed: { original: string; reason: string }[] = [];
  for (const [i, p] of photos.entries()) {
    const name = `${String(i + 1).padStart(3, "0")}-${path.parse(p.path).name.replace(/[^\w-]/g, "")}.jpg`;
    const dest = path.join(batch, name);
    try {
      await toJpeg(p.path, dest);
      out.push({ file: name, path: dest, original: p.path, taken: p.taken.toISOString(), secondsAfterPrevious: p.secondsAfterPrevious });
    } catch (e) {
      failed.push({ original: p.path, reason: explain(e) });
    }
  }
  return { batch, photos: out, failed };
}

const slug = (s: string) =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item";

/** Move a batch's photos into one folder per item: 01-name/01.jpg, 02.jpg... The first photo is the cover. */
export function makeItems(batch: string, groups: { name: string; photos: string[] }[]) {
  const seen = new Set<string>();
  const plan = groups.map((g, gi) => {
    const folder = path.join(batch, `${String(gi + 1).padStart(2, "0")}-${slug(g.name)}`);
    if (fs.existsSync(folder)) throw new Error(`${folder} already exists.`);
    const files = g.photos.map((p) => {
      const abs = path.resolve(batch, p);
      const isPhoto = /\.jpe?g$/i.test(abs) && fs.existsSync(abs) && fs.statSync(abs).isFile();
      if (path.dirname(abs) !== path.resolve(batch) || !isPhoto) throw new Error(`${p} is not in this batch (${batch}).`);
      const key = abs.toLowerCase(); // Windows file names are case-insensitive
      if (seen.has(key)) throw new Error(`${path.basename(abs)} is in more than one item.`);
      seen.add(key);
      return abs;
    });
    if (!files.length) throw new Error(`Item "${g.name}" has no photos.`);
    return { name: g.name, folder, files };
  });
  // Move everything, or (if a file is locked partway, e.g. by Explorer or antivirus) put it all back.
  const moved: [string, string][] = [];
  const made: string[] = [];
  try {
    return plan.map(({ name, folder, files }) => {
      fs.mkdirSync(folder);
      made.push(folder);
      const photos = files.map((src, i) => {
        const dest = path.join(folder, `${String(i + 1).padStart(2, "0")}.jpg`);
        fs.renameSync(src, dest);
        moved.push([src, dest]);
        return dest;
      });
      return { name, folder, photos };
    });
  } catch (e) {
    for (const [src, dest] of moved.reverse()) fs.renameSync(dest, src);
    for (const dir of made) fs.rmdirSync(dir); // only folders made above, now empty again
    throw e;
  }
}

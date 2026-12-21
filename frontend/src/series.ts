/** Time-series bucketing.
 *
 * A quarter is ~92 daily points. Rendering one bar per day gives an unreadable
 * axis and a wall of hairlines, so long ranges roll up to weeks or months. The
 * backend always returns zero-filled days, so grouping here is exact — no
 * missing dates to interpolate. All arithmetic is on ISO strings (format.ts),
 * never the browser's local clock. */

import { addDays, dayMon, monYear, weekStart } from "./format";

export type Bucket = "day" | "week" | "month";

const DAY_MS = 86_400_000;

export function bucketFor(from: string, to: string): Bucket {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  if (days <= 31) return "day";
  if (days <= 120) return "week";
  return "month";
}

/** Monday-anchored weeks, matching the backend's WEEK_START. */
export function bucketKey(iso: string, bucket: Bucket): string {
  if (bucket === "day") return iso.slice(0, 10);
  if (bucket === "month") return `${iso.slice(0, 7)}-01`;
  return weekStart(iso);
}

/** Every bucket between `from` and `to`, so an empty column still shows. */
export function bucketKeys(from: string, to: string, bucket: Bucket): string[] {
  const keys: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const k = bucketKey(d, bucket);
    if (keys[keys.length - 1] !== k) keys.push(k);
  }
  return keys;
}

/** Sums `keys` across each bucket, keeping the bucket's first date as `date`. */
export function groupSeries<T extends { date: string }>(
  rows: T[],
  bucket: Bucket,
  keys: (keyof T)[]
): T[] {
  if (bucket === "day") return rows;
  const out = new Map<string, T>();
  for (const row of rows) {
    const key = bucketKey(row.date, bucket);
    const acc = out.get(key);
    if (!acc) {
      out.set(key, { ...row, date: key });
      continue;
    }
    for (const k of keys) {
      (acc[k] as number) = ((acc[k] as number) ?? 0) + ((row[k] as number) ?? 0);
    }
  }
  return [...out.values()];
}

export const bucketTick = (iso: string, bucket: Bucket): string =>
  bucket === "month" ? monYear(iso) : dayMon(iso);

export const bucketNoun = (b: Bucket) => b;

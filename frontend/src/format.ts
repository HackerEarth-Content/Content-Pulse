/* The one display vocabulary for dates, durations and numbers. Every screen
 * formats through here so the same value never renders two ways. Locale is
 * pinned (en-IN) instead of following the browser. */

export const LOCALE = "en-IN";
/** The team's timezone. "Today" and day boundaries mean this zone, not the
 * browser's. */
export const TEAM_TZ = "Asia/Kolkata";

const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  in_progress: "In Progress",
  blocked: "Blocked",
  closed: "Done",
};

export const statusLabel = (s: string) => STATUS_LABEL[s] ?? s;

/* ── numbers ──────────────────────────────────────────────────────────────── */

/** 12345 → "12,345". Null is "—", never 0. */
export const num = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n.toLocaleString(LOCALE);

/** A 0..1 fraction → "42%". `digits` keeps decimals for small shares. */
export const pct = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined
    ? "—"
    : `${(v * 100).toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;

/** A score or ratio with fixed decimals: 3.456 → "3.5". */
export const score = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined
    ? "—"
    : v.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Hours read badly past a day or two — switch units rather than print 412.5h. */
export function hours(h: number | null | undefined): string {
  if (h === null || h === undefined) return "—";
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${score(h)}h`;
  return `${score(h / 24)}d`;
}

/** Effort in minutes as people say it: 45m, 1h 30m, 2h, 1,240h. The one
 * effort formatter — null is "—", never "0m" (unlogged is not zero). Past
 * 100h the minutes stop mattering and are dropped. */
export function duration(m: number | null | undefined): string {
  if (m === null || m === undefined) return "—";
  const total = Math.round(m);
  if (total === 0) return "0m";
  const h = Math.floor(total / 60);
  const rest = total % 60;
  if (h >= 100) return `${Math.round(total / 60).toLocaleString(LOCALE)}h`;
  return h ? (rest ? `${h}h ${rest}m` : `${h}h`) : `${rest}m`;
}
/** @deprecated use duration() — kept so existing imports keep working. */
export const mins = duration;

/* ── dates ────────────────────────────────────────────────────────────────── */

/** Parse an API timestamp. The backend historically sent naive UTC (no `Z`),
 * which `new Date()` reads as *local* time — 5h30 off in IST. Anything without
 * an offset is treated as UTC. Bare dates (YYYY-MM-DD) are midnight UTC. */
export function parseApiDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const v = value.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(v)
    ? `${v}T00:00:00Z`
    : /([Zz]|[+-]\d\d:?\d\d)$/.test(v)
      ? v
      : `${v.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const isoInTz = (d: Date, tz = TEAM_TZ) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

let serverToday: { iso: string; stamp: string } | null = null;

/** Adopt the server's `team_today` (from /today). Used until the team-zone
 * calendar date moves on, so a tab left open past midnight doesn't stay
 * stuck on yesterday. */
export function setTeamToday(iso: string | null | undefined): void {
  serverToday = iso ? { iso, stamp: isoInTz(new Date()) } : null;
}

/** Today's date (ISO) in the team's timezone. */
export function teamToday(now: Date = new Date()): string {
  const local = isoInTz(now);
  return serverToday && serverToday.stamp === local ? serverToday.iso : local;
}

/** @deprecated alias of teamToday() — kept so existing imports keep working. */
export const today = () => teamToday();

/** ISO `2026-08-10` → `10/08/2026`, the format this team writes dates in.
 * Built from the string: `new Date("2026-08-10")` is UTC midnight and renders
 * as the 9th anywhere west of Greenwich. Display only. */
export function dmy(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** ISO date → "10 Aug". */
export function dayMon(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [, m, d] = iso.slice(0, 10).split("-");
  return m && d ? `${Number(d)} ${MONTHS[Number(m) - 1]}` : iso;
}

/** ISO date (or YYYY-MM) → "Aug 2026". */
export function monYear(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m] = iso.slice(0, 7).split("-");
  return y && m ? `${MONTHS[Number(m) - 1]} ${y}` : iso;
}

/** An API timestamp → "10/08/2026, 14:05" in the team's timezone. */
export function dmyTime(ts: string | null | undefined): string {
  const d = parseApiDate(ts);
  if (!d) return "—";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TEAM_TZ, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(d).map((p) => [p.type, p.value])
  );
  return `${parts.day}/${parts.month}/${parts.year}, ${parts.hour}:${parts.minute}`;
}

/** @deprecated use dayMon(). */
export const shortDate = (iso: string) => dayMon(iso);

/** What a date field should do with what the user typed. `changed` is false
 * when the parsed date equals what the field already holds — the caller must
 * not fire onChange then, because this runs on every blur. */
export function commitDate(
  raw: string,
  current: string,
  min?: string,
  max?: string
): { iso: string; changed: boolean; invalid: boolean } {
  if (!raw.trim()) {
    return { iso: "", changed: current !== "", invalid: false };
  }
  const iso = fromDmy(raw);
  if (!iso || (min && iso < min) || (max && iso > max)) {
    return { iso: current, changed: false, invalid: true };
  }
  return { iso, changed: iso !== current, invalid: false };
}

/** `10/08/2026` → `2026-08-10`, or null if it isn't a real date. Rejects
 * impossible days (31/02 is a typo, not 3 March). */
export function fromDmy(text: string): string | null {
  const m = text.trim().match(/^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})$/);
  if (!m) return null;
  const [, d, mo, y] = m.map(Number) as unknown as [string, number, number, number];
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const back = new Date(`${iso}T00:00:00Z`);
  return back.getUTCFullYear() === y && back.getUTCMonth() + 1 === mo && back.getUTCDate() === d
    ? iso
    : null;
}

/** Calendar arithmetic on ISO dates, done in UTC so DST never shifts a day. */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week containing `iso`. */
export function weekStart(iso: string): string {
  const dow = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((dow + 6) % 7));
}

/** "just now", "5m ago", "3h ago", "2d ago". Pass `now` (from useNow) so the
 * label ticks instead of freezing at render time. */
export function relativeTime(ts: string | null | undefined, now: number = Date.now()): string {
  const d = parseApiDate(ts);
  if (!d) return "never";
  const secs = (now - d.getTime()) / 1000;
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

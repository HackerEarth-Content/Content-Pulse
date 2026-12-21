/* One stroke icon set, drawn on a 24px grid at 1.7px — no emoji, no glyph
 * characters, no icon dependency. Decorative by default (aria-hidden); pass
 * `label` when the icon is the only content of a control. */

const PATHS = {
  close: "M6 6l12 12M18 6L6 18",
  check: "M4.5 12.5l5 5L19.5 7",
  edit: "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4",
  calendar: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z",
  sun: "M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4M12 8a4 4 0 100 8 4 4 0 000-8z",
  moon: "M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z",
  "chevron-left": "M15 6l-6 6 6 6",
  "chevron-right": "M9 6l6 6-6 6",
  "chevron-down": "M6 9l6 6 6-6",
  "chevron-up": "M6 15l6-6 6 6",
  "arrow-right": "M5 12h14M13 6l6 6-6 6",
  refresh: "M21 12a9 9 0 11-2.6-6.4M21 3v6h-6",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  upload: "M12 21V9M7 14l5-5 5 5M5 3h14",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
  warning: "M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z",
  info: "M12 16v-5M12 8h.01M12 3a9 9 0 100 18 9 9 0 000-18z",
  help: "M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01M12 3a9 9 0 100 18 9 9 0 000-18z",
  menu: "M4 6h16M4 12h16M4 18h16",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4",
  file: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5zM14 3v5h5",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  sparkle: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6z",
  history: "M3 12a9 9 0 103-6.7M3 4v5h5M12 7v5l3 2",
  filter: "M4 5h16l-6 8v6l-4-2v-4L4 5z",
  sort: "M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4",
  link: "M10 14a5 5 0 007 0l3-3a5 5 0 00-7-7l-1.5 1.5M14 10a5 5 0 00-7 0l-3 3a5 5 0 007 7l1.5-1.5",
  logout: "M15 4h4a1 1 0 011 1v14a1 1 0 01-1 1h-4M10 17l5-5-5-5M15 12H3",
  user: "M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 3a4 4 0 100 8 4 4 0 000-8z",
  users: "M16 20v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 3a4 4 0 100 8 4 4 0 000-8zM22 20v-2a4 4 0 00-3-3.9",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z",
  list: "M4 5h16M4 12h16M4 19h10",
  chart: "M3 3v18h18M7 15l4-5 3 3 5-7",
  trend: "M3 3v18h18M7 16l3-4 3 2 4-6",
  bars: "M4 20V14M10 20V10M16 20V6M4 20h16",
  streams: "M4 6h16M4 11h16M4 16h9",
  hexagon: "M12 2l8 4.5v11L12 22l-8-4.5v-11z",
  heart: "M12 21s-7-4.35-9.5-9A5.5 5.5 0 0112 6a5.5 5.5 0 019.5 6c-2.5 4.65-9.5 9-9.5 9z",
  board: "M3 10h18M7 3v4M17 3v4M5 6h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2zM7 14h2M11 14h2M15 14h2M7 17h2M11 17h2",
  tool: "M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z",
  settings:
    "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-2.9 1.2V21a2 2 0 11-4 0v-.1A1.7 1.7 0 004.6 19l-.1.1a2 2 0 11-2.8-2.8l.1-.1A1.7 1.7 0 003 13.4H3a2 2 0 110-4h.1A1.7 1.7 0 004.9 6.6L4.8 6.5A2 2 0 117.6 3.7l.1.1a1.7 1.7 0 001.9.3H9.7A1.7 1.7 0 0010.8 2.5V2a2 2 0 114 0v.1a1.7 1.7 0 001.1 1.6 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9v.1a1.7 1.7 0 001.6 1.1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1.1z",
  lock: "M6 11h12v10H6zM8 11V7a4 4 0 018 0v4",
} as const;

export type IconName = keyof typeof PATHS;

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

/** `<Icon name="close" />` — sized to 16px by default, inherits colour. With
 * `label`, it is announced (role=img); otherwise hidden from assistive tech,
 * so an icon-only button must carry its own aria-label. */
export function Icon({
  name,
  size = 16,
  label,
  className,
  strokeWidth = 1.7,
}: {
  name: IconName;
  size?: number;
  label?: string;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ""}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The kit's compass-rose eyebrow mark: a ring, a crosshair, and the N
 * pointer filled in `--mark` (orange on cream, lime on dark). */
export function CompassMark({ className = "eyebrow-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.5" />
      <circle cx="8" cy="8" r="3" />
      <path d="M8 0.5v3M8 12.5v3M0.5 8h3M12.5 8h3" />
      <path className="eyebrow-n" d="M8 3.2L9.3 8H6.7z" stroke="none" />
    </svg>
  );
}

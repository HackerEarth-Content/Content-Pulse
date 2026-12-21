# Design

Content Pulse follows the HackerEarth brand kit (Design System v1). The light
theme uses the kit exactly as published. The dark theme ("Ink") inverts it:
the kit's ink becomes the canvas and cream becomes the text. Tokens live in
`frontend/src/theme.css`. `npm run check` verifies every text/background pair
in both themes against WCAG AA.

## Colour

| Token | Light (kit) | Dark (Ink) | Use |
|---|---|---|---|
| `--bg` | cream #FBF9F3 | ink #020109 | page canvas |
| `--bg-card` | #FFFFFF | 3% cream over ink (opaque) | cards, dialogs |
| `--bg-sunken` | 4% navy tint | slightly lifted ink | table heads, wells |
| `--text` / `--text-muted` | #020109 / #545459 | #FBF9F3 / muted cream | copy |
| `--accent` / `--on-accent` | navy #13255D / cream | navy lifted 70% toward cream / ink | links, selection, focus, charts |
| `--cta` / `--cta-ink` | orange #FF5722 / black label | same | one primary action per view |
| `--lime` / `--lime-ink` | #C7F252 / ink | same | "new" highlights, at most two per page |
| `--mark` | orange | lime | eyebrow dot, login focal ring |
| `--state-{error,warning,success}` + `-bg`, `-ink` | kit state colours | darker `-bg`, lighter `-ink` | pills, banners, field errors |

Rules:
- Never put raw hex, `#fff`, `white` or `rgba()` in components. Use tokens.
- Coloured text on a tinted background always uses the `-ink` token.
- Cards are flat: a 1px `--line` border with no shadow. Only floating layers
  (menus, toasts, dialogs) use `--shadow-float`.
- Legacy names (`--surface*`, `--ink*`, `--accent-*`, `--status-*`, `--ord-*`,
  `--rating-*`, `--radius*`) are aliases kept so older CSS still works. New
  code should use the names in this table.

## Type

- Display: Bricolage Grotesque, weight 500, for h1–h4, stat values and
  gauges. h1 32/1.05 with -1px tracking, h2 24, h3 20.
- Body: Geist at 16px (14 for UI controls, 12 for small text).
- Eyebrows: JetBrains Mono at 11px, uppercase, 1.5px tracking, with an
  optional index ("01") and a `--mark` dot.
- Only weights 400, 500 and 600 are used. `<em>` inside a heading renders in
  orange as the kit's emphasis word, at most once per heading.

## Shape and space

Radii: tag 4, nav 6, input 8, CTA 10, stat 12, card 16, dialog 20, pill 100px.
Spacing runs from `--space-1` (4px) to `--space-16`. Layout breakpoints are 640,
1000 (the sidebar becomes a drawer) and 1280.

## Components (`frontend/src/components/ui.tsx`)

- **Button**: `primary` is the orange CTA with a black label; `secondary`
  is underlined text; `quiet` is for icon buttons. Supports `loading`,
  `icon` and `danger`. Icon-only buttons need an `aria-label`.
- **PageHeader / SectionHeading / Eyebrow**: the page title is h1 and section
  titles are h2. Do not skip heading levels.
- **Stat**: a tick on the top edge, a display value with a unit, a mono label
  and an optional dashed sub-line.
- **Card, Banner, EmptyState, Skeleton, StatusPill, KindPill, BarList.**
- **Dialog / ConfirmDialog / useConfirm**: built on native `<dialog>`, so
  focus is trapped and returned. A `dirty` dialog asks before discarding.
- **Tabs / Segmented**: full keyboard support. Pass `param` to store the
  selection in the URL.
- **DataTable**: sortable with `aria-sort`; rows can link to a detail page.
- **Field / Select / TextArea**: label, hint and error wiring, with
  `aria-invalid` set on error.
- **Icon**: a single stroke icon set. No emoji or Unicode glyphs in the UI.
- **Toast** (`useToast`), **SyncControl**, **ExportButton**.

## Data layer conventions

- `useApi(fetcher, deps, {key})`: pass a `key` for shared, cached data so
  other views can `invalidate(prefix)` or `mutate(key, fn)` it. Calls without
  a key keep private data. Data stays on screen while refetching (`stale`).
- `useMutation`: optimistic update, rollback on failure, an error toast with
  Retry, and a guard against double submits. Never wait for a 200 before the
  UI reacts unless the action is destructive.
- Create calls (`createPlan`, `createUpdate`) send an idempotency key, so a
  retry cannot create a duplicate.
- Errors reach users as `ApiError.message`, which is already friendly copy.
  `.detail` keeps the raw server text.
- Dates come from `format.ts`: `dmy`, `dayMon`, `dmyTime` (IST),
  `relativeTime`, `teamToday`. Numbers are formatted for en-IN.

## Charts (`frontend/src/charts.ts`)

Series use navy at 100%, 60% and 30% strength. State colours are only for
state, ordinal ramps only for ordered data, and `MUTED` for "other". Tooltips
use the card background with a float shadow, and axes use mono text. Respect
`useReducedMotion()`.

## Motion

Use the single easing `--ease-out` and short durations. Every animation is
switched off under `prefers-reduced-motion`.

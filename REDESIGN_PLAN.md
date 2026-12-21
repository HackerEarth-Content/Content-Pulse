# ContentPulse redesign plan — HackerEarth Design System v1

Source of truth: `~/references/Design_System_v1 (8).pdf`. The light theme follows the kit exactly. The dark theme ("Ink") is its inverse, built only from the kit's own tokens. This plan replaces the "Quiet Enterprise" system in `DESIGN.md`, which gets rewritten in P1.

Audit dates: 2026-12-21, two rounds, eight read-only audits:
- visual/tokens
- API request handling
- analytics pages
- duplicate tickets
- team pages
- tools pages
- app-wide behaviour
- backend behaviour

Every finding below was traced to code. High-severity claims were re-checked by hand. Nothing has been run in a browser or against production data yet.

**Decisions (approved 2026-12-21):** Ink dark theme · Jira label `cpulse-item-<id>` on created issues · "Admin" → "Settings" plus a grouped sidebar.

---

## Part A — Design system

### A1. Light theme: the kit, verbatim

| Role | Token | Value |
|---|---|---|
| Page | `--bg` | `#FBF9F3` cream |
| Cards, dialogs | `--bg-card` | `#FFFFFF` |
| Sunken / hover | `--bg-sunken` | `color-mix(in oklab, #13255D 4%, #FBF9F3)` |
| Text | `--text` | `#020109` |
| Secondary text | `--text-muted` | `#545459` |
| Hairline | `--line` | `color-mix(in oklab, #020109 10%, transparent)` |
| Accent (links, eyebrows, focus, selected nav, chart primary) | `--accent` | `#13255D` navy |
| Primary CTA | `--cta` | `#FF5722`, **label `#020109`** (white on this orange is 3.2:1 and fails AA; brand black is 6.6:1) |
| Highlight (max 2 per page) | `--lime` | `#C7F252` |
| States | `--state-{error,warning,success}` + `-bg` + `-ink` | `#DC2626/#FEE2E2`, `#F59E0B/#FEF3C7`, `#059669/#D1FAE5`. Text on a tint always uses `-ink` (a darkened mix that passes AA) |

### A2. Dark theme: "Ink" (approved)

| Role | Value | Source |
|---|---|---|
| `--bg` | `#020109` | the kit's `--bg-dark` |
| `--bg-card` | `rgba(255,255,255,.03)`, border `rgba(255,255,255,.08)` | the kit's "card on dark" |
| `--bg-sunken` | `rgba(255,255,255,.06)` | same family |
| `--text` | `#FBF9F3` cream | the inverse: the page colour becomes the ink |
| `--text-muted` | `#A5A5AD` | `--eyebrow-on-dark` |
| `--accent` | `color-mix(in oklab, #13255D 30%, #FBF9F3)` | the kit: navy doesn't read on near-black |
| Compass pointer / focal highlight | `--lime` | the kit: "on dark, lime takes over" |
| `--cta` | `#FF5722`, label `#020109` | unchanged |
| Stats | `#FFF`, unit `rgba(255,255,255,.45)` | `--stat-color` / `--stat-unit-color` |
| State tints | `color-mix(state 16%, transparent)` | |

Each theme block also sets its own `color-scheme` (`light` / `dark`). This fixes the invisible text in dropdowns and date pickers (see B-UI1). There is **one** block per theme; today the values are duplicated 4 times.

### A3. Type
- **Bricolage Grotesque** (`@fontsource-variable/bricolage-grotesque`): page/section titles and stat numbers, weight 500 only.
  - H1 32 / 1.05 / -1px
  - H2 24 / 1.1 / -0.6
  - H3 20 / 1.15
  - stat 32–40
- **Geist** (installed): UI 14px and reading text 16px; weights 400/500/600 only (today there are 8).
- **JetBrains Mono** (`@fontsource-variable/jetbrains-mono`, replaces geist-mono): eyebrows (11px uppercase, +1.5px tracking), ticket keys, chips, code.
- Headline emphasis: one phrase in orange on page H1s only, same weight, never bold or italic.

### A4. Shape, space, depth
- Radii: 4 tags · 6 nav items · 8 inputs/buttons · 10 CTA · 12 stat cards · 16 section cards · 20 dialogs · 100 pills.
- Spacing tokens `--space-1..16` (4–64px) replace 116 literal sizes and paddings.
- Hairline borders, no card shadows. Shadows only on floating layers (dialog, menu, toast).
- Contour motif only on the Login backdrop and the My Day empty state.

### A5. Charts
- Series identity = navy (cream in dark) at 100/60/30% opacity, labelled on the chart, with at most 3 series.
- Status = state colours only.
- Orange only for "act on this".
- `prefers-reduced-motion` turns off chart animation.

### A6. Shared primitives (`components/ui.tsx`)

| Primitive | Replaces / fixes |
|---|---|
| `Button` (primary orange, secondary text + underline, quiet icon) | The 3 button styles (`btn`, `section-action`, `pill-button`) |
| `Field`, `Select`, `TextArea`, `Form` (`<form onSubmit>`, so Enter submits) | Enter doing nothing in the Taxonomy, QuickLinks, EQR and StatusDialog forms |
| `Dialog` + `ConfirmDialog` | 9 hand-built `<dialog>`s and 8 native `confirm()` calls. Closes with `close()`, returns focus to the trigger, `aria-labelledby`, and asks before discarding unsaved input |
| `Tabs` / `Segmented` (URL-backed `?tab=`) | `.nav`, `.period-group`, `.month-strip` |
| `Toast` (success / undo / retry) | Six ad-hoc feedback styles. `Banner` stays only for persistent page state, with `role=alert/status` |
| `SyncControl` (idle / running + elapsed / done + when / failed + reason / declined + reason) | Five different sync UIs |
| `ExportButton` (busy + error toast) | Six fire-and-forget export buttons |
| `DataTable` (sortable header, pagination, empty state, links) | Unsorted and capped tables on Members, Leaderboard, Adherence, Customers, MemberDetail and Content Health |
| `Eyebrow`, `Stat`, `Icon` (SVG) | Emoji (🗓️ 🎉 📄) and ✕ ✓ ✎ ☾ glyphs |
| `PageHeader` (`<h1>`, period control slot, actions) | There are no real headings anywhere today. Section titles become `<h2>` |

---

## Part B — Every inconsistency found, grouped

Severity: **H** high · **M** medium · **L** low. Each row is assigned to a phase (§C).

### B-DATA. Data integrity and security (backend) — fix first

| ID | Problem the user sees | Root cause | Where | Fix | Sev | Phase |
|---|---|---|---|---|---|---|
| D1 | **Duplicate Jira tickets** | `push_item` checks for a key, creates the issue (seconds), then saves the key, with no claim on the row. The 5-min sweep, the admin retry and scheduled publish race it. `_send` retries `POST /issue` on 5xx. A timeout after Jira has created the issue leaves the row keyless, and the history sync then imports the orphan as a second row. | `integrations/jira.py:84-105,587-619,754`; `services/publish.py:72-83`; `scripts/backfill_jira.py:448` | Atomic claim `UPDATE … SET jira_state='creating' … RETURNING`; label `cpulse-item-<id>` + search-before-create; no POST retry on 5xx; the history sync attaches labelled issues to their item instead of inserting new rows; `idempotency_key` on `POST /entries/plans` and `/entries/updates`; tests | H | P0 |
| D2 | The Jira history sync **overwrites app-created tickets** about 10 min after saving: notes become the Jira title, customer is cleared, pipeline is reset, status can flip back | The refresh path runs `_apply` (every field) on every known key | `scripts/backfill_jira.py:323-341,449-460` | For app-created rows, refresh only the fields Jira owns (effort, external status, resolved, SLA) | H | P0 |
| D3 | Filing a plan on a day that already holds Jira-synced tickets **posts a transition and a comment to every one of those tickets** | `_dispatch` pushes all `entry.items`, not just the new ones | `services/entries.py:204-212`; `api/entries_routes.py:194-203` | Push only the item ids created by this request | H | P0 |
| D4 | The history sync double-inserts rows (effort double-counted) or fails with an IntegrityError | The scheduled job and the manual sync don't share a lock. There's no unique key on `jira_issue_key` | `core/scheduler.py:31-51`; `api/integrations_routes.py:162-207` | One `pg_advisory_xact_lock` for both; a partial unique index (`plan_item_id IS NULL`) | H | P0 |
| D5 | **Any signed-in member** can send the Slack digest (`dry_run` defaults to False), email plan reminders, retry every failed Jira write, and start Redash, content-issue and content-request syncs | Authenticated, but no `require_role` | `api/integrations_routes.py:69,82,102,139,210`; `content_health_routes.py:45`; `content_issue_routes.py:24` | `admin_only` on digest, reminders and retry; `leads_only` + lock on syncs; `dry_run` defaults to True | H | P0 |
| D6 | Quick Links accepts `javascript:` URLs, which run when a lead opens that member's board. A URL without a scheme opens as an in-app path | `url: str`, no validation | `schemas/quick_links.py:10,15`; `QuickLinks.tsx:143,199` | `AnyHttpUrl` on the server; add `https://` and reject other schemes on the client | H | P0 |
| D7 | The per-item Jira "Retry" says queued but does nothing for failed status or field syncs. It can create a ticket nobody opted into, on anyone's item | It always calls `push_item`. No `_owned` or `jira_wanted` check, and `pending` is never set | `api/entries_routes.py:225-229` | Ownership check; set `pending`; dispatch create / transition / fields like the sweep does | H | P0 |
| D8 | Content Requests shows only the newest ~100 requests | The pager loops on `startAt/total`, but `/search/jql` uses `nextPageToken` | `services/content_requests.py:84-103` | Copy the token loop from `content_issues.sync` | H | P0 |
| D9 | People on leave, and everyone on a holiday, get the "plan isn't in" email | The reminder query ignores leaves and holidays | `services/entries.py:559-576`; `core/scheduler.py:122-135` | Skip holidays and filter out people on leave | H | P0 |
| D10 | Content Health auto-sync effectively never runs | `IntervalTrigger(days=15)` restarts on every deploy | `core/scheduler.py:204` | `CronTrigger` on the 1st and 15th, 03:00 IST | H | P0 |
| D11 | Slack plan post can go out twice; event-review L2 or re-assign pings duplicate; re-assigning L1 resets a finished review | Check-then-post with no claim; `assign` always overwrites and notifies | `integrations/slack.py:328-332`; `services/event_review.py:358-374,411-463` | Claim `slack_reply_ts` atomically; `FOR UPDATE`; no-op on an unchanged assignee; notify in the background | M | P0 |
| D12 | Two people marking leave at the same moment: one person's leave disappears (holidays too) | Read-modify-write on a single JSONB row | `services/leaves.py:43-58`; `services/holidays.py:45-60` | `SELECT … FOR UPDATE` or `jsonb_set` | M | P0 |
| D13 | Some Jira creates or transitions randomly fail on `integration_settings` | The option cache does delete + insert + commit mid-push | `integrations/jira.py:185-216,248` | Upsert `ON CONFLICT`; no commits inside helpers | M | P0 |
| D14 | Redash and content-issue syncs can run twice in parallel. The second hits a unique violation and shows "error" | No lock or running state | `content_health_routes.py:45-66`; `content_issue_routes.py:24-29` | Advisory lock + `running` cursor + `{started:false, reason}` | M | P0 |
| D15 | Deleting a whole plan **raises** analytics counts | `plan_item_id ON DELETE SET NULL` turns mirror rows into "real" rows. Delete rules for an entry and an item also differ | `core/orm.py:311-313`; `api/entries_routes.py:291,309-321` | Delete mirrors with the plan; one delete rule | M | P0 |
| D16 | Issues deleted or re-typed in Jira stay in Content Issues / Requests counts forever | Upsert-only mirror | `services/content_issues.py:207-227`; `content_requests.py:117-124` | After a full run, delete keys that weren't seen | M | P0 |
| D17 | Slack-filed plans always create Jira tickets, and get a 409 where the web form would succeed | Intake reimplements `create_plan` | `api/intake_routes.py:84-148` | Reuse `services.entries.create_plan` + `mark_pending` | M | P0 |
| D18 | Weekly plan items can be filed to any past week or a non-Monday date | `week_start` is not validated | `schemas/weekly_plan.py:12`; `services/weekly_plan.py:132-145` | Require the current (or override) week | M | P0 |
| D19 | Skill rating "Clear" makes the whole "Save my scores" fail with a raw pydantic error | The client sends level 0; the server requires ≥1 | `SkillGraph.tsx:350-359,422`; `schemas/skills.py:40` | Level 0 deletes the rating | H | P0 |
| D20 | `/entries/{id}/jira-state` exposes other people's Jira errors; several GETs write to the DB | No ownership check; settings rows are seeded lazily | `api/entries_routes.py:208`; `services/weekly_plan.py:40`; `services/leaves.py:26` | Ownership check; seed the rows in a migration | L | P0 |

### B-STATE. Jira/sync state the user can't see

| ID | Problem | Root cause | Where | Fix | Sev | Phase |
|---|---|---|---|---|---|---|
| S1 | Jira topbar sync within 5 min spins for 60s and does nothing | `force` isn't passed to `_sync_history`, which re-checks the cooldown | `api/integrations_routes.py:171-228` | Pass `force` through | H | P0 |
| S2 | Sync failures and "already running" are never shown; status says "ok" while syncs fail | Errors stay in memory; the hook ignores `started:false` | `backfill_jira.py:520-534`; `useJiraSync.ts:47-80` | Write `running/error/last_error` to `SyncCursor`; one `useSync` hook; `SyncControl` | H | P2 |
| S3 | After a status change the UI says synced, then the transition fails silently | `pending` is never set for items that already have a key | `services/publish.py:44-46`; `entries_routes.py:254-263` | Set `pending` before queueing; UI polls | M | P0 |
| S4 | Failed field syncs never recover; every retry re-posts the notes as a comment; failed cancels have no state | The failed op isn't recorded | `integrations/jira.py:597,712-793` | Store `jira_op`; retry that op without a comment; `link_failed` state | M | P0 |
| S5 | Items that wanted a ticket while Jira was disabled are never retried | `JiraDisabled` → `none` | `jira.py:614` | A `deferred` state that the sweep picks up | L | P0 |
| S6 | Content issue / Redash buttons re-enable while the server is still syncing (a second click starts a second run); clicking before the status loads says "Synced just now" | Client give-up timer; a stale `before` | `useContentIssueSync.ts:241-288`; `useRedashSync.ts:147-193` | Server lock (D14) + resume from the `running` cursor | M | P2 |
| S7 | "Jira synced just now" stays on screen for hours | Relative time is only computed at render | `SyncButton.tsx:20` | Shared `useNow(60s)` | L | P2 |
| S8 | MCQ review and event import stuck on "reviewing/importing" forever after a deploy | In-process `BackgroundTasks`, no recovery | `services/mcq_reviewer.py:1358`; `event_review_import.py:384` | Startup sweep → `failed: interrupted, re-upload`; client stops after N min | H | P0 |
| S9 | Slack @mentions stop until restart after one lookup failure | A `None` result is cached forever | `integrations/slack.py:398-403` | Don't cache failures | L | P0 |

### B-TRUTH. The same number means different things on different pages

| ID | Problem | Root cause | Where | Fix | Sev | Phase |
|---|---|---|---|---|---|---|
| T1 | One person's "Effort" differs between Team Members and Leaderboard; every page splits "requests" differently | Each page hardcodes its own area list (Leaderboard and Overview drop `creation_and_review`, Requests differs, the WorkLog filter is missing one) | `Leaderboard.tsx:9-16`; `Overview.tsx:28,101-123`; `Requests.tsx:14`; `WorkLog.tsx:13-20` | Backend serves one area list with labels and request/internal flags; every page uses it | H | P4 |
| T2 | The Requests slice includes Assessments; drilling in shows smaller numbers | The front end merges assessment into requests; the backend excludes it | `Requests.tsx:31-40,152,173`; `services/analytics.py:77-84` | Same area taxonomy (T1) | H | P4 |
| T3 | "Open" = status `open` on Overview and Members, but open + in progress + blocked on Requests and MemberDetail | Per-page formulas | `Overview.tsx:82,308`; `Members.tsx:63`; `Requests.tsx:205`; `MemberDetail.tsx:217,305` | "Open" = not closed (server `active`); status `open` is labelled "Not started" | H | P4 |
| T4 | ✓ updated on Plan board and TodayStrip but "Never updated" on Members and Analytics; "% reported" differs between Analytics and MemberDetail | Two "reported" rules | `services/analytics.py:818-834,886-902`; `Analytics.tsx:72-78`; `MemberDetail.tsx:270` | One rule; show `report_rate` everywhere | H | P4 |
| T5 | A fake **"Unassigned" person** appears in Team Members, Plan board totals, Requests and the heatmap (only Leaderboard hides it) | The Jira import creates a placeholder member; only Leaderboard filters it, by name | `backfill_jira.py:82,239`; `Leaderboard.tsx:45` | `is_placeholder` flag, excluded server-side; shown as an "Unassigned" bucket | H | P4 |
| T6 | People on leave or holiday show ✗ on Plan board and count against "x/N"; TodayStrip still nags someone on leave | `plan_daily_status` ignores leave; `today_status` never exposes `on_leave` | `services/analytics.py:934-951`; `services/entries.py:478-538`; `TodayStrip.tsx:28-34` | `on_leave`/`holiday` flags → neutral "Leave", excluded from totals | M | P4 |
| T7 | The Overview plan count is inflated compared with adherence | Counts `source='jira'` backfill entries | `services/analytics.py:139-146` | Exclude `source='jira'` | M | P4 |
| T8 | Overdue / due-today changes with the period picker; "Due this week" double-counts today | Filtered by `entry_date` in range; the week bucket spans 8 days | `services/analytics.py:969-1010` | Point-in-time over all open items; week = tomorrow..+6 | M | P4 |
| T9 | Cycle-time copy differs between Overview and Insights (Overview's is stale) | Copy not updated | `Overview.tsx:226-240` | One subtitle; show "x of y measured" | M | P4 |
| T10 | "N customers" caps at 20; the top-3 share is understated; ranked by count but labelled by effort | `by_customer limit=20 order by count` | `api/analytics_routes.py:129`; `services/analytics.py:653` | Return totals; order by effort; `DataTable` with "show all" | M | P4 |
| T11 | The weekly-plan Slack "updated" count differs from the in-app completion | Two formulas | `integrations/slack.py:660-692`; `services/weekly_plan.py:186-210` | One shared `completion()` | L | P4 |

### B-TIME. Dates, timezones, formatting

| ID | Problem | Root cause | Where | Fix | Sev | Phase |
|---|---|---|---|---|---|---|
| Z1 | Content issues filed 00:00–05:30 IST land on the previous day/week (part of the week-bar mismatch) | Naive UTC stored, bucketed with IST bounds | `services/content_issues.py:142,262,278-286` | Store IST wall time / use `day_bounds_utc`; bucket in IST | M | P0 |
| Z2 | Imported Jira tickets and the throughput chart put early-morning IST work on the wrong day (throughput also breaks the `func.date` house rule) | `_naive().date()`; `func.date(changed_at)` | `backfill_jira.py:446`; `services/analytics.py:1018,1028` | `astimezone(TZ).date()`; IST grouping with range bounds | M | P0 |
| Z3 | EQR and other timestamps are shifted by 5h30 and shown as mm/dd on en-US browsers | `new Date(naiveUtc)` + default locale | `EventQuestionReview.tsx:84,88,130,365,504,598,1245` | Backend serializes with `Z`; shared `parseApiDate()` | M | P1 |
| Z4 | Three definitions of "today" (browser local, hardcoded IST in WeeklyPlan, server TZ) | No team-timezone helper | `format.ts:39`; `WeeklyPlan.tsx:24-26`; `ContentIssueAnalysis.tsx:53-73` | `/today` returns server `today` + `week_start`; one `teamToday()` | M | P1 |
| Z5 | Mixed date display: 13× `dmy()` vs 22× locale default; raw ISO in Work log Due, MemberDetail and ContentRequests | Ad-hoc | `series.ts:37-41`; `WorkLog.tsx:211`; `MemberDetail.tsx:361,384`; `ContentRequests.tsx:174` | Fixed vocabulary `dmy/dayMon/monYear`, locale `en-IN` | L | P1 |
| Z6 | 90 min shows as "1h 30m" in one place and "2h" just below it; mixed number locales; ad-hoc `toFixed` and `%` | Duplicate local formatters | `EffortDrilldown.tsx:15-16`; `StreamSplit.tsx`; `Donut.tsx`; `RankedBars.tsx`; `ContentHealth.tsx`; `SkillGraph.tsx` | One `duration()`, `num()`, `pct()`, `score()`; pinned locale | L | P1 |
| Z7 | SchedulePicker says "posts straight away" with no time; a past time shows "Held until…" but posts at once; the time is read as IST whatever the browser TZ | Separate state; `min` is only advisory; naive time | `SchedulePicker.tsx:73-94`; `services/publish.py:29` | Inline validation; send an offset-aware ISO time | L | P5 |
| Z8 | Clearing a DateField leaves it blank but the range doesn't change; an invalid date shows a red border with no reason | `""` is ignored; no message | `PeriodPicker.tsx:88,101`; `DateField.tsx:57-73` | Restore the old value; show a min/max hint | L | P2 |

### B-APP. Shell, auth, roles, routing, feedback

| ID | Problem | Root cause | Where | Fix | Sev | Phase |
|---|---|---|---|---|---|---|
| X1 | **When the session expires (12h)** every panel shows "Unauthorized", nothing redirects, and typed work is lost | No 401 handling anywhere | `api.ts:79-110`; `core/users.py:132,149` | Central 401 → "Session expired, sign in" overlay; drafts kept in sessionStorage; sliding session | H | P2 |
| X2 | Sign-in always lands on `/`; the deep link is lost | Hard-coded redirect | `core/users.py:144`; `Login.tsx:60` | Save `next` before OAuth and restore it after | M | P2 |
| X3 | A network error or 500 on `/users/me` shows the Login screen | Any error = signed out | `useAuth.ts:13` | Login only on 401, otherwise a retry state | M | P2 |
| X4 | OAuth cancel or state failure shows raw JSON | Only `not_allowed` is handled | `main.py:60-66`; `Login.tsx:37` | Redirect with `?authError=<code>` and map it to copy | M | P2 |
| X5 | A failed logout is swallowed (a reload signs you back in); other tabs stay signed in | `.catch(()=>undefined)` | `useAuth.ts:18` | Show the error; broadcast logout | L | P2 |
| X6 | The env super-admin (no member row) is locked out of Settings and Insights in the UI | `/users/me` returns only `member.role` | `deps.py:110-112`; `auth_routes.py:41-52`; `Shell.tsx:149-166` | `/users/me` returns an effective role + capabilities | H | P2 |
| X7 | `/admin` by URL renders the full editor to non-admins (saves 403); `/plan-board` shows a raw error; Taxonomy shows Add/Remove to everyone; Member names link to "No access" profiles; EQR managers can't see the bulk-assign/history controls the backend lets them use (EQR rules differ per action) | Nav-only gating, no route guards, roles checked inconsistently | `App.tsx:77-78`; `TaxonomyManager.tsx:53-95`; `Members.tsx:50`; `EventQuestionReview.tsx:537,769`; `utils_routes.py:212,284-304` | One **route manifest** (path, label, title, roles) drives the nav, guards, `<h1>` and `document.title`; capabilities come from `/me`; profile 404 vs 403 distinguished | M | P2 |
| X8 | **Kept-alive tabs ignore new links**: Overview → "View in work log" doesn't apply `status=open`; Plan board → a second person opens the wrong My Day | URL params are read only in the `useState` initializer | `WorkLog.tsx:50-53`; `MyDay.tsx:30-33`; `App.tsx:59` | The URL is the source of truth (`useSearchParams`) | H | P2 |
| X9 | Unsaved My Day / Weekly plan rows vanish after visiting 5 other tabs; no leave-page warning | Keep-alive LRU eviction | `App.tsx:62,93-101` | Dirty tabs are exempt from eviction; `beforeunload` guard | M | P3 |
| X10 | Tab switches keep the previous scroll position | No scroll restoration | `App.tsx:116-122` | Per-tab scroll memory; top for new routes | M | P2 |
| X11 | Global period picker shown on 9 pages that ignore it; CIA and CH have their own | Mounted unconditionally | `App.tsx:178,186`; `Shell.tsx:180` | Picker only on range-aware routes, via the manifest | M | P2 |
| X12 | Old numbers stay under a new period/member/filter with no cue (`/members/1`→`/members/2` shows member 1) | `loading` only on the first fetch | `useApi.ts:33-41` | `fetching` flag → dim + progress bar; clear on key change | H | P3 |
| X13 | Feedback in six styles; raw "Requires one of: admin." / "TypeError: Failed to fetch"; no Retry; banners not announced | Per-screen error state | `ui.tsx:81,102`; `useApi.ts:44`; `Admin.tsx:706` | Toast + friendly error map + Retry on `Async` + `role=alert` | M | P2 |
| X14 | 422 validation errors show "Unprocessable Entity"; IntegrityErrors are plain-text 500s; error shapes vary (dict/string/array) | Client checks object before array; no global handlers | `api.ts:96-105`; `main.py:60-66`; `content_health_routes.py:60` | Global handlers → `{code, detail, fields}`; `IntegrityError` → 409 | M | P0 |
| X15 | Exports: no busy state, fail silently | Fire-and-forget | `Overview.tsx:50`; `Analytics.tsx:48`; `MemberDetail.tsx:72`; `EventQuestionReview.tsx:759`; `ContentRequests.tsx:53`; `api.ts:118-127` | `ExportButton`; `download()` parses `detail` | M | P2 |
| X16 | A mistyped URL silently goes to Overview; every browser tab says "ContentPulse"; nav labels ≠ page headings (Team Members/Team, All tickets/Work log, Settings/Admin, Insights at /analytics) | Catch-all redirect; no titles; labels edited separately | `App.tsx:141`; `index.html:7`; `Shell.tsx:26-68` | 404 page; titles and labels from the manifest | L | P2 |
| X17 | First load downloads ~845 KB of JS, including recharts and every tool | No route splitting | `App.tsx:21-41` | `React.lazy` per route + Suspense skeletons; recharts vendor chunk | M | P2 |
| X18 | Below 1000px the sidebar becomes a wrapping strip of 15 links and the topbar wraps; 5 ad-hoc breakpoints | No drawer | `App.css:129-160` | Drawer nav + 3 breakpoint tokens; every page checked at 375px | M | P2 |
| X19 | No headings or skip link; unnamed dialogs; icon buttons and EQR controls unlabelled; weak focus ring on fields; recharts ignores reduced motion | — | `ui.tsx:18`; `QuickLinks.tsx:138`; `EventQuestionReview.tsx` (10 controls); `App.css:856` | `PageHeader`/h2; aria-labels; 2px focus ring; reduced-motion hook | M | P6 |
| X20 | Two `useTheme` instances (Login and App) can disagree | Separate state | `Login.tsx:7`; `App.tsx:148` | One provider | L | P1 |
| X21 | Contrast: warning/aqua/orange text on tints (≈1.8–3:1), selected leave day 2.6:1, white on dark-mode blue buttons | Raw hues used as text | `App.css:1846,2300-2344,2737,2785,2797` | `-ink` tokens; contrast script covers banners, button fills and both theme blocks | H | P1 |
| X22 | Emoji and glyph icons | — | `TodayStrip.tsx:44,106`; `MyDay.tsx:162,179`; `Admin.tsx:589`; `McqReviewer.tsx:156` + 15 ✕/✓/✎ | SVG `Icon` | L | P1 |

### B-FLOW. Page-level flows

**My Day / Weekly plan (P3)**
- **F1 H — saving waits and reloads everything.** Each save waits for the 200, then reloads 8–10 sets of data (`bumpDataVersion`). "Start the day" takes two round trips and the layout jumps. Jira state rows flicker, and the poll resets on every reload and has no cancel guard. *Fix:* render from the POST response; optimistic updates with rollback and a toast; scoped invalidation; one cancellable poll on `/jira-state`. See §C-P3.
- **F2 H — Weekly plan adding is slow and clumsy.** Click → type → wait → the item vanishes and reappears; Enter doesn't add; "Nothing planned" flashes. Items have no edit or delete. Achievement has a Save button on every row. The add window comes from the client clock. *Fix:*
  - an always-visible add input; Enter adds and keeps focus
  - inline edit and delete with undo (new PATCH `action` + `DELETE` endpoints)
  - status as a segmented control
  - achievement saves on blur
  - the server returns `can_add`/`can_review`
- **F3 M — leave and new-ticket edge cases.**
  - Leave unmark has no catch and can be double-clicked.
  - The leave calendar sends its adds and removals with `Promise.all`, so a partial failure leaves it half-saved.
  - The New ticket dialog has no idempotency key.

  *Fix:* `useMutation`; sequential saves; idempotency key.
- **F4 M — StatusDialog sets a due date nobody asked for.** Editing only the summary quietly sets the due date to today (`dueAt` defaults to `today()`, `StatusDialog.tsx:44,65,77`). *Fix:* send `due_at` only when the user changed it.

**Analytics pages (P4)**
- **F5 H — Content Issue Analysis.**
  - The week bar is 21+ scrolling pills; it becomes a `‹ This week ›` stepper with jump-to-week.
  - The status split is shown 3 times; the page becomes one headline sentence + 4 KPIs + 1 chart + tabs (By setter / Status detail).
  - The donut breaks the app's own 3-slice rule.
  - The setter list is unsorted, and the jargon needs a glossary.
- **F6 H — Content Health.** "Attempted" is shown 4 times (tile, donut, grid, drill-down), and the radar and gauge are noise. The page becomes:
  - a headline + 4 KPIs
  - ranked question types → a drill-down panel with a verdict summary, filter chips, and a sortable, paginated `DataTable`
  - plain-language headers ("Attempts per question", "Unused %", "Needs more questions")
- **F7 M — Overview.**
  - 7 tiles become 4.
  - The two "By task type" lists merge, with an hours/items toggle.
  - The duplicate cycle time is removed (T9).
  - The "Open work" duplicate is removed.
- **F8 M — Insights.**
  - Fetch per tab (8 calls fire on mount today) and keep `?tab=` in the URL.
  - Throughput uses a chronological, zero-filled chart instead of `RankedBars` sorted by value.
  - Customers per T10.
- **F9 M — MemberDetail.**
  - Render from `/profile` only: 9 requests become 2, and the duplicated stat row goes.
  - "Every task" silently stops at 100 rows; replace it with the paginated Work log table.
  - Dates go through `dmy`.
- **F10 L — Requests, Leaderboard, Members, heatmap.**
  - Requests keeps `?area=` in the URL.
  - Leaderboard names link to profiles.
  - Tables become sortable via `DataTable`.
  - Heatmap shows zero-filled columns.
  - Parent/Jira links render plain text when there's no URL, instead of `#`.
- **F11 L — Content Requests page.** It is orphaned (only reachable by typing the URL), its empty state is wrong when filters match nothing, and its sync has no catch. *Decision in P4:* fold it into Requests, or delete it.

**Work log (P5)**
- **F12 M — filters and paging don't stick.**
  - The page doesn't reset when the period changes, so page 5 shows "Nothing matches".
  - Filters are lost on reload.
  - "Clear filters" leaves the text inputs filled (they're uncontrolled).

  *Fix:* filters and page live in the URL, with controlled inputs.

**Tools (P5)**
- **F13 H — Event Question Review import.**
  - It is stuck on "Importing…" forever: confirm returns before the status changes. *Fix:* set `importing` in the route.
  - One failed poll freezes it on "Validating…". *Fix:* backoff retry.
  - Esc or Close loses the job, and Recent events doesn't refresh afterwards. *Fix:* keep the job id in the URL so it resumes; `onImported` reloads Recent events.
- **F14 M — Event Question Review grid.**
  - Every expand runs a live Redash query with no Retry. *Fix:* a cached snapshot + "Refresh from Redash".
  - There is no pagination or virtualization. *Fix:* virtualize above 200 rows.
  - Half-typed L1/L2 notes are lost on collapse or filter. *Fix:* per-row drafts.
  - Anyone can overwrite someone else's L1 verdict, and the last write wins. *Fix:* assignee/lead gate + `updated_at` precondition → 409.
  - Bulk actions hit rows the filter hides. *Fix:* act on selected ∩ visible.
  - Assign has no busy state. *Fix:* busy flag.
  - Filters are lost on reload. *Fix:* URL-backed filters.
  - First open of a new slug can 500 when two people open it at once. *Fix:* `ON CONFLICT DO NOTHING`.
- **F15 H — MCQ Reviewer.**
  - Orphaned jobs poll forever (S8).
  - One network blip stops progress for good. *Fix:* retry with a "reconnecting" note.
  - The progress bar shows 100% while reviewing. *Fix:* the backend reports reviewed/total.
  - The server has no size or type limit. *Fix:* check both server-side.
  - Errors show raw `str(e)`. *Fix:* friendly reasons.
  - The `.mcq-dropzone` CSS is missing; an undefined `--accent-violet` is used.
- **F16 M — Skill Graph.**
  - Switching category keeps a stale selected skill.
  - Unsaved ratings are lost on tab switch.
  - Other tabs show old numbers after save.
  - Save is enabled with no changes.

  *Fix:* lift the draft above the tab switch + dirty guard; invalidate after save.
- **F17 M — Taxonomy and Quick Links.**
  - Taxonomy categories are free text, so near-duplicates split groups. *Fix:* a combobox of existing categories + server-side normalisation.
  - Quick Links remove has no catch.
  - Both use `confirm()`.

**Settings (P5)**
- **F18 H — Settings is rebuilt as panels with a left sub-nav:**
  - **People:** rows + an edit Dialog. Removes the overflowing 7-column input table and the mix of instant saves and explicit Save.
  - **Calendar:** holidays + the weekly window.
  - **Taxonomy & lookups.**
  - **Integrations:** a card per service (Jira, Slack, Redash) with a status dot, last sync, Test / Sync (`SyncControl`), and a human-readable result. No raw `JSON.stringify`, and errors use the error tone.
  - Admin buttons lacking busy state (double-submit) all move to `useMutation`.

### B-PERF. Speed the user feels

| ID | Problem | Fix | Phase |
|---|---|---|---|
| P1 | One save → 8–10 GETs (global bump) | Keyed cache + scoped invalidation | P3 |
| P2 | Lookups (task types, members…) refetch on every mount | Stale-while-revalidate cache | P3 |
| P3 | MemberDetail 9 calls; Insights 8 calls on mount; profile runs ~14 sequential queries | Use `/profile` only; fetch per tab | P4 |
| P4 | The Jira sync slows over time: N+1 lookups by key without an index; loads all history every 10 min; `mark_missing` re-fetches all of Jira every 2h | Index `entry_items.jira_issue_key`; batch-load the fetched keys; deletions nightly | P0 |
| P5 | Event review waits on Redash inside a GET | Cached snapshot (F14) | P5 |
| P6 | 845 KB first load | Route splitting (X17) | P2 |

---

## Part C — Phases

Each phase ships independently on `dev`. Commits use the feat/enh/fix prefixes; schema changes go through Alembic autogenerate only.

| Phase | Scope | IDs | Size |
|---|---|---|---|
| **P0 — Data integrity & security (backend)** | Duplicate tickets, history-sync overwrite, plan-filing side effects, locks on every sync, role gates, URL validation, retry/state machine, reminders on leave, cron fix, Slack/leave/option-cache races, error contract, timezone storage, the Jira key index, stuck-job sweep, the skill-clear bug. Migrations: `creating`/`deferred` states, `jira_op`, partial unique index, `is_placeholder`, seeded settings rows. Tests for each race. | D1–D20, S1, S3–S5, S8–S9, X14, Z1–Z2, P4 | L |
| **P1 — Tokens, type, formatting** | `theme.css` rewrite (one block per theme, Ink dark, `color-scheme`, `-ink` text), fonts, chart palette, contrast script extended, emoji → icons, a single theme provider, `format.ts` vocabulary (`parseApiDate`, `teamToday`, `duration`, `num`, `pct`, `dmy`…), `DESIGN.md` rewritten | A1–A5, X20–X22, Z3–Z6 | M |
| **P2 — Primitives & shell** | All A6 primitives; route manifest (nav, guards, titles, `<h1>`, period picker only where it's used); 401 overlay + `next` redirect + capabilities from `/me`; URL-as-source-of-truth for page params; scroll restoration; 404 page; lazy routes; drawer nav; `SyncControl`, `ExportButton`, Toast, friendly errors | X1–X8, X10–X11, X13, X15–X18, S2, S6–S7, Z8 | L |
| **P3 — Data layer, My Day, Weekly plan** | Keyed cache, `mutate`/`useMutation`, scoped invalidation, `fetching` state, AbortController, keep data on error; rebuild My Day and Weekly plan; weekly-plan edit/delete endpoints; dirty-tab protection | F1–F4, X9, X12, P1–P2 | L |
| **P4 — One source of truth + analytics pages** | Backend area taxonomy, "open", "reported", leave/holiday flags, placeholder member, due-risk; then CIA, CH, Overview, Insights, MemberDetail, Members, Leaderboard, Requests, Plan board, Content Requests decision | T1–T11, F5–F11, P3 | L |
| **P5 — Settings & tools** | Settings panels + integration cards; Work log; Event Question Review; MCQ Reviewer; Skill Graph; Taxonomy; Quick Links; SchedulePicker | F12–F18, Z7, P5 | L |
| **P6 — QA pass** | Accessibility (axe), headings and labels, 375px/1280px on every route, light/dark with the OS theme set opposite, Lighthouse, reduced motion | X19 + regression | M |

**Verification for every phase:** `npm run build`, `npm run check`, backend pytest (with new race tests in P0), and a browser pass with screenshots of every touched route in both themes.

---

## Part D — Not covered / risks
- Nothing was confirmed against production data, so I don't know which duplicate-ticket cause happens most. P0 closes all of them.
- The scheduler is only safe with a single uvicorn process. `--workers` or a second replica would duplicate every cron Slack post and email. P0 adds advisory locks to syncs, but the cron jobs themselves still assume one process.
- Not deep-read: `mcq_reviewer` LLM internals, the export services' totals compared with the on-screen numbers, skills/taxonomy services.
- P4 changes metric definitions, so some numbers will **change visibly** for users ("open", "reported", effort per person). Announce this when P4 ships.

---

## Part E — API contracts used by the implementation (backend ⇄ frontend)

Fixed before work is split so backend and frontend can be built in parallel.

| Contract | Shape |
|---|---|
| Error body (every non-2xx) | `{"detail": {"code": str, "detail": str, "fields"?: {field: msg}}}`. 422 → `code:"validation"`; IntegrityError → 409 `code:"conflict"`; unhandled → 500 `code:"internal"` |
| Sync start (`POST` Jira / Redash / content-issues / content-requests sync) | `{"started": bool, "reason"?: "running" \| "cooldown" \| str}` |
| `GET /api/meta/sync-status` | rows `{key, last_synced_at, last_status: "ok"\|"running"\|"error"\|null, last_error, started_at}` (`started_at` = new column on `sync_cursors`) |
| `GET /api/users/me` | adds `effective_role: "admin"\|"manager"\|"member"` and `is_superadmin: bool` (super-admins resolve to `admin`) |
| `GET /api/meta/areas` | `[{key, label, is_request: bool}]` — the single area taxonomy (from `AREA_LABELS`) |
| `GET /api/today` | adds `team_today` (ISO date in team TZ), `week_start` (Monday ISO); `you.on_leave: bool`, `holiday: str\|null` |
| `GET /api/analytics/plan-daily-status` | each person/day cell adds `on_leave: bool`, `holiday: bool` |
| Members lists / rosters | exclude `Member.is_placeholder` (new column); placeholder effort surfaces as area/bucket `"Unassigned"` only |
| `POST /api/entries/plans`, `/api/entries/updates` | accept optional `idempotency_key: str`; a repeat returns the original entry with 200 |
| `jira_state` values | `none, pending, creating, ok, failed, deferred` |
| Weekly plan | `GET /api/weekly-plan/window` → `{week_start, can_add, can_review}`; `PATCH /api/weekly-plan/items/{id}` also accepts `action`; `DELETE /api/weekly-plan/items/{id}` → 204 |
| Skill ratings | `level: 0` in `PUT/POST` ratings deletes that rating |
| Datetimes | timestamps that are UTC are serialized with a `Z`/offset; frontend `parseApiDate()` treats an offset-less value as UTC |
| MCQ job | adds `reviewed_count` (rows reviewed so far) next to `row_count` |

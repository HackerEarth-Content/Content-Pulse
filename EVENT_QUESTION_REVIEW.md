# Event Question Review — plan

A Utils tool: paste an event URL → pull that event's library questions from Redash (query
`5671`) → show which of those library questions (by `Setter Template ID`) have already been
reviewed and which haven't → let a setter (L1) review the unreviewed ones and optionally hand
off to an L2 → everything after column H of the reference sheet (`intern-backend-test-7`) lives
in our DB, never in a spreadsheet again.

Reference: `~/Downloads/Copy of Egnyte - Assessment review.xlsx`, sheet `intern-backend-test-7`,
columns A–H (Redash-sourced, read-only) / I–O (review state) / P–U (L1/L2 workflow).

---

## 1. Source-of-truth split

**Revised during implementation** — everything is stored in Postgres now, not just I–U. Redash
query `5671` (param `Event Slug`, text type) is still the *authoritative source* for a library
question's own content (`QuestionType, Problem ID, Title, Level, Tags, Score, Description`, plus
`Company/Section/Workspace/Created_By/Added_By/Library Type/Created_At`) — every fetch re-reads it
and overwrites the cached copy in `question_reviews` — but that copy is persisted, not discarded.
This means: a write endpoint (submit/assign/claim/...) can answer with full rows without a round
trip back to Redash, the app survives a Redash/VPN outage for already-synced questions, and the
column-A–H data is genuinely queryable in the DB (e.g. for the History view) rather than living
only inside a single request/response cycle. All of it is still keyed by `setter_template_id` — a
review, and now the cached content too, is a property of the library question, not of any one
event that happened to pull it in. That's also why "Last reviewed slug" exists: it's provenance,
not identity.

**Further revised** — a slug, once fetched, never hits Redash again. `EventReviewSync` (one row
per `event_slug`, storing the `setter_template_ids` Redash returned for it) is checked first on
every GET; a hit serves entirely from `question_reviews`, a miss does the Redash fetch + upsert
+ writes the sync row. No TTL or refresh path in v1 — an event's question set is treated as fixed
once synced, trading staleness risk for the time/query savings this was built for (measured:
~12.6s → ~0.01s on a repeat fetch in this session). A "force refresh" escape hatch is a natural
follow-up if that trade-off ever bites (e.g. a setter adds questions to an event after it was
first reviewed here) — not built now since nobody's asked for it yet.

## 2. URL → event slug extraction

Three known URL shapes from HE surfaces, two distinct patterns:

| URL | Slug |
|---|---|
| `https://app.hackerearth.com/recruiter/calix-iit-ism-dhanbad-test/questions/` | `calix-iit-ism-dhanbad-test` |
| `https://www.hackerearth.com/challenges/test/mumbai-global-technology-intern-test/` | `mumbai-global-technology-intern-test` |
| `https://www.hackerearth.com/challenges/test/russell-investments-2026-id-research-internship-assessments/` | `russell-investments-2026-id-research-internship-assessments` |

Rule: split the path, take the segment immediately after `recruiter/` or after
`challenges/test/`. Regex: `/(?:recruiter|challenges/test)/([a-z0-9-]+)/?`. Anything after the
slug (`/questions/`, `/dashboard/`, `/leaderboard/`, nothing at all) is ignored — the slug is a
fixed-position segment, not the last one.

**Fallback:** if the pasted text doesn't match either shape, don't hard-fail — let the user paste
the raw slug directly instead (a second, plain input, not a blocking error state). Redash can't
tell us "invalid slug" vs "valid slug, zero library questions" (it just returns 0 rows either
way), so the empty-result screen must say "no library questions found for this event" rather than
imply an error.

## 3. Data model

### `question_reviews` — current state, one row per `setter_template_id`
Per §1's revision, this table also carries the full cached Redash content now (`question_type`,
`problem_id`, `title`, `level`, `tags`, `score`, `description`, `company`, `section`, `workspace`,
`created_by`, `added_by`, `library_type`, `content_created_at`, `synced_at`) — refreshed on every
GET. The review-state fields below are unchanged from the original design.
- `setter_template_id` PK (int)
- `last_reviewed_status`: enum `not_reviewed` (default) / `no_issue_found` / `fixed` / `removed` —
  the one substantive verdict field. `found_issues` and a separate "reviewed this time" flag were
  dropped: both are fully implied by this enum (`fixed`/`removed` ⇒ issues were found,
  `no_issue_found` ⇒ they weren't; a row only reaches this table once it's genuinely been
  reviewed), so keeping them as separate fields was redundant and — worse — gave the UI a
  plausible-looking default state ("reviewed ✓, no issue found") a reviewer could submit without
  ever looking at the question. **No field in this model may have a meaningful default** the UI
  pre-selects; every verdict is an explicit, un-preselected choice.
- `last_reviewed_at`, `last_reviewed_slug`, `last_reviewed_by` (FK `members.id`)
- `metadata` JSONB, default `{}` — open-ended, future use
- `l1_reviewer_id` (FK `members.id`, nullable until claimed)
- `l1_status`: enum `not_started` (default) / `in_progress` / `done`
- `l1_comments`
- `l2_reviewer_id` (FK `members.id`, nullable — optional)
- `l2_status`: enum `not_requested` (default) / `pending` / `in_progress` / `done`
- `l2_comments`
- `created_at`, `updated_at`

Any member in the `members` table can be picked as L1 or L2 — no role gating (confirmed).
Reviewer picker is a search over existing `Member` rows (name/email), not a raw pasted Slack ID —
`Member.slack_user_id` already exists and is what the Slack mention helper
(`integrations/slack.py:_mention`) needs to actually ping someone.

### State machine (this is the part the first draft skipped)

**L1** — `not_started → in_progress → done`
- `not_started → in_progress`: **"Start review"** (optional) — claims the row (`l1_reviewer_id` =
  acting user), shown to everyone else as "being reviewed by <name>" so two people don't
  duplicate the same review. Purely a claim signal; nothing else changes.
- `not_started|in_progress → done`: submitting the verdict form (a required, un-preselected
  radio choice — no issue / fixed + summary / removed + reason) marks L1 `done` in the same
  action. Claiming first is optional, not a mandatory gate — a reviewer who finishes a question in
  one sitting can go straight from `not_started` to `done`.
- `done → done` (**edit**): a reviewed row's own L1 slot always shows an **"Edit review"** action
  for its own reviewer, re-opening the same verdict form pre-filled — a submitted verdict was
  never a dead end.

**L2** — `not_requested → pending → in_progress → done`
- `not_requested → pending`: **"Request L2 review"**, available two ways — inline as an optional
  checkbox + member-picker on the *same* L1 submit form (the common case: L1 already knows at
  review time they want a second pair of eyes), or added later from an already-reviewed row (the
  fallback: L1 decides afterward, or anyone revisits a stale review). Both write the same state;
  neither is the only path.
- `pending → in_progress`: the assigned L2 clicks **"Start review"** on their own row — same claim
  semantics as L1.
- `in_progress → done`: **"Mark L2 review done"**, with its own comment field — L2's sign-off is
  independent of L1's comments, both stay visible.
- `done → pending` (**reassign**): **"Reassign L2"** always shows a confirmation first — it
  discards a completed sign-off, so it's never a silent overwrite.

A **"My assigned reviews"** filter surfaces every row where the current user is the pending/
in-progress L1 or L2, so a reviewer doesn't have to scan the full reviewed list to find their own
queue — this became necessary specifically because L2 status now has real state to check on.

### `question_review_events` — append-only history (drives "recently validated, by whom")
One row per submitted review action, so `question_reviews` can hold only the *latest* snapshot
while this table answers "how many reviewed in the last N days, by whom" without JSONB digging.
- `id` PK, `setter_template_id` FK, `event_slug`, `reviewer_level` (`l1`/`l2`), `reviewed_by` FK
- `reviewed_this_time` bool, `found_issues` bool, `status` (same enum as above)
- `issue_summary` (required when `status='fixed'`), `removal_reason` (required when
  `status='removed'`)
- `created_at`

### Reused, not rebuilt
- **`AuditLog`** (existing table) carries L1→L2 *assignment* events —
  `entity_type='question_review'`, `entity_id=setter_template_id`,
  `action='l2_assigned'`/`l1_status_changed'`/etc., `payload` = who/what. Pure who/when/what-
  changed facts with no reporting need beyond an audit trail don't need a second bespoke table.
- **`Member`** — no new reviewer/user table.
- **`integrations/redash.py`** — no client changes; already generic enough for query `5671`
  (confirmed working with the `Event Slug` param in the prior turn).
- **`integrations/slack.py`** — reuse `_mention()` + the channel-post helper for the L2-assignment
  message, no new Slack plumbing.

### "Removed from library" — logged here, not automated
Marking a question `removed` **does not** call out to the real library/Redash to delete or
deactivate it (v1). It's a log entry from this app's end only — a durable record that someone
flagged it for removal, with the reason captured (`removal_reason`), surfaced wherever the
content/setter team already looks for actionable items (e.g. a "removed — pending library
cleanup" list). Actually removing it from the library stays a manual, out-of-band action.

### Staleness disclaimer (non-blocking, highlighted — not a flag)
If `last_reviewed_at` is more than **3 months (90 days)** old, show an inline highlighted callout
on that row/card:

> Reviewed on `<date>` (`<N>` months ago) — GTG, but recommend a re-review only if major platform
> changes or changes to this question type have shipped since.

This is deliberately **not** a status pill/flag (no red/amber chip, no "needs attention" state) —
it's an informational callout sitting alongside the existing "reviewed" status, so it never gets
confused with something actually broken. Threshold (90 days) is a plain constant, not
configurable in v1 — add a setting only if the 3-month number turns out to need tuning per
question type.

## 4. API surface (shape only)

- `POST /api/utils/event-review/resolve` — body: raw pasted text (URL or slug) → `{event_slug}`,
  or `422` with a hint to paste the slug directly if unparseable.
- `GET /api/utils/event-review/{slug}` — runs Redash 5671, joins `question_reviews`, returns:
  ```
  {
    event_slug,
    needs_review: [ {setter_template_id, question_type, problem_id, title, level, tags, score, description} ],
    reviewed: [ {...same + last_reviewed_status, last_reviewed_at, last_reviewed_slug,
                 last_reviewed_by, stale: bool, l1: {...}, l2: {...}} ],
    summary: {needs_review_count, reviewed_count,
              recently_reviewed: [{setter_template_id, by, at}]}
  }
  ```
- `POST /api/utils/event-review/{id}/claim` — body: `{level: "l1"|"l2"}` → sets that level's
  status to `in_progress` and reviewer to the acting user. Optional step, callable from
  `not_started`/`not_requested`-adjacent `pending` states only.
- `POST /api/utils/event-review/{slug}/submit` — body: list of
  `{setter_template_id, status, issue_summary?, removal_reason?, comments?, request_l2?:
  {l2_member_id, message}}` (bulk — one call updates every selected row in one submit, not
  per-row merges; `status` has no default and is required per row). Sets `l1_status='done'`
  for every row in the batch; `request_l2` is optional and, when present, also sets
  `l2_status='pending'` + posts the Slack notification in the same call.
- `POST /api/utils/event-review/{id}/request-l2` — same as `request_l2` above, but standalone —
  the fallback path for adding an L2 reviewer after the fact rather than at submit time.
- `POST /api/utils/event-review/{id}/l2-submit` — body: `{comments}` → sets `l2_status='done'`,
  independent of and never overwriting `l1_comments`.
- `POST /api/utils/event-review/{id}/reassign-l2` — body: `{l2_member_id, message}` → always
  requires the caller to have confirmed in the UI first (discards `l2_comments`), resets
  `l2_status` to `pending`.

## 5. User flow

1. Utils tab → new card, same shape as MCQ Reviewer.
2. Paste an event URL (or slug) → resolve → fetch.
3. **Needs review** list: bulk-selectable rows (checkbox), each with "reviewed this time" /
   "found issues" toggles and a status dropdown (Fixed + summary / No issue found / Removed +
   reason popup). Submit applies to every selected row in one call.
4. **Already reviewed** list: last status, last reviewed at/by/slug, the staleness callout when
   applicable, and the L1/L2 block.
5. L1 (the acting reviewer, attributed via the logged-in user → their `Member` row) can assign an
   L2 by searching the members list; on assign, a Slack message goes to `SLACK_CHANNEL`:
   `"<@L1> assigned <@L2> for L2 review of N question(s) from <slug>."`
6. L2 opens the same tool, sees their assigned items, reviews through the identical bulk UI,
   writes their own `l2_review_status`/comments and history rows.

## 6. Edge cases

1. **Zero Redash rows** → "no library questions found for this event", not an error (Redash can't
   distinguish a bad slug from a real-but-empty one).
2. **Redash flaky/VPN-only** → same retry/timeout posture as the rest of `integrations/redash.py`;
   surface "Redash unreachable, try again" rather than a raw 500.
3. **Duplicate `setter_template_id` within one event's result** (reused across sections) →
   dedupe before display; review is per-template, not per-Problem-ID copy.
4. **Bulk verdict submit with no row pre-selected default** → the verdict radio starts with
   nothing chosen; submit is disabled (with an inline "N rows still need a verdict" note) until
   every selected row has an explicit choice, and `fixed`/`removed` additionally require their
   summary/reason text before submit unlocks.
5. **Two people both try to review the same row at once** → "Start review" claims it
   (`l1_reviewer_id` set, row shows "being reviewed by <name>" to everyone else); this is a soft
   signal, not a hard lock — no DB-level locking in v1, just visibility so duplicate effort is a
   choice, not an accident.
6. **L1 assigning themselves as L2** → allowed (L2 is optional and nobody said otherwise), but
   worth a soft confirm in the UI ("assign to yourself?") since it's an unusual case.
7. **Re-assigning L2 after L2 already marked `done`** → always confirms first (destructive:
   discards `l2_comments`), then resets `l2_status` to `pending`.
8. **Concurrent submits on the same `setter_template_id`** → last-write-wins on `question_reviews`
   is acceptable since `question_review_events` keeps full history regardless; no locking in v1.
9. **"Removed"** → DB-only log + reason capture, no automated library mutation (see §3). If a
   question already marked `removed` shows up again in a later Redash pull for another event, the
   row displays a mismatch callout ("marked removed on `<date>` — still present in the live
   library") rather than silently treating it as unreviewed or silently hiding the discrepancy.
10. **Staleness (3+ months)** → highlighted callout, explicitly not a flag/blocker (see §3).
11. **Migration** → new tables/enums via `alembic revision --autogenerate`, never hand-written.
12. **Correcting a submitted verdict** → the reviewer who submitted it gets an "Edit review"
    action on their own row (re-opens the same form, pre-filled) instead of no path back.
13. **Finding your own queue** → a "My assigned reviews" filter (rows where you're the pending/
    in-progress L1 or L2) so a reviewer isn't scanning the whole list by eye once L2 has real
    state to track.
14. **Scale past a handful of rows** → a real event can return 50+ library questions; both lists
    need a text/tag/question-type filter, not just a flat scroll — the sample mock used 14 rows
    and didn't surface this until tested against a real event size.

## 7. Out of scope (v1)

- Automated library mutation on "removed" (log only).
- Configurable staleness threshold (hardcoded 90 days).
- Expiry/re-review forcing — staleness is informational only, never forces a re-review.

## 8. Revision 2 — assignment, admin controls, export, history, notifications

Second round of feedback, after the L1/L2 state-machine mock. Supersedes the "anyone in
`members`" line from §7 above — see item 1.

### 1. Admin-gated bulk actions + L2 assignment
Bulk verdict submission and any reviewer-assignment action (L1 or L2) require `Member.role ==
"admin"` (reuses the existing `ADMINS`/`require_role` dependency in `core/deps.py` — no new
permission system). A non-admin can still review a *single* question end to end (claim it,
submit a verdict) — the gate is specifically on bulk actions and on assigning *other people's*
work, not on doing your own. This reverses the earlier "no role gating" call in §7/§3 — assignment
power is now admin-only.

### 2. Jira-style assignment, not just a self-claim
"Start review" (a self-only claim) is replaced by a real **assignee** field, separate from status
— exactly Jira's Assignee vs. Status split:
- `l1_assignee_id` (nullable FK `members.id`) — who the row is assigned to, independent of
  whether they've started.
- `l1_status` unchanged (`not_started` / `in_progress` / `done`), but `not_started` now splits
  presentationally into *unassigned* (`l1_assignee_id` null) and *assigned, not started yet*
  (`l1_assignee_id` set) — same underlying status, different UI treatment (an avatar chip vs. an
  empty "Unassigned" slot).
- **"Assign to me"** — one-click self-assign, available to anyone (not admin-gated — assigning
  yourself isn't assigning someone else's time).
- **Bulk assign** (admin-only, per item 1) — select multiple needs-review rows → "Assign to…" →
  pick one member → every selected row gets that `l1_assignee_id` in one call. Mirrors a Jira
  bulk-edit "Assign to" action, and directly answers the earlier complaint about the L1→L2 handoff
  needing too many round trips: a lead can now triage a whole batch to the right person in one
  action instead of opening each row.
- L2 gets the identical assignee/status split (`l2_assignee_id` alongside `l2_status`), so
  "Request L2 review" and "bulk assign L2" are the same mechanism as L1's, not a separate concept.

### 3. Export (mandatory)
`GET /api/utils/event-review/{slug}/export.xlsx` (and `.csv`), reusing the existing
`services/export.py` / `api/export_routes.py` pattern (`_attachment()`, `XLSX` media type) rather
than inventing a new export path. Exports the exact columns of the reference sheet
(`intern-backend-test-7`, A–U) for the current event's rows — so the workbook this tool replaces
can still be produced on demand, e.g. to hand to someone without app access. Available to anyone
who can view the results screen; not admin-gated (unlike bulk actions).

### 4. Question Type / Difficulty filters
Add `question_type` and `level` (difficulty) filter controls alongside the existing search box and
"My queue"/"Stale" chips — both already exist as columns in the Redash payload with a small, fixed
vocabulary, so these render as simple `<select>`/chip groups, not free text.

### 5. "Edit review" scoped to the current event slug
An already-reviewed row's "Edit review" action only shows when `last_reviewed_slug ===` the event
slug currently being viewed. A review made under a *different*, past event isn't editable from
here — editing implies you're correcting something you (or someone) just did in *this* session's
context; reaching into a different event's review from an unrelated event view is out of scope
and risks an accidental edit to something unrelated to what's currently being worked.

### 6. Configurable columns
The Redash 5671 payload carries several fields the UI doesn't show by default (`Company`,
`Section`, `Workspace`, `Created_At`, `Created_By`, `Added_By`, `Library Type` — confirmed present
in the live query response). A "Columns" control lets the user toggle any of these on as extra
metadata per row — most useful for `Created By` / `Added By` (who actually authored the question
in the library) and `Library Type` (e.g. "Copied from test"), which the review workflow doesn't
need by default but auditing sometimes does.

### 7. Per-question edit/review history (admin-only)
Every write to `question_reviews` already lands a row in `question_review_events` (§3) — this item
is the UI for it: an admin-only "History" action on a reviewed row opens the full timeline for
that `setter_template_id` **across every event it's ever appeared in**, not just the current one —
who reviewed it, when, the verdict, and comments, oldest to newest. This is the audit trail the
"per question analysis... stored in DB" ask needs; nothing new in the data model, since
`question_review_events` was already designed to hold exactly this.

### 8. In-app notifications for assignment
When someone is assigned (L1 or L2, self- or admin-assigned), they see it inside the app, not only
via the existing Slack post:
- **My Day integration** — `MyDay.tsx` already exists as "what's on your plate today"; a new
  "Assigned to you" panel there lists any `question_reviews` row where you're the `l1_assignee_id`
  or `l2_assignee_id` and status isn't `done` yet, each linking straight into Event Question Review
  filtered to that row. This is the primary channel — it's where people already look every day,
  rather than a new surface they have to learn.
  - Backend: `GET /api/my-day` (or a small addition to whatever already backs that screen) gains
    an `assigned_reviews` list.
- **In-session pop-up** — a toast at the moment of assignment (already exists in the mock for the
  assigner's own session); a *newly*-assigned person only sees it if they're active in the app at
  assignment time, which is the minority case — My Day is the channel that actually reaches them,
  the toast is a nice-to-have on top, not the mechanism this depends on.
- Slack stays the cross-channel notification (people not in the app at all); My Day is the
  in-app one. Both fire from the same assignment action, no separate "send notification" step.

## 9. Revision 3 — grid layout, bulk-L2, select-all

Third round of feedback: the card/tab layout from Revisions 1–2 doesn't scale to reviewing a real
event's worth of questions, and two gaps needed closing — a working "select all" and bulk
assignment that covers L2, not just L1.

### 1. One data grid, not two card lists
"Needs review" / "Already reviewed" stop being two separately-rendered sections and become one
**filter** (`All` / `Needs review` / `Reviewed`, a segmented control) over a single sortable,
filterable table — bifurcation is something the user toggles, not something the layout hardcodes.
Reuses this app's own existing scrollable-table pattern (`table-scroll`, sticky `th`, sticky first
column — see `App.css`) instead of introducing a new component; a review row was never
meaningfully different from any other long list this app already renders as a table.

### 2. Select-all
A real header checkbox drives selection: checked → selects every row matching the *current*
filter (not the whole dataset), unchecked → clears them, and shows `indeterminate` when only some
visible rows are selected — standard table semantics, not custom UI on top of the checkbox column.

### 3. Bulk L2 assignment (the gap from Revision 2)
Revision 2 only had bulk *L1* assign. The bulk bar now carries **both** "Assign L1 to…" and
"Assign L2 to…" as independent actions with independent member pickers — selecting a batch of
rows and routing all of them to the same L2 reviewer in one action is now possible, matching what
bulk L1 assignment already did. A third bulk action, **"Set verdict for selected,"** applies one
shared verdict (+ required summary/reason) to every selected row in a single dialog — for the
common case of clearing a batch of straightforward "no issue found" questions at once, rather than
opening each row's own form.

### 4. Inline-editable cells, not a form panel per row
L1/L2 assignee are `<select>` elements directly in their grid cells; L1/L2 status cells show a
"Start" action or a status pill inline. A row only opens its detail strip (expand arrow) for what
actually needs room — the verdict form, full comments, stale/mismatch callouts, and admin-only
history — keeping the grid itself dense enough to scan 50+ rows without scrolling past widgets.

### 5. "Columns" toggles real table columns
Revision 2's column picker added metadata as an extra text line under a card. In the grid, toggled
columns (QT, Difficulty, Score, Tags, Created by, Added by, Library type, Workspace, Section,
Created at) are actual `<th>`/`<td>` pairs — closer to genuinely mimicking the reference Excel
sheet's column model than a metadata footnote was.

### 6. History needed its own column, not a button inside an expand panel
First pass put "Full history" inside the row's detail strip — functionally present but invisible
from the collapsed grid, so an admin scanning the table had no way to tell which rows even *had*
multi-event history without expanding each one. Fixed: **History** is its own always-visible,
admin-only grid column showing an entry-count badge (🕑 N) per row, clickable directly — no expand
required. General lesson carried into implementation: an admin-only action needs a way to be
*discovered* while scanning, not just a way to be *reached* once you already know to look.

## 10. Action items — implementation kickoff checklist

Everything below is what the plan and three mock revisions actually resolved. Nothing here is
optional polish; the mock proved each of these is necessary to the workflow, not decorative.

### Backend
- [ ] Migration (via `alembic revision --autogenerate`, never hand-written): `question_reviews`
  (§3, with `l1_assignee_id`/`l2_assignee_id` per §8.2, not `l1_reviewer_id`/`l2_reviewer_id` as
  originally drafted) and `question_review_events` (§3).
- [ ] `integrations/redash.py`: no client changes needed — confirmed generic enough for query
  `5671` already. Add a named entry to `QUERIES` (e.g. `"event_question_library": {"id": "5671"}`)
  for readability, matching the existing catalog convention.
- [ ] URL → slug resolver (§2): the two-pattern regex, with the raw-slug fallback wired into the
  same endpoint's response (never a hard failure on parse miss).
- [ ] `GET /api/utils/event-review/{slug}` (§4): Redash fetch + `question_reviews` join, dedupe on
  `setter_template_id` (edge case §6.3), zero-rows → empty state not an error (§6.1), Redash
  transport errors → retry posture matching the rest of `integrations/redash.py` (§6.2).
- [ ] `POST /api/utils/event-review/{slug}/submit`: bulk verdict endpoint, no default status
  accepted, `fixed`/`removed` require their text field server-side too (never trust client-side
  validation alone) — validates the "no pre-selected default" rule from §3 at the API boundary.
- [ ] `POST .../claim`, `.../{id}/request-l2`, `.../{id}/l2-submit`, `.../{id}/reassign-l2` (§4).
- [ ] `POST .../{id}/assign` (L1) and `.../{id}/assign-l2` — the Jira-style assignee write, bulk
  variant included (§8.2, §9.3); both require `require_role("admin")` when assigning *someone
  else*, not when self-assigning (§8.1).
- [ ] `GET /api/utils/event-review/{slug}/export.xlsx` + `.csv` (§8.3), built on the existing
  `services/export.py` / `api/export_routes.py` `_attachment()` pattern — not a new export path.
- [ ] `question_review_events`-backed history read, scoped to a `setter_template_id` across *all*
  events it's appeared in, not just the current one (§8.7) — `require_role("admin")`.
- [ ] `AuditLog` writes for assignment actions (`entity_type='question_review'`) — reuse, no new
  audit table (§3).
- [ ] `integrations/slack.py`: reuse `_mention()` + channel-post helper for the assignment
  notification — no new Slack plumbing (§3, §5).
- [ ] My Day backend addition: `assigned_reviews` list on whatever already backs that screen,
  scoped to the caller's own `l1_assignee_id`/`l2_assignee_id` rows not yet `done` (§8.8).
- [ ] Server-side re-validation of the "removed but resurfaced" mismatch (§6.9) — the API response
  for a row should carry whether it's currently present in a fresh Redash pull despite being
  marked `removed`, not leave that computation to the frontend.

### Frontend
- [ ] New Utils card (`/utils/event-question-review` or similar), same shape as the existing MCQ
  Reviewer card — see `frontend/src/routes/Utils.tsx`.
- [ ] URL-paste screen with live slug preview + raw-slug fallback input (§2).
- [ ] Single data grid (§9.1) reusing `table-scroll`/sticky-column CSS from `App.css`, not a new
  table component — segmented `All`/`Needs review`/`Reviewed` filter + `My queue`/`Stale (3mo+)`
  chips + QT/Difficulty `<select>` filters + free-text search (§8.4, §9.1).
- [ ] Header select-all checkbox with correct indeterminate state, scoped to the filtered set, not
  the whole dataset (§9.2).
- [ ] Inline-editable assignee (`<select>`) and status cells for L1 and L2 (§9.4); row-expand strip
  for the verdict form, full comments, stale callout (§3), mismatch callout (§6.9).
- [ ] Verdict entry: un-preselected radio group (no default), conditional required
  summary/reason textarea, client-side validation mirroring the server's (§3, §6.4).
- [ ] Bulk bar (admin-only, §8.1): Assign L1, Assign L2 (§9.3 — the gap closed this round), and
  "Set verdict for selected" as three independent actions, not one overloaded control.
- [ ] "Assign to me" always available regardless of role (§8.2); admin-only inline "assign to
  someone else" and bulk assign gated behind `role === "admin"` client-side *in addition to* the
  server-side check (never rely on the client alone).
- [ ] Columns picker driving real, toggleable `<th>`/`<td>` pairs (§9.5), not a metadata footnote.
- [ ] Admin-only **History** column with a visible entry-count badge, independent of row-expand
  state (§9.6) — the fix for the "history not visible" report.
- [ ] "Edit review" action gated to `last_reviewed_slug === current event slug` (§8.5) — hidden
  (with an explanatory note) for reviews made under a different event.
- [ ] Export button wired to the `.xlsx`/`.csv` endpoints (§8.3) — not admin-gated.
- [ ] My Day: "Assigned to you" panel reading the new `assigned_reviews` list (§8.8), linking into
  Event Question Review pre-filtered to that row.
- [ ] Reassign-L2 confirmation dialog before discarding a completed L2 sign-off (§6.7).

### Still open — needs a decision before or during implementation
- [ ] Exact wording/placement for the in-session assignment toast vs. relying on My Day as the
  actual delivery channel (§8.8) — toast is confirmed nice-to-have, not load-bearing; fine to
  build My Day first and treat the toast as optional polish.
- [ ] Whether "removed but resurfaced" (§6.9) should also generate a standing item somewhere
  (e.g. a dedicated "pending library cleanup" list mentioned in §3) or stay purely as an inline
  callout on the row — the plan names this as a possibility but doesn't commit to it.
- [ ] Confirm no staleness-threshold override is needed per question type before shipping the flat
  90-day constant (§3, §7) — flagged as a possible future need, not built now.

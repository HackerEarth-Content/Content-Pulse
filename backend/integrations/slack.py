"""Slack: only plans notify the channel — one parent message per plan, one
thread reply per ticket. A `kind="update"` entry (today, always the New
Ticket dialog's ad-hoc addition) never posts; see `post_entry`.
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from datetime import date

import httpx
from sqlalchemy import or_, select, update
from sqlalchemy.orm import selectinload

from core.config import settings
from core.database import Session
from core.dates import today as ist_today
from core.orm import DailyEntry, EntryItem, Member

log = logging.getLogger(__name__)

STATUS_EMOJI = {"open": "◻️", "in_progress": "⏳", "blocked": "🚫", "closed": "✅"}
WEEKLY_STATUS_EMOJI = {
    "yet_to_start": "◻️",
    "in_progress": "⏳",
    "blocked": "🚫",
    "completed": "✅",
}
WEEKLY_STATUS_LABEL = {
    "yet_to_start": "not started",
    "in_progress": "in progress",
    "blocked": "blocked",
    "completed": "done",
}


def _mins(m: int | None) -> str:
    if not m:
        return "0m"
    h, rest = divmod(m, 60)
    if h and rest:
        return f"{h}h {rest}m"
    return f"{h}h" if h else f"{rest}m"


def _due_phrase(due_at: date | None, today: date) -> str | None:
    if due_at is None:
        return None
    delta = (due_at - today).days
    if delta < 0:
        return "⚠️ overdue"
    if delta == 0:
        return "due today"
    if delta == 1:
        return "due tomorrow"
    return f"due {due_at.strftime('%d %b')}"


_TAG_RE = re.compile(r"<[^>]+>")


def _plain(html: str | None) -> str:
    """Weekly plan actions/achievements are sanitized HTML from a rich-text
    field (bold/italic/bullets only — see richtext.ts) — Slack mrkdwn doesn't
    read HTML, so this strips tags rather than showing them literally."""
    return " ".join(_TAG_RE.sub(" ", html or "").split())


API = "https://slack.com/api"


class SlackDisabled(Exception):
    pass


async def _call(method: str, payload: dict) -> dict:
    if not settings.SLACK_BOT_TOKEN:
        raise SlackDisabled("SLACK_BOT_TOKEN not set")
    if not settings.SLACK_WRITES_ENABLED:
        raise SlackDisabled("SLACK_WRITES_ENABLED is off — nothing was posted")
    async with httpx.AsyncClient(timeout=15) as c:
        r = await c.post(
            f"{API}/{method}",
            json=payload,
            headers={"Authorization": f"Bearer {settings.SLACK_BOT_TOKEN}"},
        )
    body = r.json()
    if not body.get("ok"):
        raise RuntimeError(body.get("error", "slack_error"))
    return body


def _line(n: int, item, kind: str) -> str:
    parts = []
    if item.jira_issue_key:
        parts.append(
            f"<{item.jira_issue_url}|{item.jira_issue_key}>"
            if item.jira_issue_url
            else item.jira_issue_key
        )
    parts.append(item.task_type.name)
    if item.customer and item.customer.strip():
        parts.append(f"*{item.customer.strip()}*")
    if kind == "update":
        parts.append(
            f"{STATUS_EMOJI.get(item.status, '')} {item.status.replace('_', ' ').title()}"
        )
        if item.effort_minutes:
            parts.append(_mins(item.effort_minutes))
    else:
        phrase = _due_phrase(item.due_at, ist_today())
        if phrase:
            parts.append(phrase)
    line = f"{n}. " + " · ".join(parts)
    return line + (
        f"\n    _{item.notes.strip()}_" if item.notes and item.notes.strip() else ""
    )


def plan_parent_text(entry: DailyEntry, mention: str) -> str:
    """One parent message per plan, name + summary — the ticket breakdown is
    posted separately as thread replies, one per ticket (see `_post_plan`)."""
    day_label = entry.entry_date.strftime("%A, %d %b")
    lines = [
        f"📋 *{entry.member.display_name} — Plan for {day_label}*"
        + _plan_summary(entry)
    ]
    if mention:
        lines.append(f"cc {mention}")
    if entry.items:
        lines.append("_Ticket breakdown in thread ↓_")
    return "\n".join(lines)


def _plan_summary(entry: DailyEntry) -> str:
    if not entry.items:
        return ""
    due_today = sum(1 for it in entry.items if it.due_at == ist_today())
    jira_wanted = sum(1 for it in entry.items if it.jira_wanted)
    n = len(entry.items)
    extra = f" — {n} ticket{'s' if n != 1 else ''} planned"
    if due_today:
        extra += f", due today: {due_today}"
    if jira_wanted:
        extra += f", {jira_wanted} marked for Jira"
    return extra


def reply_text(entry: DailyEntry) -> str:
    icon = "📋 Plan" if entry.kind == "plan" else "✅ Update"
    day_label = entry.entry_date.strftime("%A, %d %b")
    if entry.kind == "plan":
        due_today = sum(1 for it in entry.items if it.due_at == ist_today())
        extra = f" — {len(entry.items)} ticket{'s' if len(entry.items) != 1 else ''}"
        if due_today:
            extra += f", due today: {due_today}"
    else:
        effort = sum(it.effort_minutes or 0 for it in entry.items)
        closed = sum(1 for it in entry.items if it.status == "closed")
        still_open = len(entry.items) - closed
        extra = f" — {_mins(effort)} logged, {closed} closed"
        if still_open:
            extra += f", {still_open} still open"
    lines = [
        f"*{entry.member.display_name}* — {icon} for {day_label}{extra if entry.items else ''}"
    ]
    if entry.items:
        lines += [_line(i, it, entry.kind) for i, it in enumerate(entry.items, 1)]
    else:
        lines.append(entry.raw_text or "_Nothing logged._")
    return "\n".join(lines)


def _type_summary(items) -> str:
    """'Content review, Documentation ×2' — task types in first-seen order,
    counted rather than listed once per ticket."""
    counts = Counter(it.task_type.name for it in items)
    seen: set[str] = set()
    parts = []
    for it in items:
        name = it.task_type.name
        if name in seen:
            continue
        seen.add(name)
        parts.append(f"{name} ×{counts[name]}" if counts[name] > 1 else name)
    return ", ".join(parts)


def parent_text(
    on: date, kind: str, entries: list[DailyEntry], mention: str = ""
) -> str:
    """Shared day-level parent — still used for updates. Plans get their own
    per-person parent instead, see `plan_parent_text`."""
    icon = "📋 *Daily Plans*" if kind == "plan" else "✅ *Daily Updates*"
    noun = "plan" if kind == "plan" else "update"
    total_tickets = sum(len(e.items) for e in entries)
    plural_e = "s" if len(entries) != 1 else ""
    plural_t = "s" if total_tickets != 1 else ""

    lines = [f"{icon} — {on.strftime('%A, %d %b %Y')}"]
    if kind == "plan":
        jira_wanted = sum(1 for e in entries for it in e.items if it.jira_wanted)
        summary = f"{len(entries)} {noun}{plural_e} filed"
        if total_tickets:
            summary += f" · {total_tickets} ticket{plural_t} planned"
        if jira_wanted:
            summary += f" · {jira_wanted} marked for Jira"
    else:
        effort = sum(it.effort_minutes or 0 for e in entries for it in e.items)
        summary = f"{len(entries)} {noun}{plural_e} filed"
        if total_tickets:
            summary += f" · {total_tickets} ticket{plural_t} reported"
        if effort:
            summary += f" · {_mins(effort)} logged"
    lines += [summary, ""]

    for e in entries:
        if e.items:
            n = len(e.items)
            lines.append(
                f"• {e.member.display_name} — {n} ticket{'s' if n != 1 else ''} "
                f"({_type_summary(e.items)})"
            )
        else:
            lines.append(f"• {e.member.display_name} — nothing logged")

    if mention:
        lines += ["", f"cc {mention}"]
    lines += ["", "_Replies below ↓_"]
    return "\n".join(lines)


async def _entries_for(db, on: date, kind: str) -> list[DailyEntry]:
    # Same rule as members_without_a_plan/today_status: a Jira-sync mirror of
    # ticket activity is not someone filing a plan or update in this app.
    return list(
        await db.scalars(
            select(DailyEntry)
            .options(selectinload(DailyEntry.items))
            .where(
                DailyEntry.entry_date == on,
                DailyEntry.kind == kind,
                DailyEntry.source != "jira",
            )
            .order_by(DailyEntry.created_at)
        )
    )


async def _post_plan(db, channel: str, entry: DailyEntry, mention: str) -> None:
    """Its own parent message, one thread reply per ticket — a plan is
    already one-per-member-per-day, so the entry IS the parent, no shared
    day thread to coordinate with (contrast `post_entry`'s update path)."""
    sent = await _call(
        "chat.postMessage",
        {"channel": channel, "text": plan_parent_text(entry, mention)},
    )
    entry.slack_reply_ts = sent["ts"]
    await db.commit()

    if not entry.items:
        await _call(
            "chat.postMessage",
            {
                "channel": channel,
                "thread_ts": entry.slack_reply_ts,
                "text": entry.raw_text or "_Nothing logged._",
            },
        )
        return
    for i, item in enumerate(entry.items, 1):
        try:
            await _call(
                "chat.postMessage",
                {
                    "channel": channel,
                    "thread_ts": entry.slack_reply_ts,
                    "text": _line(i, item, "plan"),
                },
            )
        except Exception:
            # One bad ticket reply must not stop the rest from posting.
            log.warning("plan ticket thread reply failed for item %s", item.id)


async def notify_review(member: Member, text: str) -> bool:
    """Best-effort post to SLACK_REVIEW_CHANNEL, @-mentioning `member` first
    so the ping leads the message — used by Event Question Review (see
    services/event_review.py). Never raises: a Slack outage must not block
    the review write itself, same posture as `post_entry` below. Returns
    whether it posted, and logs failures at error level (a bot that isn't in
    the channel fails with `not_in_channel`, which must not pass silently)."""
    try:
        mention = await _mention(
            member.slack_user_id, member.email, member.display_name
        )
        await _call(
            "chat.postMessage",
            {"channel": settings.SLACK_REVIEW_CHANNEL, "text": f"{mention} {text}"},
        )
        return True
    except Exception as e:
        log.error(
            "slack review notify to #%s failed for member %s: %s",
            settings.SLACK_REVIEW_CHANNEL,
            member.id,
            e,
        )
        return False


# Placeholder `slack_reply_ts` while a post is in flight (see post_entry).
POSTING = "posting"


async def post_entry(entry_id: int) -> None:
    """Only plans get posted — the parent-per-plan-with-per-ticket-thread
    shape from `_post_plan`. A `kind="update"` entry is always the New
    Ticket dialog's ad-hoc, unplanned ticket today (nothing in the UI
    submits a real progress report against a plan yet), and that was never
    meant to notify the channel. Idempotent — `slack_reply_ts` means it's
    already posted."""
    channel = settings.SLACK_CHANNEL
    async with Session() as db:
        # Claim the row before posting: the scheduler, the digest and the
        # request's own background task can all reach here at once, and a
        # check-then-post let two of them both post the plan.
        claimed = await db.scalar(
            update(DailyEntry)
            .where(
                DailyEntry.id == entry_id,
                DailyEntry.kind == "plan",
                DailyEntry.slack_reply_ts.is_(None),
            )
            .values(slack_reply_ts=POSTING)
            .returning(DailyEntry.id)
        )
        await db.commit()
        if claimed is None:
            return
        entry = await db.scalar(
            select(DailyEntry)
            .options(selectinload(DailyEntry.items))
            .where(DailyEntry.id == entry_id)
        )
        try:
            mention = await _pinned_mention(db)
            await _post_plan(db, channel, entry, mention)
        except Exception as e:
            await db.rollback()
            if not isinstance(e, SlackDisabled):
                log.warning("slack post failed for entry %s: %s", entry_id, e)
            # Parent never went out: release the claim so a later run retries.
            await db.execute(
                update(DailyEntry)
                .where(DailyEntry.id == entry_id, DailyEntry.slack_reply_ts == POSTING)
                .values(slack_reply_ts=None)
            )
            await db.commit()


async def post_digest(on: date, kind: str, dry_run: bool = False) -> dict:
    """Replaces `manage.py post_slack_daily`. Posts anything not yet threaded."""
    async with Session() as db:
        entries = await _entries_for(db, on, kind)
        mention = await _pinned_mention(db) if dry_run else ""
    if not entries:
        return {"posted": 0, "skipped": 0, "detail": "nothing to post"}
    if dry_run:
        if kind == "plan":
            # Plans no longer share one day parent — one preview per entry.
            return {
                "entries": [
                    {
                        "parent": plan_parent_text(e, mention),
                        "replies": [
                            _line(i, it, "plan") for i, it in enumerate(e.items, 1)
                        ]
                        or [e.raw_text or "_Nothing logged._"],
                    }
                    for e in entries
                ]
            }
        return {
            "parent": parent_text(on, kind, entries, mention),
            "replies": [reply_text(e) for e in entries],
        }

    posted = sum(e.slack_reply_ts is None for e in entries)
    for entry in entries:
        await post_entry(entry.id)
    return {"posted": posted, "skipped": len(entries) - posted}


# ── roll call: who's planned/updated today, who hasn't ───────────────────────

# email -> Slack user id (hits only; misses retry next time). In-process only: the
# mapping doesn't change within a run, and there's no reason to hit Slack
# twice a day for the same handful of people.
# ponytail: resets on restart; a persistent mapping is the upgrade if lookups
# ever get expensive enough to matter.
_slack_id_cache: dict[str, str | None] = {}


async def _mention(
    slack_user_id: str | None, email: str | None, display_name: str
) -> str:
    """`<@U123>`, so the channel actually pings them.

    A `slack_user_id` set on the member (Settings) wins outright — no API
    call needed. Otherwise falls back to resolving their email via
    `users.lookupByEmail`, which needs the bot's `users:read.email` scope;
    if that's missing or the lookup fails, falls back to a plain name rather
    than erroring the whole roll call.
    """
    if slack_user_id:
        return f"<@{slack_user_id}>"
    if not email:
        return display_name
    user_id = _slack_id_cache.get(email)
    if user_id is None:
        try:
            body = await _call("users.lookupByEmail", {"email": email})
            # Only hits are cached: a failure (rate limit, a token briefly
            # missing a scope) used to stop @mentions until the next restart.
            user_id = _slack_id_cache[email] = body["user"]["id"]
        except Exception:
            user_id = None
    return f"<@{user_id}>" if user_id else display_name


async def _pinned_mention(db) -> str:
    """The one person cc'd on every plan/update post — `SLACK_PLAN_MENTION_EMAIL`,
    resolved to a Slack mention via their member row. Empty string (no mention
    added) if no member has that email — never lets a bad setting break the post."""
    member = await db.scalar(
        select(Member).where(Member.email == settings.SLACK_PLAN_MENTION_EMAIL)
    )
    if not member:
        return ""
    return await _mention(member.slack_user_id, member.email, member.display_name)


# Tests run against this same live database (see tests/conftest.py) and flip
# these exact rows to is_active=True for the duration of a run. A roll call
# triggered while a test run is mid-flight would otherwise call them out by
# name. ponytail: name-matching a known fixture list, not a real "is_test"
# column — the real fix is tests/conftest.py's own noted TODO, a separate
# test database.
_TEST_FIXTURE_NAMES = {
    "PyTest Member",
    "PyTest AE",
    "PyTest Admin",
    "RBAC Ada",
    "RBAC Grace",
}


async def post_roll_call(on: date, phase: str, dry_run: bool = False) -> dict:
    """Post the whole roster's plan/update status as one message — not a
    thread reply, a standalone post, since it's a summary rather than
    someone's individual entry.

    `phase="morning"` reports who's filed today's plan; `phase="evening"`
    reports who's followed it with an update. Same Jira-sync exclusion as
    `services.entries.today_status` — a backfilled ticket isn't someone
    filing a plan, and "active" means every active member, admins included.
    """
    # Local import: `services.entries` isn't otherwise on this module's import
    # path, and `api.entries_routes` imports `integrations.slack` before it
    # imports `services.entries` — a top-level import here flips that order
    # and out-races entries' own class registration.
    from services.entries import updated_member_ids
    from services.holidays import holiday_name
    from services.leaves import member_ids_on_leave

    async with Session() as db:
        holiday = await holiday_name(db, on)
        if holiday:
            return {"posted": False, "reason": f"holiday: {holiday}"}
        on_leave = await member_ids_on_leave(db, on)
        planned = {
            mid: name
            for mid, name in await db.execute(
                select(DailyEntry.member_id, Member.display_name)
                .join(Member, Member.id == DailyEntry.member_id)
                .where(
                    DailyEntry.entry_date == on,
                    DailyEntry.kind == "plan",
                    DailyEntry.source != "jira",
                )
            )
        }
        updated_ids = await updated_member_ids(db, on)
        all_active = list(
            await db.execute(
                select(
                    Member.id, Member.display_name, Member.email, Member.slack_user_id
                )
                .where(
                    Member.is_active.is_(True),
                    Member.display_name.notin_(_TEST_FIXTURE_NAMES),
                    Member.email.is_distinct_from(settings.SLACK_PLAN_MENTION_EMAIL),
                )
                .order_by(Member.display_name)
            )
        )
        # Named, never tagged — they're not expected to check in today.
        on_leave_names = [row[1] for row in all_active if row[0] in on_leave]
        active = [row for row in all_active if row[0] not in on_leave]
        mention = await _pinned_mention(db)

        # One real ticket, one row — a plan row or an unmirrored update, same
        # dedup rule as services.analytics — so today's counts here match the
        # dashboard's rather than double-counting a mirror.
        stats: dict[int, dict[str, int]] = {}
        for mid, effort, status in await db.execute(
            select(DailyEntry.member_id, EntryItem.effort_minutes, EntryItem.status)
            .select_from(EntryItem)
            .join(DailyEntry, DailyEntry.id == EntryItem.entry_id)
            .where(
                DailyEntry.entry_date == on,
                DailyEntry.source != "jira",
                or_(DailyEntry.kind == "plan", EntryItem.plan_item_id.is_(None)),
            )
        ):
            s = stats.setdefault(mid, {"tickets": 0, "effort": 0, "closed": 0})
            s["tickets"] += 1
            s["effort"] += effort or 0
            if status == "closed":
                s["closed"] += 1

    no_plan = [row for row in active if row[0] not in planned]
    planned_rows = [row for row in active if row[0] in planned]
    done = [row for row in planned_rows if row[0] in updated_ids]
    pending = [row for row in planned_rows if row[0] not in updated_ids]

    def stat_for(mid: int) -> dict[str, int]:
        return stats.get(mid, {"tickets": 0, "effort": 0, "closed": 0})

    async def names(rows: list) -> str:
        return (
            ", ".join(
                [
                    await _mention(slack_id, email, name)
                    for _, name, email, slack_id in rows
                ]
            )
            or "—"
        )

    async def bullet_list(rows: list, describe) -> str:
        out = []
        for mid, name, email, slack_id in rows:
            who = await _mention(slack_id, email, name)
            out.append(f"• {who} — {describe(stat_for(mid))}")
        return "\n".join(out) if out else "—"

    day = on.strftime("%A, %d %b %Y")
    board_link = f"<{settings.FRONTEND_URL}/my-day|Open My Day →>"

    if phase == "morning":
        total_tickets = sum(stat_for(r[0])["tickets"] for r in planned_rows)
        summary = f"{len(planned_rows)} of {len(active)} people have filed today's plan"
        if total_tickets:
            summary += f" · {total_tickets} ticket{'s' if total_tickets != 1 else ''} planned across the team"
        lines = [
            f"📋 *Plan check-in — {day}*",
            summary,
            "",
            f"✅ *Planned* ({len(planned_rows)})",
            await bullet_list(
                planned_rows,
                lambda s: f"{s['tickets']} ticket{'s' if s['tickets'] != 1 else ''}",
            ),
        ]
        if no_plan:
            lines += ["", f"❌ *No plan yet* ({len(no_plan)})", await names(no_plan)]
        if on_leave_names:
            lines += ["", f"🏖️ *On leave today* — {', '.join(sorted(on_leave_names))}"]
    else:
        total_effort = sum(stat_for(r[0])["effort"] for r in done)
        total_closed = sum(stat_for(r[0])["closed"] for r in done)
        summary = (
            f"{len(done)} of {len(planned_rows)} planned today have logged an update"
        )
        if total_effort or total_closed:
            summary += f" · {_mins(total_effort)} logged, {total_closed} tickets closed"
        lines = [
            f"✅ *Update check-in — {day}*",
            summary,
            "",
            f"✅ *Updated* ({len(done)})",
            await bullet_list(
                done, lambda s: f"{_mins(s['effort'])} logged, {s['closed']} closed"
            ),
        ]
        if pending:
            lines += [
                "",
                f"⏳ *Still pending* ({len(pending)})",
                await bullet_list(
                    pending,
                    lambda s: (
                        f"planned {s['tickets']} ticket{'s' if s['tickets'] != 1 else ''}, "
                        "nothing reported yet"
                    ),
                ),
            ]
        if no_plan:
            lines += [
                "",
                f"⚠️ *Never planned today* ({len(no_plan)})",
                await names(no_plan),
            ]
        if on_leave_names:
            lines += ["", f"🏖️ *On leave today* — {', '.join(sorted(on_leave_names))}"]

    if mention:
        lines += ["", f"cc {mention}"]
    lines += ["", board_link]

    if dry_run:
        return {"text": "\n".join(lines)}
    try:
        await _call(
            "chat.postMessage",
            {"channel": settings.SLACK_CHANNEL, "text": "\n".join(lines)},
        )
        return {"posted": True}
    except SlackDisabled as e:
        return {"posted": False, "reason": str(e)}
    except Exception as e:
        log.warning("roll call failed: %s", e)
        return {"posted": False, "reason": str(e)}


def _weekly_describe_monday(rows: list[tuple[str, str, str]]) -> str:
    """'Ship the Acme refresh; Fix login copy' for a couple of actions, a bare
    count once there are more — a full list stops being scannable fast."""
    if not rows:
        return "—"
    if len(rows) <= 2:
        return "; ".join(_plain(action) for action, _, _ in rows)
    return f"{len(rows)} actions"


def _weekly_describe_friday(rows: list[tuple[str, str, str]]) -> str:
    """Per-item achievement text for a couple of items, a status roll-up
    ('✅ 2 done, 🚫 1 blocked') once there are more."""
    if not rows:
        return "—"
    if len(rows) <= 2:
        parts = []
        for action, achievement, status in rows:
            emoji = WEEKLY_STATUS_EMOJI.get(status, "◻️")
            parts.append(
                f"{emoji} {_plain(achievement) if achievement else _plain(action)}"
            )
        return ", ".join(parts)
    counts = Counter(status for _, _, status in rows)
    order = ("completed", "blocked", "in_progress", "yet_to_start")
    return ", ".join(
        f"{WEEKLY_STATUS_EMOJI[s]} {counts[s]} {WEEKLY_STATUS_LABEL[s]}"
        for s in order
        if counts.get(s)
    )


async def post_weekly_plan_status(
    week_start: date, phase: str, dry_run: bool = False
) -> dict:
    """Monday 11:59pm reports who's filed this week's plan; Friday 11:59pm
    reports who's updated it — same shape as `post_roll_call`, one week wide
    instead of one day.
    """
    from core.orm import WeeklyPlanItem
    from services.holidays import holiday_name
    from services.weekly_plan import completion

    async with Session() as db:
        holiday = await holiday_name(db, ist_today())
        if holiday:
            return {"posted": False, "reason": f"holiday: {holiday}"}
        active = list(
            await db.execute(
                select(
                    Member.id, Member.display_name, Member.email, Member.slack_user_id
                )
                .where(
                    Member.is_active.is_(True),
                    Member.is_placeholder.is_(False),
                    Member.display_name.notin_(_TEST_FIXTURE_NAMES),
                    Member.email.is_distinct_from(settings.SLACK_PLAN_MENTION_EMAIL),
                )
                .order_by(Member.display_name)
            )
        )
        # The headline numbers are the app's own (Weekly Plan page), so the
        # post and the page never disagree.
        counts = await completion(db, week_start)
        mention = await _pinned_mention(db)
        items_by_member: dict[int, list[tuple[str, str, str]]] = {}
        for mid, action, achievement, status in await db.execute(
            select(
                WeeklyPlanItem.member_id,
                WeeklyPlanItem.action,
                WeeklyPlanItem.achievement,
                WeeklyPlanItem.status,
            )
            .where(WeeklyPlanItem.week_start == week_start)
            .order_by(WeeklyPlanItem.id)
        ):
            items_by_member.setdefault(mid, []).append((action, achievement, status))

    filed_ids = set(items_by_member)
    updated_ids = {
        mid
        for mid, rows in items_by_member.items()
        # Same rule as services.weekly_plan.completion().
        if any(
            status != "yet_to_start" or achievement is not None
            for _, achievement, status in rows
        )
    }
    done_ids = filed_ids if phase == "monday" else updated_ids
    done = [row for row in active if row[0] in done_ids]
    missing = [row for row in active if row[0] not in done_ids]
    describe = _weekly_describe_monday if phase == "monday" else _weekly_describe_friday

    async def names(rows: list) -> str:
        return (
            ", ".join(
                [
                    await _mention(slack_id, email, name)
                    for _, name, email, slack_id in rows
                ]
            )
            or "—"
        )

    async def bullet_list(rows: list) -> str:
        out = []
        for mid, name, email, slack_id in rows:
            who = await _mention(slack_id, email, name)
            out.append(f"• {who} — {describe(items_by_member.get(mid, []))}")
        return "\n".join(out) if out else "—"

    week_label = week_start.strftime("Week of %d %b %Y")
    verb = "filed" if phase == "monday" else "updated"
    total_actions = sum(len(rows) for rows in items_by_member.values())

    summary = (
        f"{counts['filed' if phase == 'monday' else 'updated']} of "
        f"{counts['active']} people have {verb} this week's plan"
    )
    if phase == "monday":
        if total_actions:
            summary += (
                f" · {total_actions} action{'s' if total_actions != 1 else ''} planned"
            )
    else:
        by_status = Counter(s for rows in items_by_member.values() for _, _, s in rows)
        if by_status:
            summary += (
                f" · {by_status['completed']} completed, "
                f"{by_status['in_progress']} in progress, {by_status['blocked']} blocked"
            )

    lines = [
        f"🗓️ *Weekly plan {verb} — {week_label}*",
        summary,
        "",
        f"✅ *{verb.title()}* ({len(done)})",
        await bullet_list(done),
    ]
    if missing:
        lines += ["", f"❌ *Not yet {verb}* ({len(missing)})", await names(missing)]
    if mention:
        lines += ["", f"cc {mention}"]

    if dry_run:
        return {"text": "\n".join(lines)}
    try:
        await _call(
            "chat.postMessage",
            {"channel": settings.SLACK_CHANNEL, "text": "\n".join(lines)},
        )
        return {"posted": True}
    except SlackDisabled as e:
        return {"posted": False, "reason": str(e)}
    except Exception as e:
        log.warning("weekly plan status post failed: %s", e)
        return {"posted": False, "reason": str(e)}

"""One planned action per person per week, with a self-reported outcome.

Deliberately its own table, not EntryItem — a weekly plan item carries no task
type, no pipeline, no Jira ticket. New rows always start `yet_to_start`; that
status is never settable again once left. Achievements only ever get written
on a Friday.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.dates import now, today
from core.orm import IntegrationSetting, Member, WeeklyPlanItem

# `yet_to_start` is a creation-only default — nothing may PATCH an item back
# to it, and nothing may PATCH an item to it in the first place.
SETTABLE_STATUSES = ("in_progress", "blocked", "completed")

# One admin-set row, same `integration_settings` mechanism as holidays/skill
# window — a manual escape hatch for "Monday was a holiday, the team's still
# offline, open the window now" without touching the Mon/Fri schedule itself.
OVERRIDE_KEY = "weekly_plan_override"
OVERRIDE_PHASES = ("monday", "friday")
_OVERRIDE_NATURAL_WEEKDAY = {"monday": 0, "friday": 4}


def err(status_code: int, code: str, detail: str, **extra) -> HTTPException:
    return HTTPException(status_code, {"code": code, "detail": detail, **extra})


def is_friday() -> bool:
    return today().weekday() == 4


async def _override_setting(db: AsyncSession) -> IntegrationSetting:
    row = await db.get(IntegrationSetting, OVERRIDE_KEY)
    if row is None:
        row = IntegrationSetting(key=OVERRIDE_KEY, value={})
        db.add(row)
        await db.commit()
    return row


async def override_state(db: AsyncSession) -> dict:
    """The active override, if any. Self-expires at the end of the day it was
    opened — same as the natural Mon/Fri window closing at midnight — so a
    forgotten override can never bleed into an unrelated day or week."""
    row = await _override_setting(db)
    value = row.value
    if value and datetime.fromisoformat(value["expires_at"]) <= now():
        value = {}
        row.value = value
        await db.commit()
    return value


async def _active_override_phase(db: AsyncSession) -> str | None:
    return (await override_state(db)).get("phase")


async def open_override(db: AsyncSession, phase: str, opened_by: str) -> dict:
    if phase not in OVERRIDE_PHASES:
        raise err(
            422, "bad_phase", f"Phase must be one of: {', '.join(OVERRIDE_PHASES)}."
        )
    if today().weekday() == _OVERRIDE_NATURAL_WEEKDAY[phase]:
        raise err(409, "already_open", f"It's already {phase} — no override needed.")
    row = await _override_setting(db)
    row.value = {
        "phase": phase,
        "opened_by": opened_by,
        "opened_at": now().isoformat(),
        "expires_at": datetime.combine(today(), time(23, 59, 59)).isoformat(),
    }
    await db.commit()
    return row.value


async def close_override(db: AsyncSession) -> None:
    row = await _override_setting(db)
    row.value = {}
    await db.commit()


def current_week_start() -> date:
    d = today()
    return d - timedelta(days=d.weekday())


async def window(db: AsyncSession) -> dict:
    """What the client may do right now — computed here so the browser clock
    never decides it. Monday or Friday (or an active override) opens adding;
    Friday (or a Friday override) opens achievements."""
    phase = await _active_override_phase(db)
    return {
        "week_start": current_week_start(),
        "can_add": today().weekday() in (0, 4) or phase is not None,
        "can_review": is_friday() or phase == "friday",
    }


async def _guard_add_window(db: AsyncSession) -> None:
    # Monday (filing) or Friday (extra rows) only. An active admin override
    # stands in for either day.
    if (await window(db))["can_add"]:
        return
    raise err(
        422,
        "window_closed",
        "Weekly plan items can only be added Monday or Friday.",
    )


async def list_items(
    db: AsyncSession, member_id: int, week_start: date
) -> list[WeeklyPlanItem]:
    return list(
        await db.scalars(
            select(WeeklyPlanItem)
            .where(
                WeeklyPlanItem.member_id == member_id,
                WeeklyPlanItem.week_start == week_start,
            )
            .order_by(WeeklyPlanItem.id)
        )
    )


async def list_items_for_all(
    db: AsyncSession, week_start: date
) -> list[WeeklyPlanItem]:
    """Every active member's items for one week — a lead browsing the whole
    team rather than one person at a time. Any week, past or future: nothing
    here narrows to "the current week", that's only ever a frontend default."""
    return list(
        await db.scalars(
            select(WeeklyPlanItem)
            .join(Member, Member.id == WeeklyPlanItem.member_id)
            .where(
                WeeklyPlanItem.week_start == week_start,
                Member.is_active.is_(True),
                Member.is_placeholder.is_(False),
            )
            .order_by(Member.display_name, WeeklyPlanItem.id)
        )
    )


async def create_item(
    db: AsyncSession,
    member_id: int,
    week_start: date,
    action: str,
) -> WeeklyPlanItem:
    await _guard_add_window(db)
    # The override only ever opens today's window, so it never targets
    # another week either.
    if week_start != current_week_start():
        raise err(
            422,
            "bad_week",
            "Weekly plan items can only be added to the current week "
            f"(starting {current_week_start().isoformat()}).",
        )
    item = WeeklyPlanItem(
        member_id=member_id, week_start=week_start, action=action.strip()
    )
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return item


async def patch_item(
    db: AsyncSession,
    item_id: int,
    member_id: int | None,
    *,
    status: str | None,
    achievement: str | None,
    action: str | None = None,
) -> WeeklyPlanItem:
    item = await db.get(WeeklyPlanItem, item_id)
    # member_id None = an admin moving someone's status (route enforces that).
    if item is None or (member_id is not None and item.member_id != member_id):
        raise err(404, "not_found", "No such item.")

    if action is not None:
        # Rewording is filing under another name — same window as adding.
        await _guard_add_window(db)
        if not action.strip():
            raise err(422, "empty_action", "The action can't be empty.")
        item.action = action.strip()

    if status is not None:
        if status not in SETTABLE_STATUSES:
            raise err(
                422,
                "bad_status",
                f"Status must be one of: {', '.join(SETTABLE_STATUSES)}.",
            )
        item.status = status

    if achievement is not None:
        if not is_friday() and await _active_override_phase(db) != "friday":
            raise err(
                422,
                "achievements_locked",
                "Achievements can only be recorded on Friday.",
            )
        item.achievement = achievement.strip() or None

    await db.commit()
    await db.refresh(item)
    return item


async def delete_item(
    db: AsyncSession, item_id: int, member_id: int | None, *, is_lead: bool
) -> None:
    """The owner, inside the add window; a lead, any time."""
    item = await db.get(WeeklyPlanItem, item_id)
    if item is None or (not is_lead and item.member_id != member_id):
        raise err(404, "not_found", "No such item.")
    if not is_lead:
        await _guard_add_window(db)
    await db.delete(item)
    await db.commit()


async def completion(db: AsyncSession, week_start: date) -> dict:
    """How many active members have filed at all, and how many have moved
    at least one item off `yet_to_start` or recorded an achievement — the two
    numbers the Monday/Friday 11:59pm Slack digest reports."""
    active = set(
        await db.scalars(
            select(Member.id).where(
                Member.is_active.is_(True), Member.is_placeholder.is_(False)
            )
        )
    )
    filed = set(
        await db.scalars(
            select(WeeklyPlanItem.member_id)
            .where(WeeklyPlanItem.week_start == week_start)
            .distinct()
        )
    )
    updated = set(
        await db.scalars(
            select(WeeklyPlanItem.member_id)
            .where(
                WeeklyPlanItem.week_start == week_start,
                or_(
                    WeeklyPlanItem.status != "yet_to_start",
                    WeeklyPlanItem.achievement.isnot(None),
                ),
            )
            .distinct()
        )
    )
    return {
        "active": len(active),
        "filed": len(filed & active),
        "updated": len(updated & active),
    }

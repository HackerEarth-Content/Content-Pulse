"""List Jira keys held by more than one plan row.

    uv run python -m scripts.find_duplicate_jira_rows

Read-only. Update mirrors (`plan_item_id` set) share their plan row's key by
design and are ignored. Anything printed here is the same ticket counted more
than once — clean these up before `ix_items_jira_issue_key` can be made unique.
Exit code is 1 when duplicates exist, so it works as a cron check.
"""

from __future__ import annotations

import asyncio
import sys

from sqlalchemy import func, select

from core.database import Session
from core.orm import DailyEntry, EntryItem, Member


async def duplicates() -> list[tuple]:
    dup_keys = (
        select(EntryItem.jira_issue_key)
        .where(EntryItem.jira_issue_key.isnot(None), EntryItem.plan_item_id.is_(None))
        .group_by(EntryItem.jira_issue_key)
        .having(func.count() > 1)
    )
    async with Session() as db:
        return list(
            await db.execute(
                select(
                    EntryItem.jira_issue_key,
                    EntryItem.id,
                    DailyEntry.source,
                    DailyEntry.entry_date,
                    Member.display_name,
                    EntryItem.effort_minutes,
                )
                .join(DailyEntry, DailyEntry.id == EntryItem.entry_id)
                .join(Member, Member.id == DailyEntry.member_id)
                .where(
                    EntryItem.jira_issue_key.in_(dup_keys),
                    EntryItem.plan_item_id.is_(None),
                )
                .order_by(EntryItem.jira_issue_key, EntryItem.id)
            )
        )


async def main() -> int:
    rows = await duplicates()
    for key, item_id, source, on, who, effort in rows:
        print(f"{key}\titem {item_id}\t{source}\t{on}\t{who}\teffort={effort}")
    keys = {r[0] for r in rows}
    print(f"\n{len(keys)} duplicated key(s), {len(rows)} row(s)")
    return 1 if keys else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

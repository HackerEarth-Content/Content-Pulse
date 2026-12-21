"""Load Jira history into ContentOps.

    uv run python -m scripts.backfill_jira --dry-run
    uv run python -m scripts.backfill_jira --from 2026-05-04

Reads Jira, writes only our own database — no Jira write is ever issued from
here. Idempotent on `jira_issue_key`, so it doubles as the nightly incremental.

Imported issues become ordinary `entry_items` under one synthetic plan entry per
member per day. Every existing aggregate then works on the history unchanged —
they already group by member, task type, question type, customer and date.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import collections
from datetime import UTC, date, datetime, timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from core.config import settings
from core.database import Session
from core.dates import TZ
from core.orm import (
    DailyEntry,
    EntryItem,
    EntryItemStatusEvent,
    Member,
    MemberAlias,
    QuestionType,
    SyncCursor,
    entry_item_question_types,
    TaskType,
    pipeline_for,
)

CURSOR = "jira_backfill"
DEFAULT_FROM = date(2026, 5, 4)

# Minutes above this are almost certainly a typo — 3,600 means 60 hours on one
# ticket. Kept and flagged rather than dropped: deleting loses information,
# averaging loses the truth.
SUSPECT_OVER = 600

FIELDS = (
    "summary,created,updated,resolutiondate,resolution,priority,status,assignee,"
    "issuetype,duedate,customfield_10526,customfield_10230,customfield_10235,"
    "customfield_10233,customfield_10225,customfield_10521,customfield_10240,"
    # [CHART] Time in Status and Resolution SLA. Jira computes both; the
    # alternative is replaying every changelog ourselves.
    "customfield_10013,customfield_10530,labels,creator"
)
# Stamped by integrations.jira on every issue it creates; see `label_for`.
APP_LABEL_PREFIX = "cpulse-item-"

# `customfield_10529` (Time Taken to Resolve) and `customfield_10522` (Resolved
# On) look like they'd serve here and don't: 10529 returns negative values
# (-15058 on TCE-9120) and 10522 disagrees with `resolutiondate` by a month on
# the same issue. `resolutiondate` is the only timestamp that holds up.
# Native `worklog`/`timespent` is empty on all 1,200 issues — effort exists
# only in customfield_10526.

# Jira spells people differently from us. Confirmed mapping, not guesswork.
ALIASES = {
    "shivendra": "Shivendra",
    "shruti.jain": "Shruti Jain",
    "Niharika Kanakala": "Niharika K",
    "Vishal Reddy": "Vishal",
    "Yogesh Thakur": "Yogesh",
    "Archita Bhanja": "Archita",
    "sai.revanth": "sai.revanth",
    "Santhosh": "Santhosh",
    "Sreejith PV": "Sreejith PV",
}
# Present in Jira, wanted in ContentOps, no row yet.
CREATE_MEMBERS = ["Arpit Gupta", "Nishu Kumari", "Sreejith PV"]

# Jira lets an issue sit unassigned. Dropping those loses real effort from every
# total, so they land here and stay visible as work nobody owns.
UNASSIGNED = "Unassigned"

# Jira's status vocabulary -> ours.
STATUS_MAP = {
    "to do": "open",
    "open": "open",
    "backlog": "open",
    "in progress": "in_progress",
    "review": "in_progress",
    "blocked": "blocked",
    "on hold": "blocked",
    "done": "closed",
    "closed": "closed",
    "resolved": "closed",
    "invalid request": "closed",
}


def _auth() -> dict:
    token = base64.b64encode(
        f"{settings.JIRA_EMAIL}:{settings.JIRA_API_TOKEN}".encode()
    ).decode()
    return {"Authorization": f"Basic {token}", "Accept": "application/json"}


def _val(raw):
    if raw is None:
        return None
    if isinstance(raw, list):
        return next(
            (v.get("value") or v.get("name") for v in raw if isinstance(v, dict)), None
        )
    if isinstance(raw, dict):
        return raw.get("value") or raw.get("name")
    return raw


def _vals(raw) -> list[str]:
    """Question type is Jira's only multi-select field here — every other
    caller of `_val` wants just the first value, this one wants all of them."""
    if raw is None:
        return []
    if isinstance(raw, list):
        return [
            v.get("value") or v.get("name")
            for v in raw
            if isinstance(v, dict) and (v.get("value") or v.get("name"))
        ]
    if isinstance(raw, dict):
        name = raw.get("value") or raw.get("name")
        return [name] if name else []
    return [raw]


def _dt(raw: str | None) -> datetime | None:
    return datetime.fromisoformat(raw) if raw else None


def _naive(value: datetime | None) -> datetime | None:
    """Jira sends tz-aware timestamps; the columns are naive. Compare in UTC so
    a resolution never lands before its own creation on a timezone boundary."""
    if value is None:
        return None
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


def _time_in_status(raw: str | None, names: dict[str, str]) -> dict[str, int] | None:
    """Decode `statusId_*:*_count_*:*_millis_*|*_...` into {status: ms}.

    Verified against TCE-9216: 51m + 27m = 78m, versus 79m actual elapsed.
    Unknown ids keep their number rather than being dropped — a status renamed
    in Jira should show up as odd, not vanish.
    """
    if not raw:
        return None
    out: dict[str, int] = {}
    for part in raw.split("_*|*_"):
        bits = part.split("_*:*_")
        if len(bits) != 3:
            continue
        sid, _count, ms = bits
        if not ms.lstrip("-").isdigit():
            continue
        out[names.get(sid, f"status:{sid}")] = out.get(
            names.get(sid, f"status:{sid}"), 0
        ) + int(ms)
    return out or None


async def _status_names(c: httpx.AsyncClient) -> dict[str, str]:
    r = await c.get("/rest/api/3/status")
    return {s["id"]: s["name"] for s in r.json()} if r.status_code < 400 else {}


async def fetch(
    frm: date, since: datetime | None = None
) -> tuple[list[dict], dict[str, str]]:
    """TCE issues since `frm`, narrowed to those touched since `since`. GET only.

    Filtering on `updated` rather than `created` is what makes this usable as a
    frequent incremental: an issue created in May and edited yesterday is
    indistinguishable from an untouched one under a created-only filter, so
    every run re-read all 1,200 rows to find the ~15 that had changed — and
    reassignments and edited effort values drifted for as long as the run
    interval. `frm` stays as a floor so pre-May history never enters.
    """
    out: list[dict] = []
    token = None
    jql = f'project = TCE AND created >= "{frm.isoformat()}"'
    if since is not None:
        # Jira's JQL clock is minute-resolution; round down so an issue updated
        # inside the same minute as the last run isn't skipped.
        jql += f' AND updated >= "{since.strftime("%Y-%m-%d %H:%M")}"'
    jql += " ORDER BY created ASC"

    async with httpx.AsyncClient(
        base_url=settings.JIRA_BASE_URL, headers=_auth(), timeout=90
    ) as c:
        names = await _status_names(c)
        me = await c.get("/rest/api/3/myself")
        if me.status_code >= 400:
            raise RuntimeError(f"Jira /myself failed: HTTP {me.status_code}")
        my_id = me.json().get("accountId")
        while True:
            params = {"jql": jql, "maxResults": 100, "fields": FIELDS}
            if token:
                params["nextPageToken"] = token
            r = await c.get("/rest/api/3/search/jql", params=params)
            if r.status_code >= 400:
                raise RuntimeError(
                    f"Jira search failed: HTTP {r.status_code} {r.text[:200]}"
                )
            body = r.json()
            for issue in body.get("issues", []):
                f = issue["fields"]
                # Only our own creates may claim an item by label (see _app_item_id).
                f["_ours"] = (
                    bool(my_id) and (f.get("creator") or {}).get("accountId") == my_id
                )
            out += body.get("issues", [])
            token = body.get("nextPageToken")
            if body.get("isLast") or not token:
                return out, names


async def resolve_people(db, names: set[str], create_missing: bool) -> dict[str, int]:
    """Jira display name -> member id, via the alias table."""
    by_name = {
        n.strip().lower(): i
        for n, i in await db.execute(select(Member.display_name, Member.id))
    }
    aliases = {
        a.strip().lower(): m
        for a, m in await db.execute(select(MemberAlias.alias, MemberAlias.member_id))
    }

    for alias, target in ALIASES.items():
        if alias.lower() in aliases:
            continue
        if (member_id := by_name.get(target.strip().lower())) is not None:
            db.add(MemberAlias(alias=alias, member_id=member_id))
            aliases[alias.lower()] = member_id

    for name in [*CREATE_MEMBERS, UNASSIGNED]:
        if name.strip().lower() not in by_name:
            m = Member(
                display_name=name, role="content", is_placeholder=name == UNASSIGNED
            )
            db.add(m)
            await db.flush()
            by_name[name.strip().lower()] = m.id
    await db.flush()

    resolved, unmatched = {}, []
    for name in names:
        key = name.strip().lower()
        if (mid := aliases.get(key) or by_name.get(key)) is not None:
            resolved[name] = mid
        elif create_missing:
            m = Member(display_name=name, role="content", is_active=False)
            db.add(m)
            await db.flush()
            resolved[name] = by_name[key] = m.id
            print(f"  + inactive member from Jira: {name!r}")
        else:
            unmatched.append(name)
    if unmatched:
        print(f"  unmatched assignees (skipped): {sorted(unmatched)}")
    return resolved


async def _lookup(db, model, name: str | None, cache: dict) -> int | None:
    """Exact match first, then case/whitespace-insensitive, before creating a
    new row — Jira's picklist label and our stored name have drifted before
    (`Other` vs `Others`), and matching only the exact string turned every
    such drift into a silent duplicate that got tagged onto the ticket
    instead of the name everyone actually uses (see integrations.jira._find_option,
    which already does this on the outbound side)."""
    if not (name := (name or "").strip()) or name.upper() == "NA":
        return None
    if name not in cache:
        folded = name.casefold()
        matched = next((n for n in cache if n.strip().casefold() == folded), None)
        if matched is not None:
            cache[name] = cache[matched]
        else:
            row = model(name=name, sort_order=900)
            db.add(row)
            await db.flush()
            cache[name] = row.id
            print(f"  + {model.__tablename__}: {name!r}")
    return cache[name]


async def _sync_question_types(db, item: EntryItem, f: dict, cache: dict) -> None:
    """Replace the item's question types with whatever Jira currently has —
    covers both first import and `--refresh`, so an edit made in Jira after
    the initial sync isn't stuck forever."""
    # Jira can list the same option twice, or two spellings that `_lookup`'s
    # casefold match collapses to the same id — either way the same id must
    # not be inserted twice, since (entry_item_id, question_type_id) is a
    # primary key. A genexpr can't do the lookup here: an `await` inside a
    # bare generator expression (unlike inside a list comprehension) compiles
    # to an async generator even with a plain `for`, and dict.fromkeys() can't
    # iterate that synchronously.
    seen: set[int] = set()
    ids: list[int] = []
    for name in _vals(f.get("customfield_10235")):
        qid = await _lookup(db, QuestionType, name, cache)
        if qid is not None and qid not in seen:
            seen.add(qid)
            ids.append(qid)
    await db.execute(
        entry_item_question_types.delete().where(
            entry_item_question_types.c.entry_item_id == item.id
        )
    )
    if ids:
        # ON CONFLICT DO NOTHING, not a plain insert: the same issue can show up
        # twice in one incremental page (Jira's `updated` filter can re-match a
        # ticket mid-fetch), and the delete above doesn't protect against that —
        # the second pass's insert races the first pass's, both in-flight in the
        # same transaction, and hits this table's (entry_item_id, question_type_id)
        # primary key.
        await db.execute(
            pg_insert(entry_item_question_types)
            .values(
                [{"entry_item_id": item.id, "question_type_id": qid} for qid in ids]
            )
            .on_conflict_do_nothing()
        )


def _apply_jira_owned(item, f: dict, jira_status: str, names: dict) -> None:
    """Fields only Jira knows — safe to write onto a row the app created.

    Effort is Jira's too, but only taken when Jira has a value and the row
    has no unsynced local write of its own (a pending push would otherwise
    have its fresh minutes reverted to Jira's stale ones).
    """
    eff = f.get("customfield_10526")
    if eff is not None and getattr(item, "jira_state", "ok") in ("ok", "none"):
        item.effort_minutes = int(eff)
        item.effort_suspect = int(eff) > SUSPECT_OVER
    item.request_type = _val(f.get("customfield_10240"))
    item.external_issue_type = f["issuetype"]["name"].strip()
    item.external_status = jira_status
    item.external_created_at = _naive(_dt(f.get("created")))
    item.resolved_at = _naive(_dt(f.get("resolutiondate")))
    item.resolution = _val(f.get("resolution"))
    item.priority = _val(f.get("priority"))
    sla = _val(f.get("customfield_10530"))
    item.sla_met = None if sla is None else (sla.strip().lower() == "met")
    item.time_in_status = _time_in_status(f.get("customfield_10013"), names)


def _apply(item, f: dict, status: str, jira_status: str, names: dict) -> None:
    """Every field, for rows the sync itself owns (imported from Jira).

    Shared by the insert and the refresh paths deliberately. They used to set
    overlapping-but-different subsets, which is how effort stayed stale on
    already-imported rows while looking correct on new ones. Rows the app
    created get only `_apply_jira_owned`: notes, customer, pipeline, status
    and due date are the app's, and overwriting them is how a ticket's notes
    became its Jira title ten minutes after saving.
    """
    _apply_jira_owned(item, f, jira_status, names)
    eff = f.get("customfield_10526")
    minutes = int(eff) if eff is not None else None
    item.effort_minutes = minutes
    item.effort_suspect = bool(minutes and minutes > SUSPECT_OVER)
    item.status = status
    item.customer = _val(f.get("customfield_10225")) or None
    item.pipeline = pipeline_for(f["issuetype"]["name"])
    item.notes = (f.get("summary") or "")[:2000] or None
    item.due_at = date.fromisoformat(f["duedate"]) if f.get("duedate") else None


def _app_item_id(f: dict) -> int | None:
    """The app item an issue was created for, from its `cpulse-item-<id>` label.

    Ignored unless this app's account created the issue (`_ours`, set in
    `fetch`): anyone can add a label, and attaching an outsider's issue would
    give it a member's item."""
    if not f.get("_ours"):
        return None
    for label in f.get("labels") or []:
        if (
            label.startswith(APP_LABEL_PREFIX)
            and label[len(APP_LABEL_PREFIX) :].isdigit()
        ):
            return int(label[len(APP_LABEL_PREFIX) :])
    return None


async def _rows(db, where) -> dict[int, tuple]:
    """Plan rows (not update mirrors) matching `where`, by item id, with the
    entry fields the refresh needs."""
    rows = await db.execute(
        select(
            EntryItem, DailyEntry.source, DailyEntry.member_id, DailyEntry.entry_date
        )
        .join(DailyEntry, DailyEntry.id == EntryItem.entry_id)
        .where(where, EntryItem.plan_item_id.is_(None))
    )
    return {r[0].id: tuple(r) for r in rows}


async def _sync_owned(db, item_ids: list[int]) -> set[int]:
    """Items this sync imported, as opposed to ones the app created.

    Not just "entry source is jira": filing a web plan onto a day that held
    synced tickets turns that entry's source to 'web', but its imported rows
    are still Jira's. The sync writes their creation event with source 'jira'.
    """
    if not item_ids:
        return set()
    sync_entries = select(DailyEntry.id).where(DailyEntry.source == "jira")
    return {
        i
        for (i,) in await db.execute(
            select(EntryItem.id).where(
                EntryItem.id.in_(item_ids),
                EntryItem.entry_id.in_(sync_entries)
                | EntryItem.id.in_(
                    select(EntryItemStatusEvent.entry_item_id).where(
                        EntryItemStatusEvent.entry_item_id.in_(item_ids),
                        EntryItemStatusEvent.source == "jira",
                        EntryItemStatusEvent.from_status.is_(None),
                    )
                ),
            )
        )
    }


async def _entry_for(db, entries: dict, member_id: int, on: date, stats) -> int:
    """The synthetic plan entry holding `member_id`'s issues for `on`."""
    entry_id = entries.get((member_id, on))
    if entry_id is None:
        entry = DailyEntry(
            member_id=member_id,
            entry_date=on,
            kind="plan",
            source="jira",
            idempotency_key=f"jira:{member_id}:{on.isoformat()}",
        )
        db.add(entry)
        await db.flush()
        entries[(member_id, on)] = entry_id = entry.id
        stats["entries_created"] += 1
    return entry_id


async def run(
    frm: date,
    dry_run: bool,
    create_missing: bool,
    refresh: bool = False,
    incremental: bool = False,
) -> dict:
    started = datetime.now(UTC).replace(tzinfo=None)
    since = None
    if incremental:
        async with Session() as db:
            cursor = await db.get(SyncCursor, CURSOR)
        if cursor is not None and cursor.last_synced_at is not None:
            # Overlap the window. Jira's `updated` is minute-resolution and a
            # run takes time, so an issue edited mid-run would otherwise fall
            # into the gap between "fetched" and "cursor written".
            since = _naive(cursor.last_synced_at) - timedelta(minutes=10)

    issues, status_names = await fetch(frm, since)
    print(
        f"fetched {len(issues)} issues since {frm}"
        + (f", updated since {since:%Y-%m-%d %H:%M}" if since else "")
    )

    by_type = collections.Counter(i["fields"]["issuetype"]["name"] for i in issues)
    print("  " + ", ".join(f"{k}={v}" for k, v in by_type.most_common()))

    async with Session() as db:
        names = {
            (i["fields"].get("assignee") or {}).get("displayName") or UNASSIGNED
            for i in issues
        }
        people = await resolve_people(db, names, create_missing)

        task_cache = {
            n: i for n, i in await db.execute(select(TaskType.name, TaskType.id))
        }
        question_cache = {
            n: i
            for n, i in await db.execute(select(QuestionType.name, QuestionType.id))
        }
        other_id = task_cache.get("Others") or task_cache.get("Other")

        # Only the fetched keys, not the whole table: the incremental run
        # usually fetches a handful, and this used to load every key ever.
        keys = [i["key"] for i in issues]
        seen = {
            k
            for (k,) in await db.execute(
                select(EntryItem.jira_issue_key).where(
                    EntryItem.jira_issue_key.in_(keys)
                )
            )
        }
        # The plan row per key (mirrors share the key and are never refreshed).
        known = await _rows(db, EntryItem.jira_issue_key.in_(keys))
        known = {row[0].jira_issue_key: row for row in known.values()}
        # Issues this app created, by the item id in their label.
        labelled = await _rows(
            db,
            EntryItem.id.in_(
                {i for i in (_app_item_id(x["fields"]) for x in issues) if i}
            ),
        )
        sync_owned = await _sync_owned(db, [r[0].id for r in known.values()])
        # One synthetic plan per member per day holds that day's issues.
        entries = {
            (m, d): i
            for m, d, i in await db.execute(
                select(
                    DailyEntry.member_id, DailyEntry.entry_date, DailyEntry.id
                ).where(DailyEntry.kind == "plan")
            )
        }

        stats = collections.Counter()
        for issue in issues:
            f = issue["fields"]
            key = issue["key"]
            jira_status = _val(f.get("status")) or "To Do"
            status = STATUS_MAP.get(jira_status.strip().lower(), "open")

            who = (f.get("assignee") or {}).get("displayName")
            if who is None:
                # Unassigned work still happened; park it on a placeholder member
                # rather than dropping it silently from every total.
                who = UNASSIGNED
            if who not in people:
                stats["skipped_no_member"] += 1
                continue
            member_id = people[who]
            # The team's calendar day, not UTC's: a 09:00 IST ticket is 03:30
            # UTC, and an 04:00 IST one used to land on the previous day.
            on = _dt(f["created"]).astimezone(TZ).date()

            app_id = _app_item_id(f)
            if key not in seen and app_id in labelled:
                # Created by this app, but the create's response was lost so
                # the item never got its key. Attach it to that item — a new
                # row would be the same ticket counted twice.
                item = labelled[app_id][0]
                if item.jira_issue_key is None:
                    if not dry_run:
                        item.jira_issue_key = key
                        item.jira_issue_url = f"{settings.JIRA_BASE_URL}/browse/{key}"
                        item.jira_state, item.jira_op, item.jira_error = (
                            "ok",
                            None,
                            None,
                        )
                        _apply_jira_owned(item, f, jira_status, status_names)
                    seen.add(key)
                    stats["attached"] += 1
                else:
                    # A second ticket for an item that already has one: a
                    # duplicate in Jira, not extra work. Reported, not imported.
                    print(f"  duplicate of {item.jira_issue_key}: {key}")
                    stats["duplicate_skipped"] += 1
                continue

            if key in seen:
                # --refresh re-reads what Jira may have changed since import,
                # rather than forcing a wipe and full reload.
                if refresh and not dry_run and key in known:
                    item, _source, entry_member, entry_date = known[key]
                    if item.id not in sync_owned:
                        _apply_jira_owned(item, f, jira_status, status_names)
                        stats["refreshed"] += 1
                        continue
                    _apply(item, f, status, jira_status, status_names)
                    await _sync_question_types(db, item, f, question_cache)
                    # Reassignment in Jira used to leave the item filed
                    # under the original assignee forever: refresh updated
                    # effort and status but never which member's entry the
                    # row hung off. That is why 11 of Shruti's tickets and
                    # 5 of Shivendra's sat on the wrong person while their
                    # effort totals matched Jira exactly.
                    if entry_member != member_id:
                        item.entry_id = await _entry_for(
                            db, entries, member_id, entry_date, stats
                        )
                        stats["reassigned"] += 1
                    stats["refreshed"] += 1
                else:
                    stats["already_present"] += 1
                continue

            effort = f.get("customfield_10526")
            minutes = int(effort) if effort is not None else None

            if dry_run:
                stats["would_import"] += 1
                if minutes and minutes > SUSPECT_OVER:
                    stats["suspect_effort"] += 1
                continue

            entry_id = await _entry_for(db, entries, member_id, on, stats)
            raw_task_type = _val(f.get("customfield_10230"))
            task_type_id = await _lookup(db, TaskType, raw_task_type, task_cache)
            if task_type_id is None and raw_task_type:
                # Jira's picklist drifted from our seeded TaskType names — falling
                # back to "Others" silently hides that drift, so print it instead.
                print(
                    f"  no TaskType matches Jira task type {raw_task_type!r} on {key}, using Others"
                )
            item = EntryItem(
                entry_id=entry_id,
                task_type_id=task_type_id or other_id,
                count=f.get("customfield_10233")
                and int(f["customfield_10233"])
                or None,
                jira_issue_key=key,
                jira_issue_url=f"{settings.JIRA_BASE_URL}/browse/{key}",
                jira_state="ok",
            )
            _apply(item, f, status, jira_status, status_names)
            db.add(item)
            await db.flush()
            await _sync_question_types(db, item, f, question_cache)
            db.add(
                EntryItemStatusEvent(
                    entry_item_id=item.id,
                    to_status=status,
                    source="jira",
                    changed_at=_naive(
                        _dt(f.get("resolutiondate")) or _dt(f["created"])
                    ),
                )
            )
            stats["imported"] += 1
            if item.effort_suspect:
                stats["suspect_effort"] += 1

        if not dry_run:
            # Stamped with when the fetch *started*, not when it finished —
            # anything edited while the run was in flight is then inside the
            # next window rather than skipped over.
            row = await db.get(SyncCursor, CURSOR)
            if row is None:
                db.add(SyncCursor(key=CURSOR, last_synced_at=started, last_status="ok"))
            else:
                row.last_synced_at, row.last_status, row.last_error = (
                    started,
                    "ok",
                    None,
                )
            await db.commit()
        else:
            await db.rollback()

    print("\n  " + "\n  ".join(f"{k}: {v}" for k, v in sorted(stats.items())))
    return dict(stats)


# Opening the dashboard triggers a sync, so every person who signs in calls it,
# usually at the same time each morning. A run that finished within the
# cooldown is enough for everyone; `force` (the topbar button) skips it.
SYNC_COOLDOWN = timedelta(minutes=5)


async def cooldown_left(force: bool = False) -> bool:
    """True when a run finished recently enough that another is pointless."""
    if force:
        return False
    async with Session() as db:
        cursor = await db.get(SyncCursor, CURSOR)
    last = cursor.last_synced_at if cursor else None
    return bool(last) and datetime.now(UTC).replace(tzinfo=None) - last < SYNC_COOLDOWN


async def sync_history(force: bool = False) -> dict:
    """The incremental history sync, as both the 10-minute job and the
    on-demand button run it. One run at a time across both (and across
    processes) via `sync_run`, which also records running/ok/error on the
    `jira_backfill` cursor for the UI."""
    from core.sync_state import sync_run

    if await cooldown_left(force):
        return {"started": False, "reason": "cooldown"}
    async with sync_run(CURSOR) as started:
        if not started:
            return {"started": False, "reason": "running"}
        result = await run(
            DEFAULT_FROM,
            dry_run=False,
            create_missing=True,
            refresh=True,
            incremental=True,
        )
    return {"started": True, **result}


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="frm", default=DEFAULT_FROM.isoformat())
    ap.add_argument(
        "--dry-run", action="store_true", help="report what would happen, write nothing"
    )
    ap.add_argument(
        "--refresh",
        action="store_true",
        help="update already-imported rows with newly captured fields",
    )
    ap.add_argument(
        "--create-missing-members",
        action="store_true",
        help="unknown Jira assignees become inactive members instead of skipping",
    )
    ap.add_argument(
        "--incremental",
        action="store_true",
        help="only fetch issues updated since the last run",
    )
    args = ap.parse_args()
    await run(
        date.fromisoformat(args.frm),
        args.dry_run,
        args.create_missing_members,
        args.refresh,
        args.incremental,
    )


if __name__ == "__main__":
    asyncio.run(main())

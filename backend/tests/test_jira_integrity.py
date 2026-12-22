"""Duplicate tickets, the history sync's overwrites, retries and sync state.

Each test is one of the P0 defects in REDESIGN_PLAN.md (D1-D20, S1-S5). Jira is
a MockTransport throughout; nothing leaves the process.
"""

import asyncio
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from core.config import settings
from core.database import Session
from core.orm import (
    DailyEntry,
    EntryItem,
    EntryItemStatusEvent,
    IntegrationSetting,
    Member,
    SyncCursor,
)
from core.sync_state import reconcile_stale_runs, sync_run
from integrations import jira
from scripts import backfill_jira as bf

DAY = "2030-09-10"


def transport(handler):
    return lambda: httpx.AsyncClient(
        base_url="https://jira.test", transport=httpx.MockTransport(handler), timeout=5
    )


@pytest.fixture(autouse=True)
def creds(monkeypatch):
    monkeypatch.setattr(settings, "JIRA_EMAIL", "bot@example.com")
    monkeypatch.setattr(settings, "JIRA_API_TOKEN", "token")
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "https://jira.test")
    monkeypatch.setattr(settings, "INTAKE_TOKEN", "s3cret")
    monkeypatch.setattr(settings, "JIRA_WRITES_ENABLED", True)


@pytest_asyncio.fixture(autouse=True)
async def cached_options():
    """Same seed as test_integrations, insert-only, so neither file clobbers
    the row the other relies on."""
    async with Session() as db:
        if await db.get(IntegrationSetting, "jira_options:Content Tasks") is None:
            db.add(
                IntegrationSetting(
                    key="jira_options:Content Tasks",
                    value={
                        "task_type": {
                            "Internal meeting": "10235",
                            "Documentation": "10240",
                        },
                        "question_type": {"SQL": "10247"},
                    },
                )
            )
            await db.commit()


@pytest_asyncio.fixture(autouse=True)
async def no_real_jira(monkeypatch):
    """Anything the request path queues in the background must not reach a
    real client before a test installs its own mock."""
    monkeypatch.setattr(
        jira, "_client", transport(lambda r: httpx.Response(500, json={}))
    )


async def _item(member, task_type, **cols) -> int:
    """A plan row on DAY, inserted directly so no background push races the test."""
    async with Session() as db:
        entry = await db.scalar(
            select(DailyEntry).where(
                DailyEntry.member_id == member,
                DailyEntry.entry_date == date.fromisoformat(DAY),
                DailyEntry.kind == "plan",
            )
        )
        if entry is None:
            entry = DailyEntry(
                member_id=member,
                entry_date=date.fromisoformat(DAY),
                kind="plan",
                source=cols.pop("source", "web"),
            )
            db.add(entry)
            await db.flush()
        item = EntryItem(
            entry_id=entry.id,
            task_type_id=task_type,
            notes=cols.pop("notes", "app notes"),
            due_at=date.fromisoformat(DAY),
            **cols,
        )
        db.add(item)
        await db.commit()
        return item.id


async def _get(item_id) -> EntryItem:
    async with Session() as db:
        return await db.get(EntryItem, item_id)


# ── D1: duplicate tickets ────────────────────────────────────────────────────


async def test_concurrent_pushes_create_one_ticket(member, task_type, monkeypatch):
    """The request's background push, the sweep and an admin retry used to
    race into three tickets for one item."""
    item_id = await _item(member, task_type, jira_wanted=True, jira_state="pending")
    creates = []

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/rest/api/3/issue":
            creates.append(request)
            await asyncio.sleep(0.05)  # Jira is slow; the others arrive meanwhile
            return httpx.Response(201, json={"key": "TCE-901"})
        return httpx.Response(200, json={"issues": []})

    monkeypatch.setattr(jira, "_client", transport(handler))
    await asyncio.gather(*(jira.push_item(item_id) for _ in range(4)))

    assert len(creates) == 1
    item = await _get(item_id)
    assert item.jira_issue_key == "TCE-901" and item.jira_state == "ok"
    sent = httpx.Response(200, content=creates[0].content).json()["fields"]
    assert sent["labels"] == [f"cpulse-item-{item_id}"]


async def test_lost_create_response_is_adopted_not_recreated(
    member, task_type, monkeypatch
):
    """Jira made the issue but answered 502. The POST is not retried (that was
    a second ticket), and the next attempt finds it by its label."""
    item_id = await _item(member, task_type, jira_wanted=True, jira_state="pending")
    posts, created = [], []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            posts.append(request)
            created.append("TCE-902")
            return httpx.Response(502, text="bad gateway")
        if request.url.path == "/rest/api/3/search/jql":
            jql = request.url.params["jql"]
            assert "creator = currentUser()" in jql and "project = " in jql
            assert f'labels = "cpulse-item-{item_id}"' in jql
            return httpx.Response(200, json={"issues": [{"key": k} for k in created]})
        return httpx.Response(200, json={})

    monkeypatch.setattr(jira, "_client", transport(handler))
    await jira.push_item(item_id)
    item = await _get(item_id)
    assert len(posts) == 1, "a 5xx on create must not be retried"
    assert item.jira_state == "failed" and item.jira_op == "create"
    assert item.jira_issue_key is None

    await jira.push_item(item_id)
    item = await _get(item_id)
    assert len(posts) == 1, "the retry adopted the existing issue"
    assert item.jira_issue_key == "TCE-902" and item.jira_state == "ok"


async def test_get_is_still_retried_on_5xx(monkeypatch):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(503 if len(calls) < 2 else 200, json={})

    async def no_sleep(_):
        return None

    monkeypatch.setattr(jira.asyncio, "sleep", no_sleep)
    async with transport(handler)() as c:
        r = await jira._send(c, "GET", "/rest/api/3/issue/TCE-1")
    assert r.status_code == 200 and len(calls) == 2


async def test_sweep_reclaims_a_stale_create_claim(member, task_type, monkeypatch):
    stale = await _item(member, task_type, jira_wanted=True, jira_state="creating")
    fresh = await _item(member, task_type, jira_wanted=True, jira_state="creating")
    async with Session() as db:
        await db.execute(
            update(EntryItem)
            .where(EntryItem.id == stale)
            .values(updated_at=func.now() - timedelta(minutes=20))
        )
        await db.commit()

    called = []

    async def record(item_id):
        called.append(item_id)

    monkeypatch.setattr(jira, "push_item", record)
    await jira.sweep_pending(limit=500)

    assert (await _get(stale)).jira_state == "pending"
    assert (await _get(fresh)).jira_state == "creating", "still in flight"
    assert fresh not in called


async def test_repeat_post_with_the_same_key_returns_the_original(
    client, member, task_type
):
    body = {
        "member_id": member,
        "entry_date": DAY,
        "idempotency_key": f"plan-{member}-retry",
        "items": [{"task_type_id": task_type, "notes": "once", "due_at": DAY}],
    }
    first = await client.post("/api/entries/plans", json=body)
    again = await client.post("/api/entries/plans", json=body)
    assert first.status_code == 201 and again.status_code == 200
    assert again.json()["id"] == first.json()["id"]

    update_body = {
        "member_id": member,
        "entry_date": DAY,
        "idempotency_key": f"update-{member}-retry",
        "extra_items": [{"task_type_id": task_type, "notes": "x", "due_at": DAY}],
    }
    u1 = await client.post("/api/entries/updates", json=update_body)
    u2 = await client.post("/api/entries/updates", json=update_body)
    assert (u1.status_code, u2.status_code) == (201, 200)
    assert u1.json()["id"] == u2.json()["id"]
    async with Session() as db:
        n = await db.scalar(
            select(func.count())
            .select_from(DailyEntry)
            .where(DailyEntry.member_id == member, DailyEntry.kind == "update")
        )
    assert n == 1


# ── D2 / D1 / Z2: the history sync ───────────────────────────────────────────


def _issue(key, **fields):
    base = {
        "summary": "Jira's own title",
        "created": "2030-09-10T05:00:00.000+0000",
        "updated": "2030-09-10T05:00:00.000+0000",
        "resolutiondate": None,
        "status": {"name": "Done"},
        "assignee": None,
        "issuetype": {"name": "Content Requests"},
        "duedate": "2030-12-31",
        "customfield_10526": 120,
        "customfield_10225": None,
        "labels": [],
        "_ours": True,
    }
    return {"key": key, "fields": base | fields}


@pytest_asyncio.fixture
async def history(monkeypatch):
    """Feed `run` a fixed set of issues, and clean up what it imports."""
    issues: list[dict] = []

    async def fake_fetch(frm, since=None):
        return issues, {}

    monkeypatch.setattr(bf, "fetch", fake_fetch)
    yield issues
    async with Session() as db:
        keys = [i["key"] for i in issues]
        await db.execute(
            delete(EntryItem).where(
                EntryItem.jira_issue_key.in_(keys),
                EntryItem.entry_id.in_(
                    select(DailyEntry.id).where(DailyEntry.source == "jira")
                ),
            )
        )
        await db.commit()


async def test_refresh_leaves_app_owned_fields_alone(member, task_type, history):
    item_id = await _item(
        member,
        task_type,
        notes="what I wrote",
        customer="Entri",
        status="in_progress",
        jira_wanted=True,
        jira_state="ok",
        jira_issue_key="TCE-910",
    )
    history.append(_issue("TCE-910", customfield_10225={"value": "Other Co"}))
    await bf.run(bf.DEFAULT_FROM, dry_run=False, create_missing=True, refresh=True)

    item = await _get(item_id)
    assert item.notes == "what I wrote"
    assert item.customer == "Entri"
    assert item.status == "in_progress"
    assert item.due_at == date.fromisoformat(DAY)
    assert item.effort_minutes == 120, "Jira-owned fields still refresh"
    assert item.external_status == "Done"


async def test_labelled_issue_attaches_to_its_item(member, task_type, history):
    item_id = await _item(member, task_type, jira_wanted=True, jira_state="failed")
    history.append(_issue("TCE-911", labels=[f"cpulse-item-{item_id}"]))
    stats = await bf.run(
        bf.DEFAULT_FROM, dry_run=False, create_missing=True, refresh=True
    )

    item = await _get(item_id)
    assert stats.get("attached") == 1 and not stats.get("imported")
    assert item.jira_issue_key == "TCE-911" and item.jira_state == "ok"
    async with Session() as db:
        rows = await db.scalar(
            select(func.count()).where(EntryItem.jira_issue_key == "TCE-911")
        )
    assert rows == 1, "no second row for the same ticket"


async def test_outsiders_label_does_not_attach(member, task_type, history):
    """Anyone can label an issue; only one this app created may claim an item."""
    item_id = await _item(member, task_type, jira_wanted=True, jira_state="failed")
    history.append(_issue("TCE-913", labels=[f"cpulse-item-{item_id}"], _ours=False))
    stats = await bf.run(
        bf.DEFAULT_FROM, dry_run=False, create_missing=True, refresh=True
    )
    item = await _get(item_id)
    assert not stats.get("attached")
    assert item.jira_issue_key is None


async def test_import_dates_by_the_team_day_and_parks_unassigned(history):
    # 20:00 UTC on the 9th is 01:30 IST on the 10th.
    history.append(_issue("TCE-912", created="2030-09-09T20:00:00.000+0000"))
    await bf.run(bf.DEFAULT_FROM, dry_run=False, create_missing=True, refresh=True)
    async with Session() as db:
        on, placeholder = (
            await db.execute(
                select(DailyEntry.entry_date, Member.is_placeholder)
                .join(EntryItem, EntryItem.entry_id == DailyEntry.id)
                .join(Member, Member.id == DailyEntry.member_id)
                .where(EntryItem.jira_issue_key == "TCE-912")
            )
        ).one()
    assert on == date(2030, 9, 10)
    assert placeholder is True


# ── D3 / S3 / S4 / S5 / D7: what gets pushed, and retries ───────────────────


async def test_filing_a_plan_over_synced_tickets_leaves_them_alone(
    client, member, task_type, monkeypatch
):
    await _item(
        member,
        task_type,
        source="jira",
        jira_state="ok",
        jira_issue_key="TCE-920",
        status="closed",
    )
    pushed = []

    async def record(*args, **kw):
        pushed.append(args)

    monkeypatch.setattr(jira, "push_status", record)
    r = await client.post(
        "/api/entries/plans",
        json={
            "member_id": member,
            "entry_date": DAY,
            "items": [{"task_type_id": task_type, "notes": "new", "due_at": DAY}],
        },
    )
    assert r.status_code == 201
    assert pushed == [], "the synced ticket must not be transitioned or commented"
    synced = next(i for i in r.json()["items"] if i["jira_issue_key"] == "TCE-920")
    assert synced["jira_state"] == "ok"


async def test_status_change_shows_pending_until_jira_answers(
    client, member, task_type, monkeypatch
):
    item_id = await _item(member, task_type, jira_state="ok", jira_issue_key="TCE-921")

    async def noop(*args, **kw):
        return None

    monkeypatch.setattr(jira, "push_status", noop)
    r = await client.patch(
        f"/api/entry-items/{item_id}", json={"status": "in_progress"}
    )
    assert r.status_code == 200
    assert r.json()["jira_state"] == "pending"
    assert r.json()["jira_op"] == "transition"


async def test_failed_ops_are_retried_as_the_same_op(member, task_type, monkeypatch):
    fields = await _item(
        member,
        task_type,
        jira_state="failed",
        jira_op="fields",
        jira_issue_key="TCE-922",
    )
    move = await _item(
        member,
        task_type,
        status="closed",
        jira_state="failed",
        jira_op="transition",
        jira_issue_key="TCE-923",
    )
    link = await _item(
        member,
        task_type,
        jira_state="ok",
        jira_op="link",
        jira_error="Created but not linked",
        jira_issue_key="TCE-924",
    )
    calls = []

    async def rec(name):
        async def f(*args, **kw):
            calls.append((name, *args, *kw.values()))

        return f

    monkeypatch.setattr(jira, "push_fields", await rec("fields"))
    monkeypatch.setattr(jira, "push_status", await rec("status"))
    monkeypatch.setattr(jira, "push_link", await rec("link"))
    await jira.sweep_pending(limit=500, include_failed=True)

    assert ("fields", fields) in calls
    assert ("status", move, "closed") in calls, "no note: the comment isn't re-posted"
    assert ("link", link) in calls


async def test_transition_failure_records_its_op(member, task_type, monkeypatch):
    item_id = await _item(member, task_type, jira_state="ok", jira_issue_key="TCE-925")
    monkeypatch.setattr(
        jira,
        "_client",
        transport(lambda r: httpx.Response(200, json={"transitions": []})),
    )
    await jira.push_status(item_id, "in_progress")
    item = await _get(item_id)
    assert item.jira_state == "failed" and item.jira_op == "transition"


async def test_deferred_items_are_swept_once_writes_are_on(
    member, task_type, monkeypatch
):
    item_id = await _item(
        member, task_type, jira_wanted=True, jira_state="deferred", jira_op="create"
    )
    called = []

    async def record(i):
        called.append(i)

    monkeypatch.setattr(jira, "push_item", record)
    monkeypatch.setattr(settings, "JIRA_WRITES_ENABLED", False)
    await jira.sweep_pending(limit=500)
    assert item_id not in called
    monkeypatch.setattr(settings, "JIRA_WRITES_ENABLED", True)
    await jira.sweep_pending(limit=500)
    assert item_id in called


async def test_item_retry_dispatches_the_failed_op(
    client, member, task_type, monkeypatch
):
    unwanted = await _item(member, task_type)
    r = await client.post(f"/api/entry-items/{unwanted}/jira")
    assert r.status_code == 409, "no ticket nobody opted into"

    failed = await _item(
        member,
        task_type,
        jira_state="failed",
        jira_op="fields",
        jira_issue_key="TCE-926",
    )
    calls = []

    async def record(item_id):
        calls.append(item_id)

    monkeypatch.setattr(jira, "push_fields", record)
    r = await client.post(f"/api/entry-items/{failed}/jira")
    assert r.status_code == 200 and r.json()["queued"] is True
    assert calls == [failed]
    assert (await _get(failed)).jira_state == "pending"


# ── D13: the option cache ────────────────────────────────────────────────────


async def test_option_cache_refresh_upserts_without_committing(monkeypatch):
    def handler(request):
        if request.url.path.endswith("/issuetypes"):
            return httpx.Response(
                200, json={"issueTypes": [{"name": "Content Tasks", "id": "1"}]}
            )
        return httpx.Response(
            200,
            json={
                "fields": [
                    {
                        "fieldId": "customfield_10230",
                        "allowedValues": [{"value": "A", "id": "9"}],
                    }
                ]
            },
        )

    cfg = {**jira.DEFAULTS}
    async with Session() as db, transport(handler)() as c:
        # Twice: the second refresh hits the existing row, which the old
        # delete+insert-and-commit raced on.
        await jira.option_ids(db, c, cfg, "Content Tasks", force_refresh=True)
        value = await jira.option_ids(db, c, cfg, "Content Tasks", force_refresh=True)
        assert db.in_transaction(), "the helper must leave committing to its caller"
        await db.rollback()  # leave the shared cache row as other tests seeded it
    assert value["task_type"] == {"A": "9"}


# ── D4 / S1 / S2: one sync at a time, with visible state ─────────────────────


async def test_sync_run_lets_one_run_through_and_records_state():
    key = "pytest_sync_state"
    async with sync_run(key) as first:
        assert first is True
        async with sync_run(key) as second:
            assert second is False, "the lock is held"
        async with Session() as db:
            row = await db.get(SyncCursor, key)
            assert row.last_status == "running" and row.started_at is not None

    async with Session() as db:
        assert (await db.get(SyncCursor, key)).last_status == "ok"

    with pytest.raises(RuntimeError):
        async with sync_run(key) as started:
            assert started
            raise RuntimeError("redash down")
    async with Session() as db:
        row = await db.get(SyncCursor, key)
        assert row.last_status == "error" and row.last_error == "redash down"


async def test_dead_runs_are_cleared_and_live_ones_left_alone():
    async def status(key):
        async with Session() as db:
            return (await db.get(SyncCursor, key)).last_status

    live, dead = "pytest_sync_live", "pytest_sync_dead"
    async with Session() as db:
        await db.merge(SyncCursor(key=dead, last_status="running"))
        await db.commit()
    async with sync_run(live):
        await reconcile_stale_runs()
        assert await status(live) == "running"
        assert await status(dead) == "error"


async def test_cancelled_sync_records_error_and_reraises():
    key, entered = "pytest_sync_cancel", asyncio.Event()

    async def run():
        async with sync_run(key):
            entered.set()
            await asyncio.sleep(60)

    task = asyncio.create_task(run())
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    async with Session() as db:
        assert (await db.get(SyncCursor, key)).last_status == "error"


@pytest_asyncio.fixture
async def jira_cursor():
    async def set_last(when):
        async with Session() as db:
            await db.merge(
                SyncCursor(key=bf.CURSOR, last_synced_at=when, last_status="ok")
            )
            await db.commit()

    yield set_last
    async with Session() as db:
        await db.execute(delete(SyncCursor).where(SyncCursor.key == bf.CURSOR))
        await db.commit()


async def test_history_sync_cooldown_force_and_errors(monkeypatch, jira_cursor):
    runs = []

    async def fake_run(*args, **kw):
        runs.append(kw)
        return {"imported": 0}

    monkeypatch.setattr(bf, "run", fake_run)
    await jira_cursor(datetime.now(UTC).replace(tzinfo=None))

    assert await bf.sync_history() == {"started": False, "reason": "cooldown"}
    assert (await bf.sync_history(force=True))["started"] is True, "S1"
    assert len(runs) == 1

    async def broken(*args, **kw):
        raise RuntimeError("401 from Jira")

    monkeypatch.setattr(bf, "run", broken)
    with pytest.raises(RuntimeError):
        await bf.sync_history(force=True)
    async with Session() as db:
        row = await db.get(SyncCursor, bf.CURSOR)
    assert row.last_status == "error" and "401" in row.last_error


async def test_sync_endpoint_and_status_shape(client, monkeypatch, jira_cursor):
    async def fake_run(*args, **kw):
        return {}

    monkeypatch.setattr(bf, "run", fake_run)
    await jira_cursor(datetime.now(UTC).replace(tzinfo=None))

    r = (await client.post("/api/integrations/jira/sync")).json()
    assert r == {"started": False, "reason": "cooldown"}
    r = (await client.post("/api/integrations/jira/sync?force=true")).json()
    assert r == {"started": True}

    rows = (await client.get("/api/meta/sync-status")).json()
    row = next(x for x in rows if x["key"] == bf.CURSOR)
    assert {"last_synced_at", "last_status", "last_error", "started_at"} <= row.keys()
    assert row["last_status"] == "ok" and row["started_at"] is not None


# ── D9 / D15 / D17 / Part E ─────────────────────────────────────────────────


async def test_no_reminder_on_leave_or_on_a_holiday(member):
    from services import holidays, leaves
    from services.entries import members_without_a_plan

    on = date.today() + timedelta(days=1)
    while on.weekday() >= 5:
        on += timedelta(days=1)
    async with Session() as db:
        m = await db.get(Member, member)
        m.email = "reminder-test@example.com"
        await db.commit()

        assert member in {p.id for p in await members_without_a_plan(db, on)}
        await leaves.add_leave_dates(db, member, [on])
        try:
            assert member not in {p.id for p in await members_without_a_plan(db, on)}
        finally:
            await leaves.remove_leave_date(db, member, on)

        await holidays.add_holiday(db, on, "Test day")
        try:
            assert await members_without_a_plan(db, on) == []
        finally:
            await holidays.remove_holiday(db, on)


async def test_deleting_a_plan_takes_its_update_mirrors(client, member, task_type):
    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": DAY,
                "items": [{"task_type_id": task_type, "notes": "p", "due_at": DAY}],
            },
        )
    ).json()
    plan_item = plan["items"][0]["id"]
    upd = await client.post(
        "/api/entries/updates",
        json={
            "member_id": member,
            "entry_date": DAY,
            "plan_lines": [
                {
                    "plan_item_id": plan_item,
                    "status": "in_progress",
                    "notes": "going",
                    "due_at": DAY,
                }
            ],
        },
    )
    assert upd.status_code == 201
    mirror = upd.json()["items"][0]["id"]

    assert (await client.delete(f"/api/entries/{plan['id']}")).status_code == 204
    assert await _get(mirror) is None, "an orphaned mirror would count as a task"


async def test_slack_plan_follows_the_web_rules(client, member, task_type):
    from sqlalchemy import select as sel

    from core.orm import TaskType

    async with Session() as db:
        name = await db.scalar(sel(TaskType.name).where(TaskType.id == task_type))
        who = (await db.get(Member, member)).display_name
    await _item(member, task_type, source="jira", jira_issue_key="TCE-930")

    r = await client.post(
        "/api/intake/slack",
        headers={"X-Intake-Token": "s3cret"},
        json={
            "member": who,
            "kind": "plan",
            "date": DAY,
            "items": [
                {"taskType": name, "notes": "no ticket"},
                {"taskType": name, "notes": "ticket", "createJira": True},
            ],
        },
    )
    assert r.status_code == 201, "a Jira-synced day is upgraded, not a 409"
    async with Session() as db:
        items = {
            i.notes: i
            for i in await db.scalars(
                select(EntryItem).where(EntryItem.entry_id == r.json()["entry_id"])
            )
        }
        source = (await db.get(DailyEntry, r.json()["entry_id"])).source
    assert source == "slack"
    assert items["no ticket"].jira_state == "none"
    assert items["ticket"].jira_wanted is True
    assert items["ticket"].jira_state != "none"


async def test_today_and_me_carry_the_part_e_fields(client):
    today = (await client.get("/api/today")).json()
    assert {"team_today", "week_start", "holiday"} <= today.keys()
    assert date.fromisoformat(today["week_start"]).weekday() == settings.WEEK_START
    assert "on_leave" in today["you"]

    me = (await client.get("/api/users/me")).json()
    assert me["effective_role"] == "admin"  # the fixture user is an admin member
    assert "is_superadmin" in me


async def test_today_skips_the_unassigned_placeholder(client):
    async with Session() as db:
        ph = await db.scalar(select(Member).where(Member.display_name == bf.UNASSIGNED))
        if ph is None:
            ph = Member(display_name=bf.UNASSIGNED, is_placeholder=True)
            db.add(ph)
        ph.is_placeholder, ph.is_active = True, True
        await db.commit()
    today = (await client.get("/api/today")).json()
    assert bf.UNASSIGNED not in [p["member"] for p in today["no_plan_yet"]]


async def test_status_events_for_imports_mark_them_sync_owned(member, task_type):
    """`_sync_owned` is what keeps a web-upgraded day's imported rows on the
    full refresh while app rows get only Jira's fields."""
    imported = await _item(member, task_type, jira_issue_key="TCE-940")
    app = await _item(member, task_type, jira_issue_key="TCE-941")
    async with Session() as db:
        db.add(
            EntryItemStatusEvent(
                entry_item_id=imported, to_status="open", source="jira"
            )
        )
        db.add(EntryItemStatusEvent(entry_item_id=app, to_status="open", source="web"))
        await db.commit()
        assert await bf._sync_owned(db, [imported, app]) == {imported}


async def test_today_status_sees_a_holiday_that_is_not_the_next_one(member):
    from services import holidays
    from services.entries import today_status

    first = date.today() + timedelta(days=30)
    later = first + timedelta(days=7)
    async with Session() as db:
        await holidays.add_holiday(db, first, "Sooner")
        await holidays.add_holiday(db, later, "Later")
        try:
            status = await today_status(db, later, member)
            assert status["holiday"] == "Later"
            assert status["no_plan_yet"] == [] and status["team_size"] == 0
        finally:
            await holidays.remove_holiday(db, first)
            await holidays.remove_holiday(db, later)

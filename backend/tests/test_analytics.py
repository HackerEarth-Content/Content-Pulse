"""Analytics correctness against a known dataset, then a shape smoke test.

The dataset: 2 planned tasks, one closed via an update, plus 1 piece of extra
work. So 3 tasks (the update's mirror row is NOT a fourth), 2 closed.
"""

import pytest
import pytest_asyncio

DAY = "2030-03-04"
ENDPOINTS = [
    "summary",
    "trend",
    "area-by-member",
    "effort-breakdown",
    "quality-mix",
    "by-member",
    "by-task-type",
    "by-question-type",
    "by-customer",
    "status-flow",
    "cycle-time",
    "plan-adherence",
    "plan-daily-status",
    "aging",
    "due-risk",
    "throughput",
    "workload",
    "open-items",
    "data-quality",
    "by-area",
    "by-request-type",
    "by-pipeline",
]


@pytest.fixture
def params(member):
    return {"from": DAY, "to": DAY, "member_id": member}


async def dataset(client, member, task_type):
    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": DAY,
                "items": [
                    {
                        "task_type_id": task_type,
                        "count": 2,
                        "notes": "one",
                        "customer": "Acme",
                        "due_at": DAY,
                    },
                    {
                        "task_type_id": task_type,
                        "count": 5,
                        "notes": "two",
                        "due_at": DAY,
                    },
                ],
            },
        )
    ).json()
    # Open can't jump straight to closed — pass through in_progress first, via
    # a direct patch rather than a second update entry, so this still files
    # exactly one update for the day.
    await client.patch(
        f"/api/entry-items/{plan['items'][0]['id']}", json={"status": "in_progress"}
    )
    await client.post(
        "/api/entries/updates",
        json={
            "member_id": member,
            "entry_date": DAY,
            "plan_lines": [
                {
                    "plan_item_id": plan["items"][0]["id"],
                    "status": "closed",
                    "notes": "done",
                    "due_at": DAY,
                    "effort_minutes": 30,
                }
            ],
            # Explicit: extra work only defaults to open since it's a normal task
            # now, but this fixture's "2 closed" scenario predates that and still
            # wants this one closed. A fresh item's initial status isn't a
            # transition, so it's exempt from the in_progress-first rule.
            "extra_items": [
                {
                    "task_type_id": task_type,
                    "count": 1,
                    "notes": "unplanned",
                    "status": "closed",
                    "due_at": DAY,
                }
            ],
        },
    )
    return plan


async def test_mirror_rows_are_not_counted_twice(client, member, task_type, params):
    await dataset(client, member, task_type)
    s = (await client.get("/api/analytics/summary", params=params)).json()
    # 2 planned + 1 extra. The update row mirroring plan item 1 is the same task.
    assert s["tasks"] == 3
    assert s["closed"] == 2 and s["open"] == 1
    assert s["active"] == 1 and s["not_started"] == 1
    assert s["plans"] == 1 and s["updates"] == 1
    assert s["volume"] == 8  # 2 + 5 + 1
    assert s["completion_rate"] == round(2 / 3, 4)


async def test_plan_adherence_splits_reported_from_silent(
    client, member, task_type, params
):
    await dataset(client, member, task_type)
    row = (await client.get("/api/analytics/plan-adherence", params=params)).json()[0]
    assert row["planned"] == 2  # extra work isn't planned
    assert row["reported"] == 1
    assert row["closed"] == 1
    assert row["no_update"] == 1  # planned, never reported on, still open


async def test_plan_daily_status_ignores_backfilled_jira_plans(
    client, member, task_type
):
    """A synthetic Jira-sync plan isn't someone filing a plan — same rule as
    plan_adherence, kept day-by-day here instead of collapsed into a range."""
    from core.database import Session
    from core.orm import DailyEntry

    await dataset(client, member, task_type)  # real plan + update on DAY
    other_day = "2030-03-05"
    async with Session() as db:
        db.add(
            DailyEntry(
                member_id=member,
                entry_date=other_day,
                kind="plan",
                source="jira",
                idempotency_key=f"jira:{member}:{other_day}",
            )
        )
        await db.commit()

    rows = (
        await client.get(
            "/api/analytics/plan-daily-status",
            params={"from": DAY, "to": other_day, "member_id": member},
        )
    ).json()
    by_date = {r["entry_date"]: r for r in rows}
    assert by_date[DAY]["planned"] is True
    assert by_date[DAY]["updated"] is True
    assert by_date[other_day]["planned"] is False, (
        "a backfilled Jira day is not a filed plan"
    )
    assert by_date[other_day]["updated"] is False


async def test_trend_is_zero_filled(client, member, task_type):
    await dataset(client, member, task_type)
    rows = (
        await client.get(
            "/api/analytics/trend",
            params={"from": "2030-03-01", "to": DAY, "member_id": member},
        )
    ).json()
    assert [r["date"] for r in rows] == [f"2030-03-0{i}" for i in range(1, 5)]
    assert [r["tasks"] for r in rows] == [0, 0, 0, 3]


async def test_status_flow_reads_the_event_log(client, member, task_type, params):
    await dataset(client, member, task_type)
    flow = (await client.get("/api/analytics/status-flow", params=params)).json()
    # Open can't jump straight to closed any more — it's two transitions now.
    assert {"from": "open", "to": "in_progress", "count": 1} in flow
    assert {"from": "in_progress", "to": "closed", "count": 1} in flow


async def test_cycle_time_excludes_work_logged_after_the_fact(
    client, member, task_type, params
):
    """Everything in `dataset` is opened and closed in the same breath, which is
    also how most of the real Jira tickets arrive — 72% of them since 3 Aug were
    created and resolved inside 15 minutes. Counting those reported a median of
    0.04h, so they're excluded and surfaced separately instead of quietly."""
    await dataset(client, member, task_type)
    cycle = (await client.get("/api/analytics/cycle-time", params=params)).json()

    assert cycle["filed_retroactively"] > 0
    assert cycle["closed_tasks"] == 0, "same-instant closures are not cycle time"
    assert cycle["median_hours"] is None
    assert cycle["coverage"] == 0.0


async def test_cycle_time_measures_a_real_interval(client, member, task_type, params):
    """The other half: backdate the opening event and a genuine duration appears."""
    from datetime import timedelta

    from sqlalchemy import func, select, update as sa_update

    from core.database import Session
    from core.orm import DailyEntry, EntryItem, EntryItemStatusEvent

    await dataset(client, member, task_type)
    async with Session() as db:
        ids = (
            (
                await db.execute(
                    select(EntryItem.id)
                    .join(DailyEntry, DailyEntry.id == EntryItem.entry_id)
                    .where(DailyEntry.member_id == member)
                )
            )
            .scalars()
            .all()
        )
        first = await db.scalar(
            select(func.min(EntryItemStatusEvent.changed_at)).where(
                EntryItemStatusEvent.entry_item_id.in_(ids)
            )
        )
        await db.execute(
            sa_update(EntryItemStatusEvent)
            .where(
                EntryItemStatusEvent.entry_item_id.in_(ids),
                EntryItemStatusEvent.to_status != "closed",
            )
            .values(changed_at=first - timedelta(hours=6))
        )
        await db.commit()

    cycle = (await client.get("/api/analytics/cycle-time", params=params)).json()
    assert cycle["closed_tasks"] >= 1
    assert cycle["median_hours"] is not None and cycle["median_hours"] >= 5.9


async def test_data_quality_flags_unreported_plans(client, member, task_type, params):
    await dataset(client, member, task_type)
    dq = (await client.get("/api/analytics/data-quality", params=params)).json()
    assert dq["tasks"] == 3
    assert dq["plans_with_unreported_tasks"] == 1
    assert dq["missing"]["customer"] == 2  # only the first planned task has one


async def test_open_items_reports_age_and_customer(client, member, task_type, params):
    await dataset(client, member, task_type)
    rows = (await client.get("/api/analytics/open-items", params=params)).json()
    assert len(rows) == 1 and rows[0]["notes"] == "two"
    assert rows[0]["status"] == "open" and rows[0]["age_days"] is not None


@pytest.mark.parametrize("endpoint", ENDPOINTS)
async def test_endpoint_responds(client, endpoint, params):
    r = await client.get(f"/api/analytics/{endpoint}", params=params)
    assert r.status_code == 200, r.text
    assert isinstance(r.json(), (dict, list))


async def test_bad_range_rejected(client):
    r = await client.get(
        "/api/analytics/summary", params={"from": "2030-02-01", "to": "2030-01-01"}
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "bad_range"


async def test_areas_partition_the_work(client, member, task_type, params):
    """Every ticket lands in exactly one area — no double counting, none lost."""
    await dataset(client, member, task_type)
    total = (await client.get("/api/analytics/summary", params=params)).json()["tasks"]
    areas = (await client.get("/api/analytics/by-area", params=params)).json()
    assert sum(a["tasks"] for a in areas) == total


async def test_effort_breakdown_labels_are_the_real_names(
    client, member, task_type, params
):
    """Regression: by_customer/by_member/by_task_type labels used to be the
    literal dimension name ("customer", "member", "task_type") instead of the
    actual value, so the UI showed the field name rather than who/what it was."""
    plan = await dataset(client, member, task_type)
    await client.patch(
        f"/api/entry-items/{plan['items'][0]['id']}", json={"effort_minutes": 60}
    )
    b = (await client.get("/api/analytics/effort-breakdown", params=params)).json()
    assert any(row["label"] == "Acme" for row in b["by_customer"])
    assert all(row["label"] != "customer" for row in b["by_customer"])
    assert all(row["label"] != "member" for row in b["by_member"])
    assert all(row["label"] != "task_type" for row in b["by_task_type"])


async def test_assessments_stay_inside_content_requests(
    client, member, task_type, params
):
    """T2: one area taxonomy. Assessments are a Request type inside Content
    Requests, so the slice and its `area=` drill-down agree."""
    from core.database import Session
    from core.orm import EntryItem
    from sqlalchemy import select

    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": DAY,
                "items": [
                    {
                        "task_type_id": task_type,
                        "effort_minutes": 60,
                        "notes": "a",
                        "due_at": DAY,
                    },
                    {
                        "task_type_id": task_type,
                        "effort_minutes": 30,
                        "notes": "b",
                        "due_at": DAY,
                    },
                ],
            },
        )
    ).json()
    async with Session() as db:
        for i, (rt) in enumerate(("Assessment Review", "Content Issue")):
            item = await db.scalar(
                select(EntryItem).where(EntryItem.id == plan["items"][i]["id"])
            )
            item.pipeline, item.request_type = "content_request", rt
        await db.commit()

    by_area = {
        a["area"]: a
        for a in (await client.get("/api/analytics/by-area", params=params)).json()
    }
    assert "content_assessment" not in by_area
    assert by_area["content_request"]["tasks"] == 2
    assert by_area["content_request"]["effort_minutes"] == 90

    drilled = (
        await client.get(
            "/api/analytics/summary", params=params | {"area": "content_request"}
        )
    ).json()
    assert drilled["tasks"] == 2 and drilled["effort_minutes"] == 90

    # the old narrower key still works as a sub-filter
    only = (
        await client.get(
            "/api/analytics/summary", params=params | {"area": "content_assessment"}
        )
    ).json()
    assert only["tasks"] == 1 and only["effort_minutes"] == 60


async def test_effort_breakdown_folds_assessments_into_content_requests(
    client, member, task_type, params
):
    """Unlike `by_area` above (the Requests screen's own split), the "Stream"
    breakdown behind effort_breakdown feeds the per-person and overall
    Insights pages, where an assessment is just Content Requests work."""
    from core.database import Session
    from core.orm import EntryItem
    from sqlalchemy import select

    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": DAY,
                "items": [
                    {
                        "task_type_id": task_type,
                        "effort_minutes": 60,
                        "notes": "a",
                        "due_at": DAY,
                    },
                    {
                        "task_type_id": task_type,
                        "effort_minutes": 30,
                        "notes": "b",
                        "due_at": DAY,
                    },
                ],
            },
        )
    ).json()
    async with Session() as db:
        for i, rt in enumerate(("Assessment Review", "Content Issue")):
            item = await db.scalar(
                select(EntryItem).where(EntryItem.id == plan["items"][i]["id"])
            )
            item.pipeline, item.request_type = "content_request", rt
        await db.commit()

    b = (await client.get("/api/analytics/effort-breakdown", params=params)).json()
    by_key = {r["key"]: r for r in b["by_area"]}
    assert "content_assessment" not in by_key
    assert by_key["content_request"]["tasks"] == 2
    assert by_key["content_request"]["effort_minutes"] == 90
    assert by_key["content_request"]["label"] == "Content Requests"


# ── redesign P4: one source of truth ─────────────────────────────────────────


async def test_meta_areas_is_the_single_taxonomy(client):
    areas = (await client.get("/api/meta/areas")).json()
    by_key = {a["key"]: a for a in areas}
    assert by_key["content_task"]["is_request"] is False
    assert by_key["creation_and_review"]["is_request"] is False
    assert by_key["tce_subtask"]["is_request"] is False
    assert by_key["content_request"]["is_request"] is True
    assert by_key["content_request"]["label"] == "Content Requests"
    assert "content_assessment" not in by_key


async def test_summary_plan_counts_skip_jira_backfill(
    client, member, task_type, params
):
    from core.database import Session
    from core.orm import DailyEntry

    await dataset(client, member, task_type)
    async with Session() as db:
        db.add(
            DailyEntry(
                member_id=member,
                entry_date="2030-03-05",
                kind="plan",
                source="jira",
                idempotency_key=f"jira:{member}:2030-03-05",
            )
        )
        await db.commit()
    p = params | {"to": "2030-03-05"}
    s = (await client.get("/api/analytics/summary", params=p)).json()
    assert s["plans"] == 1
    t = (await client.get("/api/analytics/trend", params=p)).json()
    assert [d["plans"] for d in t] == [1, 0]


async def test_status_only_change_counts_as_reported(client, member, task_type, params):
    """T4: adherence uses the same rule as the plan board — moving an item
    from My Day reports on it even with no update form filed."""
    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": DAY,
                "items": [{"task_type_id": task_type, "notes": "x", "due_at": DAY}],
            },
        )
    ).json()
    row = (await client.get("/api/analytics/plan-adherence", params=params)).json()[0]
    assert row["reported"] == 0
    await client.patch(
        f"/api/entry-items/{plan['items'][0]['id']}", json={"status": "in_progress"}
    )
    row = (await client.get("/api/analytics/plan-adherence", params=params)).json()[0]
    assert row["reported"] == 1 and row["report_rate"] == 1.0


async def test_due_risk_is_point_in_time(client, member, task_type, monkeypatch):
    """T8: same numbers whatever range is picked; week = tomorrow..+6."""
    from datetime import date

    import api.analytics_routes as routes

    monkeypatch.setattr(routes, "today", lambda: date(2030, 3, 4))
    await client.post(
        "/api/entries/plans",
        json={
            "member_id": member,
            "entry_date": "2030-03-01",
            "items": [
                {"task_type_id": task_type, "notes": "a", "due_at": "2030-03-04"},
                {"task_type_id": task_type, "notes": "b", "due_at": "2030-03-05"},
                {"task_type_id": task_type, "notes": "c", "due_at": "2030-03-10"},
                {"task_type_id": task_type, "notes": "d", "due_at": "2030-03-11"},
            ],
        },
    )
    out = []
    for frm in ("2030-03-04", "2030-01-01"):
        out.append(
            (
                await client.get(
                    "/api/analytics/due-risk",
                    params={"from": frm, "to": "2030-03-04", "member_id": member},
                )
            ).json()
        )
    assert out[0] == out[1]
    assert out[0]["due_today"] == 1
    assert out[0]["due_this_week"] == 2  # 5th and 10th; not today, not the 11th


async def test_cycle_time_reports_measured_of_total(client, params):
    c = (await client.get("/api/analytics/cycle-time", params=params)).json()
    assert {"measured", "total"} <= c.keys()


async def test_by_customer_returns_totals_ranked_by_effort(
    client, member, task_type, params
):
    await client.post(
        "/api/entries/plans",
        json={
            "member_id": member,
            "entry_date": DAY,
            "items": [
                {
                    "task_type_id": task_type,
                    "customer": "Many",
                    "notes": "1",
                    "effort_minutes": 5,
                    "due_at": DAY,
                },
                {
                    "task_type_id": task_type,
                    "customer": "Many",
                    "notes": "2",
                    "effort_minutes": 5,
                    "due_at": DAY,
                },
                {
                    "task_type_id": task_type,
                    "customer": "Big",
                    "notes": "3",
                    "effort_minutes": 120,
                    "due_at": DAY,
                },
            ],
        },
    )
    r = (
        await client.get("/api/analytics/by-customer", params=params | {"limit": 1})
    ).json()
    assert [i["customer"] for i in r["items"]] == ["Big"]
    assert r["total_customers"] == 2
    assert r["total_effort_minutes"] == 130


async def test_throughput_buckets_by_ist_day(client, member, task_type):
    """Z2: a close at 20:00 UTC is the next IST day."""
    from datetime import datetime

    from core.database import Session
    from core.orm import EntryItemStatusEvent

    plan = (
        await client.post(
            "/api/entries/plans",
            json={
                "member_id": member,
                "entry_date": "2030-03-04",
                "items": [{"task_type_id": task_type, "notes": "t", "due_at": DAY}],
            },
        )
    ).json()
    async with Session() as db:
        db.add(
            EntryItemStatusEvent(
                entry_item_id=plan["items"][0]["id"],
                from_status="in_progress",
                to_status="closed",
                source="web",
                changed_at=datetime(2030, 3, 4, 20, 0),
            )
        )
        await db.commit()
    rows = (
        await client.get(
            "/api/analytics/throughput",
            params={"from": "2030-03-04", "to": "2030-03-05", "member_id": member},
        )
    ).json()
    assert {r["date"]: r["closed"] for r in rows} == {
        "2030-03-04": 0,
        "2030-03-05": 1,
    }


@pytest_asyncio.fixture
async def placeholder():
    from datetime import date

    from sqlalchemy import select

    from core.database import Session
    from core.orm import DailyEntry, Member

    async with Session() as db:
        m = await db.scalar(select(Member).where(Member.display_name == "Unassigned"))
        if m is None:
            m = Member(display_name="Unassigned", is_placeholder=True)
            db.add(m)
        m.is_placeholder = True
        await db.commit()
        from sqlalchemy import delete

        await db.execute(
            delete(DailyEntry).where(
                DailyEntry.member_id == m.id,
                DailyEntry.entry_date == date.fromisoformat(DAY),
            )
        )
        await db.commit()
        yield m.id
        await db.execute(
            delete(DailyEntry).where(
                DailyEntry.member_id == m.id,
                DailyEntry.entry_date == date.fromisoformat(DAY),
            )
        )
        await db.commit()


async def test_placeholder_is_not_a_person(client, member, task_type, placeholder):
    """T5: off rosters and boards, but its effort still sums into areas."""
    await client.post(
        "/api/entries/plans",
        json={
            "member_id": placeholder,
            "entry_date": DAY,
            "items": [
                {
                    "task_type_id": task_type,
                    "notes": "u",
                    "effort_minutes": 45,
                    "due_at": DAY,
                }
            ],
        },
    )
    p = {"from": DAY, "to": DAY}
    members = (await client.get("/api/members")).json()
    assert placeholder not in {m["id"] for m in members}
    by_member = (await client.get("/api/analytics/by-member", params=p)).json()
    assert placeholder not in {m["member_id"] for m in by_member}
    board = (await client.get("/api/analytics/plan-daily-status", params=p)).json()
    assert placeholder not in {r["member_id"] for r in board}
    heat = (await client.get("/api/analytics/workload", params=p)).json()
    assert "Unassigned" not in {r["member"] for r in heat}

    areas = (await client.get("/api/analytics/area-by-member", params=p)).json()
    for a in areas:
        assert sum(m["effort_minutes"] for m in a["members"]) == a["effort_minutes"]
    flagged = [m for a in areas for m in a["members"] if m["is_placeholder"]]
    assert flagged and flagged[0]["member"] == "Unassigned"


async def test_plan_daily_status_flags_leave_and_holiday(client, member, monkeypatch):
    """T6: cells carry on_leave / holiday so the board can leave them out."""
    import services.holidays as holidays
    import services.leaves as leaves

    async def on_leave(db, d):
        return {member} if d.isoformat() == "2030-03-04" else set()

    async def holiday(db, d):
        return "Holi" if d.isoformat() == "2030-03-05" else None

    monkeypatch.setattr(leaves, "member_ids_on_leave", on_leave)
    monkeypatch.setattr(holidays, "holiday_name", holiday)
    rows = (
        await client.get(
            "/api/analytics/plan-daily-status",
            params={"from": "2030-03-04", "to": "2030-03-05", "member_id": member},
        )
    ).json()
    by_date = {r["entry_date"]: r for r in rows}
    assert by_date["2030-03-04"]["on_leave"] is True
    assert by_date["2030-03-04"]["holiday"] is False
    assert by_date["2030-03-05"]["on_leave"] is False
    assert by_date["2030-03-05"]["holiday"] is True


async def test_profile_carries_everything_member_detail_needs(client, member, params):
    r = await client.get(f"/api/members/{member}/profile", params=params)
    assert r.status_code == 200, r.text
    body = r.json()
    for key in ("totals", "cycle_time", "trend", "by_area", "quality", "by_task_type"):
        assert key in body
    assert "active" in body["totals"]
    assert {"items", "total_customers"} <= body["by_customer"].keys()

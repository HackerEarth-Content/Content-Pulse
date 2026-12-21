"""Weekly plan: one action per person per week, no tickets, no Jira. New items
only Monday/Friday; status moves any day; achievements only on Friday."""

from datetime import date, datetime, time

import pytest

from core.database import Session
from core.orm import WeeklyPlanItem
from services import weekly_plan as svc
from tests.test_rbac import as_ada, two_members  # noqa: F401 — reused fixtures

MONDAY = date(2026, 8, 17)
TUESDAY = date(2026, 8, 18)
FRIDAY = date(2026, 8, 21)


# `today` and `now` are mocked together — the override's expiry (computed
# from `now()`) has to land on the same fake calendar day as `today()`, or a
# fake day in the past reads as already-expired against the real wall clock.
@pytest.fixture
def as_monday(monkeypatch):
    monkeypatch.setattr(svc, "today", lambda: MONDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(MONDAY, time(10, 0)))


@pytest.fixture
def as_tuesday(monkeypatch):
    monkeypatch.setattr(svc, "today", lambda: TUESDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(TUESDAY, time(10, 0)))


@pytest.fixture
def as_friday(monkeypatch):
    monkeypatch.setattr(svc, "today", lambda: FRIDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(FRIDAY, time(10, 0)))


async def test_new_item_defaults_to_yet_to_start(client, member, as_monday):
    r = await client.post(
        "/api/weekly-plan/items",
        json={
            "week_start": MONDAY.isoformat(),
            "action": "<b>Ship the thing</b>",
        },
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["status"] == "yet_to_start"
    assert body["achievement"] is None


async def test_adding_outside_monday_or_friday_is_refused(client, member, as_tuesday):
    r = await client.post(
        "/api/weekly-plan/items",
        json={
            "week_start": MONDAY.isoformat(),
            "action": "late add",
        },
    )
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "window_closed"


async def test_adding_on_friday_is_allowed(client, member, as_friday):
    r = await client.post(
        "/api/weekly-plan/items",
        json={
            "week_start": MONDAY.isoformat(),
            "action": "unplanned work",
        },
    )
    assert r.status_code == 201


async def test_status_moves_forward_any_day(client, member, as_monday):
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={
                "week_start": MONDAY.isoformat(),
                "action": "a",
            },
        )
    ).json()

    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"status": "blocked"}
    )
    assert r.status_code == 200
    assert r.json()["status"] == "blocked"


async def test_status_cannot_be_set_back_to_yet_to_start(client, member, as_monday):
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={
                "week_start": MONDAY.isoformat(),
                "action": "a",
            },
        )
    ).json()

    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"status": "yet_to_start"}
    )
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "bad_status"


async def test_achievement_locked_until_friday(client, member, as_monday):
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={
                "week_start": MONDAY.isoformat(),
                "action": "a",
            },
        )
    ).json()

    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"achievement": "done!"}
    )
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "achievements_locked"


async def test_achievement_settable_on_friday(client, member, monkeypatch):
    monkeypatch.setattr(svc, "today", lambda: MONDAY)
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={
                "week_start": MONDAY.isoformat(),
                "action": "a",
            },
        )
    ).json()

    monkeypatch.setattr(svc, "today", lambda: FRIDAY)
    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"achievement": "shipped it"}
    )
    assert r.status_code == 200
    assert r.json()["achievement"] == "shipped it"


async def test_member_cannot_edit_someone_elses_item(as_ada, as_monday):  # noqa: F811
    c, ids = as_ada
    async with Session() as db:
        item = WeeklyPlanItem(
            member_id=ids["RBAC Grace"], week_start=MONDAY, action="grace's item"
        )
        db.add(item)
        await db.commit()
        item_id = item.id

    r = await c.patch(
        f"/api/weekly-plan/items/{item_id}", json={"status": "in_progress"}
    )
    assert r.status_code == 404, "must not reveal or edit another member's row"


async def test_member_cannot_view_someone_elses_week(as_ada, as_monday):  # noqa: F811
    c, ids = as_ada
    r = await c.get(
        "/api/weekly-plan",
        params={
            "week": MONDAY.isoformat(),
            "member_id": ids["RBAC Grace"],
        },
    )
    assert r.status_code == 200
    # Silently pinned to Ada's own week, same philosophy as everywhere else —
    # not a 403 that would confirm Grace's row exists.
    assert all(i["member_id"] == ids["RBAC Ada"] for i in r.json())


async def test_lead_sees_everyones_weekly_plan_without_member_id(
    client,
    two_members,  # noqa: F811
    as_monday,
):
    """Omitting `member_id` used to fall back to the lead's own plan — no way
    to see the team. A lead asking for no one in particular now means
    everyone."""
    async with Session() as db:
        db.add_all(
            [
                WeeklyPlanItem(
                    member_id=two_members["RBAC Ada"],
                    week_start=MONDAY,
                    action="ada's item",
                ),
                WeeklyPlanItem(
                    member_id=two_members["RBAC Grace"],
                    week_start=MONDAY,
                    action="grace's item",
                ),
            ]
        )
        await db.commit()

    r = await client.get("/api/weekly-plan", params={"week": MONDAY.isoformat()})
    assert r.status_code == 200
    member_ids = {i["member_id"] for i in r.json()}
    assert two_members["RBAC Ada"] in member_ids
    assert two_members["RBAC Grace"] in member_ids


async def test_completion_requires_a_lead(as_ada):  # noqa: F811
    c, _ = as_ada
    r = await c.get("/api/weekly-plan/completion", params={"week": MONDAY.isoformat()})
    assert r.status_code == 403


async def test_override_opens_add_window_on_an_ordinary_day(client, member, as_tuesday):
    r = await client.post("/api/weekly-plan/override", json={"phase": "monday"})
    assert r.status_code == 200, r.text
    assert r.json()["phase"] == "monday"

    r = await client.post(
        "/api/weekly-plan/items",
        json={"week_start": MONDAY.isoformat(), "action": "late-filed via override"},
    )
    assert r.status_code == 201


async def test_override_unlocks_friday_achievements_on_an_ordinary_day(
    client, member, as_tuesday
):
    await client.post("/api/weekly-plan/override", json={"phase": "friday"})
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={"week_start": MONDAY.isoformat(), "action": "a"},
        )
    ).json()

    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"achievement": "shipped it"}
    )
    assert r.status_code == 200
    assert r.json()["achievement"] == "shipped it"


async def test_override_refused_when_the_day_is_already_open(client, member, as_monday):
    r = await client.post("/api/weekly-plan/override", json={"phase": "monday"})
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "already_open"


async def test_override_requires_admin(as_ada, as_tuesday):  # noqa: F811
    c, _ = as_ada
    r = await c.post("/api/weekly-plan/override", json={"phase": "monday"})
    assert r.status_code == 403


async def test_override_can_be_closed_early(client, member, as_tuesday):
    await client.post("/api/weekly-plan/override", json={"phase": "monday"})
    r = await client.delete("/api/weekly-plan/override")
    assert r.status_code == 204

    r = await client.get("/api/weekly-plan/override")
    assert r.json()["phase"] is None

    r = await client.post(
        "/api/weekly-plan/items",
        json={"week_start": MONDAY.isoformat(), "action": "late add"},
    )
    assert r.status_code == 422


async def test_override_self_expires_past_the_day_it_was_opened(
    client, member, monkeypatch
):
    monkeypatch.setattr(svc, "today", lambda: TUESDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(TUESDAY, time(10, 0)))
    r = await client.post("/api/weekly-plan/override", json={"phase": "monday"})
    assert r.status_code == 200

    # A new day arrives — an override opened on Tuesday must not still cover
    # Wednesday, or a forgotten toggle would silently reopen filing forever.
    WEDNESDAY = date(2026, 8, 19)
    monkeypatch.setattr(svc, "today", lambda: WEDNESDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(WEDNESDAY, time(10, 0)))
    r = await client.get("/api/weekly-plan/override")
    assert r.json()["phase"] is None

    r = await client.post(
        "/api/weekly-plan/items",
        json={"week_start": MONDAY.isoformat(), "action": "late add"},
    )
    assert r.status_code == 422


# ── D18 / F2 ─────────────────────────────────────────────────────────────────


async def test_adding_to_another_week_is_refused(client, member, as_monday):
    r = await client.post(
        "/api/weekly-plan/items",
        json={"week_start": "2026-08-10", "action": "last week"},
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "bad_week"
    r = await client.post(
        "/api/weekly-plan/items",
        json={"week_start": TUESDAY.isoformat(), "action": "not a monday"},
    )
    assert r.status_code == 422


async def test_window_is_computed_server_side(client, monkeypatch):
    for day, add, review in (
        (MONDAY, True, False),
        (TUESDAY, False, False),
        (FRIDAY, True, True),
    ):
        monkeypatch.setattr(svc, "today", lambda d=day: d)
        monkeypatch.setattr(svc, "now", lambda d=day: datetime.combine(d, time(10)))
        await client.delete("/api/weekly-plan/override")
        w = (await client.get("/api/weekly-plan/window")).json()
        assert w == {
            "week_start": MONDAY.isoformat(),
            "can_add": add,
            "can_review": review,
        }


async def test_window_respects_override(client, member, as_tuesday):
    await client.post("/api/weekly-plan/override", json={"phase": "friday"})
    w = (await client.get("/api/weekly-plan/window")).json()
    assert w["can_add"] is True and w["can_review"] is True
    await client.delete("/api/weekly-plan/override")


async def test_action_can_be_edited_inside_the_window(client, member, monkeypatch):
    monkeypatch.setattr(svc, "today", lambda: MONDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(MONDAY, time(10)))
    created = (
        await client.post(
            "/api/weekly-plan/items",
            json={"week_start": MONDAY.isoformat(), "action": "draft"},
        )
    ).json()
    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"action": "  final  "}
    )
    assert r.status_code == 200 and r.json()["action"] == "final"

    monkeypatch.setattr(svc, "today", lambda: TUESDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(TUESDAY, time(10)))
    await client.delete("/api/weekly-plan/override")
    r = await client.patch(
        f"/api/weekly-plan/items/{created['id']}", json={"action": "late"}
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "window_closed"


async def test_owner_deletes_inside_window_lead_any_time(
    as_ada,  # noqa: F811
    two_members,  # noqa: F811
    monkeypatch,
):
    c, ids = as_ada
    monkeypatch.setattr(svc, "today", lambda: MONDAY)
    monkeypatch.setattr(svc, "now", lambda: datetime.combine(MONDAY, time(10)))
    created = (
        await c.post(
            "/api/weekly-plan/items",
            json={"week_start": MONDAY.isoformat(), "action": "mine"},
        )
    ).json()
    async with Session() as db:
        other = WeeklyPlanItem(
            member_id=ids["RBAC Grace"], week_start=MONDAY, action="grace's"
        )
        db.add(other)
        await db.commit()
        other_id = other.id

    assert (await c.delete(f"/api/weekly-plan/items/{other_id}")).status_code == 404
    assert (
        await c.delete(f"/api/weekly-plan/items/{created['id']}")
    ).status_code == 204
    async with Session() as db:
        assert await db.get(WeeklyPlanItem, created["id"]) is None


async def test_lead_deletes_outside_the_window(client, two_members, as_tuesday):  # noqa: F811
    async with Session() as db:
        item = WeeklyPlanItem(
            member_id=two_members["RBAC Ada"], week_start=MONDAY, action="x"
        )
        db.add(item)
        await db.commit()
        item_id = item.id
    assert (await client.delete(f"/api/weekly-plan/items/{item_id}")).status_code == 204


async def test_admin_moves_status_on_anyones_past_week(client, two_members, as_tuesday):  # noqa: F811
    async with Session() as db:
        item = WeeklyPlanItem(
            member_id=two_members["RBAC Ada"], week_start=date(2026, 8, 3), action="old"
        )
        db.add(item)
        await db.commit()
        item_id = item.id
    r = await client.patch(
        f"/api/weekly-plan/items/{item_id}", json={"status": "completed"}
    )
    assert r.status_code == 200 and r.json()["status"] == "completed"
    # Rewording someone else's item stays owner-only, even for an admin.
    r = await client.patch(
        f"/api/weekly-plan/items/{item_id}", json={"action": "changed"}
    )
    assert r.status_code == 404

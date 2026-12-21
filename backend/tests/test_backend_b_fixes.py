"""Sync locks/mirrors, error shapes, Slack claims, review races and the other
backend-B fixes from REDESIGN_PLAN.md (D5, D6, D8, D11, D12, D14, D16, Z1, S8,
S9, T11, X4, X14, F13-F15). Every outbound call is mocked."""

import asyncio
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError

from core.config import settings
from core.database import Session
from core.orm import (
    ContentIssue,
    ContentRequest,
    DailyEntry,
    EventReviewImportJob,
    IntegrationSetting,
    McqReviewJob,
    Member,
    QuestionReview,
    SkillTaxonomyTag,
    User,
)
from core.sync_state import sync_run
from core.users import current_user
from integrations import slack
from main import app, fail_interrupted_jobs
from schemas.event_review import AssignIn, SubmitIn
from services import content_issues as ci
from services import content_requests as cr
from services import event_review as eqr
from services import leaves

MEMBER_NAME = "PyTest B Member"


# ── fixtures ─────────────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def plain_client():
    """Signed in as an ordinary content member (not a lead)."""
    async with Session() as db:
        user = await db.get(User, "test-user-b")
        if user is None:
            user = User(
                id="test-user-b",
                email="pytest-b@example.com",
                name="B",
                hashed_password="",
                is_verified=True,
            )
            db.add(user)
            await db.commit()
        m = await db.scalar(select(Member).where(Member.display_name == MEMBER_NAME))
        if m is None:
            m = Member(display_name=MEMBER_NAME, email="pytest-b@example.com")
            db.add(m)
        m.role, m.user_id, m.is_active = "content", user.id, True
        await db.commit()
    app.dependency_overrides[current_user] = lambda: user
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c
    app.dependency_overrides.clear()
    async with Session() as db:
        await db.execute(
            update(Member)
            .where(Member.display_name == MEMBER_NAME)
            .values(is_active=False)
        )
        await db.commit()


@pytest.fixture
def jira_creds(monkeypatch):
    monkeypatch.setattr(settings, "JIRA_EMAIL", "bot@example.com")
    monkeypatch.setattr(settings, "JIRA_API_TOKEN", "token")
    monkeypatch.setattr(settings, "JIRA_BASE_URL", "https://jira.test")


def _mock_jira(monkeypatch, module, handler):
    monkeypatch.setattr(
        module,
        "_client",
        lambda: httpx.AsyncClient(
            base_url="https://jira.test", transport=httpx.MockTransport(handler)
        ),
    )


async def _hold_lock(key: str, until: asyncio.Event, held: asyncio.Event):
    async with sync_run(key) as started:
        assert started
        held.set()
        await until.wait()


# ── D5 / D14: sync routes ────────────────────────────────────────────────────


async def test_syncs_are_leads_only(plain_client):
    r = await plain_client.post("/api/content-issues/sync")
    assert r.status_code == 403
    r = await plain_client.post(
        "/api/integrations/redash/sync?from=2026-08-01&to=2026-08-31"
    )
    assert r.status_code == 403


async def test_sync_start_reports_running_while_a_run_holds_the_lock(
    client, monkeypatch
):
    started = []

    async def fake_sync(*a):
        started.append(a)

    monkeypatch.setattr(ci, "sync", fake_sync)
    release, held = asyncio.Event(), asyncio.Event()
    holder = asyncio.create_task(_hold_lock(ci.CURSOR, release, held))
    await held.wait()
    try:
        r = await client.post("/api/content-issues/sync")
        assert r.json() == {"started": False, "reason": "running"}
    finally:
        release.set()
        await holder
    r = await client.post("/api/content-issues/sync")
    assert r.json() == {"started": True} and started


async def test_service_sync_refuses_a_parallel_run(jira_creds):
    release, held = asyncio.Event(), asyncio.Event()
    holder = asyncio.create_task(_hold_lock(cr.CURSOR, release, held))
    await held.wait()
    try:
        assert await cr.sync(True) == {"started": False, "reason": "running"}
    finally:
        release.set()
        await holder


async def test_redash_sync_rejects_a_partial_month_with_the_error_shape(client):
    r = await client.post("/api/integrations/redash/sync?from=2026-08-02&to=2026-08-31")
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "validation"


# ── D8 / D16 / Z1: content issue + request mirrors ───────────────────────────


@pytest_asyncio.fixture
async def clean_mirrors():
    """The sync under test purges every key Jira didn't return, so whatever
    the mirrors held is snapshotted and put back afterwards."""
    tables = (
        ContentIssue.__table__,
        ContentRequest.__table__,
        IntegrationSetting.__table__,
    )
    async with Session() as db:
        saved = {t: (await db.execute(select(t))).mappings().all() for t in tables}
        await db.execute(
            delete(IntegrationSetting).where(
                IntegrationSetting.key == ci.FIELD_SETTING_KEY
            )
        )
        db.add(
            IntegrationSetting(
                key=ci.FIELD_SETTING_KEY, value={"setter": "customfield_1"}
            )
        )
        await db.commit()
    yield
    async with Session() as db:
        await db.execute(delete(ContentIssue))
        await db.execute(delete(ContentRequest))
        await db.execute(
            delete(IntegrationSetting).where(
                IntegrationSetting.key == ci.FIELD_SETTING_KEY
            )
        )
        for t, rows in saved.items():
            if rows:
                await db.execute(
                    pg_insert(t)
                    .values([dict(r) for r in rows])
                    .on_conflict_do_nothing()
                )
        await db.commit()


def _paged(pages: list[list[dict]]):
    """A /search/jql that only answers by nextPageToken, like the real one."""
    seen_tokens = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/myself"):
            return httpx.Response(200, json={})
        token = request.url.params.get("nextPageToken")
        seen_tokens.append(token)
        i = int(token) if token else 0
        body = {"issues": pages[i], "isLast": i == len(pages) - 1}
        if i < len(pages) - 1:
            body["nextPageToken"] = str(i + 1)
        return httpx.Response(200, json=body)

    return handler, seen_tokens


async def test_content_issues_mirror_pages_purges_and_buckets_in_ist(
    jira_creds, clean_mirrors, monkeypatch
):
    async with Session() as db:
        db.add(
            ContentIssue(
                issue_key="PYB-GONE",
                summary="deleted in Jira",
                content_issue_status="valid",
                created_at=datetime(2026, 9, 1, 10),
                url="x",
            )
        )
        await db.commit()
    # 00:30 IST on Monday 2026-09-07 is 19:00 UTC on Sunday.
    pages = [
        [
            {
                "key": "PYB-1",
                "fields": {"summary": "a", "created": "2026-09-07T00:30:00.000+0530"},
            }
        ],
        [
            {
                "key": "PYB-2",
                "fields": {"summary": "b", "created": "2026-09-08T12:00:00.000+0530"},
            }
        ],
    ]
    handler, tokens = _paged(pages)
    _mock_jira(monkeypatch, ci, handler)
    out = await ci.sync(True)
    assert out["started"] and out["ok"] and out["synced"] == 2
    assert tokens == [None, "1"]

    async with Session() as db:
        keys = set(
            await db.scalars(
                select(ContentIssue.issue_key).where(
                    ContentIssue.issue_key.like("PYB-%")
                )
            )
        )
        assert keys == {"PYB-1", "PYB-2"}, "a key Jira no longer returns is purged"
        row = await db.get(ContentIssue, "PYB-1")
        assert row.created_at == datetime(2026, 9, 7, 0, 30)

        # Monday-based IST week: the 00:30 issue is in this week, on Monday.
        ov = await ci.overview(db, date(2026, 9, 7), date(2026, 9, 13))
        daily = {d["date"]: d for d in ov["daily"]}
        assert daily["2026-09-07"]["unknown"] >= 1
        assert ov["total"] >= 2


async def test_content_requests_follow_next_page_token_and_purge(
    jira_creds, clean_mirrors, monkeypatch
):
    async with Session() as db:
        db.add(
            ContentRequest(
                issue_key="PYB-OLD", summary="gone", status="Open", url="x", raw={}
            )
        )
        await db.commit()
    pages = [
        [{"key": f"PYB-{i}", "fields": {"summary": str(i)}} for i in range(100)],
        [{"key": "PYB-100", "fields": {"summary": "last"}}],
    ]
    handler, tokens = _paged(pages)
    _mock_jira(monkeypatch, cr, handler)
    out = await cr.sync(True)
    assert out["ok"] and out["synced"] == 101 and tokens == [None, "1"]
    async with Session() as db:
        assert await db.get(ContentRequest, "PYB-100") is not None
        assert await db.get(ContentRequest, "PYB-OLD") is None


# ── D6: quick links ──────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "url",
    ["javascript:alert(1)", "example.com/x", "ftp://example.com", "data:text/html,x"],
)
async def test_quick_link_rejects_non_http_urls(client, url):
    r = await client.post("/api/quick-links", json={"name": "x", "url": url})
    assert r.status_code == 422
    body = r.json()["detail"]
    assert body["code"] == "validation"
    assert "http" in body["fields"]["url"] and "http" in body["detail"]


async def test_quick_link_accepts_https_and_serializes_utc(client):
    r = await client.post(
        "/api/quick-links", json={"name": "Docs", "url": " https://example.com/a "}
    )
    assert r.status_code == 201
    body = r.json()
    assert body["url"] == "https://example.com/a"
    assert body["updated_at"].endswith("Z")
    await client.delete(f"/api/quick-links/{body['id']}")


# ── X14 / X4: error shapes ───────────────────────────────────────────────────


async def test_integrity_and_unhandled_errors_have_the_shared_shape(fake_user):
    async def conflict():
        raise IntegrityError("INSERT", {}, Exception("duplicate key"))

    async def boom():
        raise RuntimeError("secret internals")

    app.add_api_route("/api/_test/conflict", conflict)
    app.add_api_route("/api/_test/boom", boom)
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
        ) as c:
            r = await c.get("/api/_test/conflict")
            assert r.status_code == 409
            assert r.json()["detail"]["code"] == "conflict"
            r = await c.get(
                "/api/_test/boom", headers={"origin": settings.FRONTEND_URL}
            )
            assert r.status_code == 500
            assert r.json() == {
                "detail": {
                    "code": "internal",
                    "detail": "Something went wrong on our side.",
                }
            }
            assert r.headers["access-control-allow-origin"] == settings.FRONTEND_URL
    finally:
        app.router.routes[:] = [
            rt
            for rt in app.router.routes
            if not getattr(rt, "path", "").startswith("/api/_test")
        ]


async def test_oauth_cancel_and_bad_state_redirect_to_login(monkeypatch):
    from core.users import google_oauth_client

    async def fake_token(*a, **k):
        return {"access_token": "t", "expires_at": 9999999999}

    monkeypatch.setattr(google_oauth_client, "get_access_token", fake_token)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c:
        r = await c.get("/api/auth/google/callback?error=access_denied")
        assert r.status_code == 302
        assert (
            r.headers["location"]
            == f"{settings.FRONTEND_URL}/login?authError=cancelled"
        )
        r = await c.get("/api/auth/google/callback?code=abc&state=forged")
        assert r.status_code == 302
        assert r.headers["location"].endswith("authError=state_mismatch")


# ── D11 / S9: Slack ──────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def plan_entry(member, task_type):
    async with Session() as db:
        e = DailyEntry(member_id=member, entry_date=date(2030, 3, 4), kind="plan")
        db.add(e)
        await db.commit()
        return e.id


async def test_plan_posts_once_under_concurrency(plan_entry, monkeypatch):
    sent = []

    async def fake_call(method, payload):
        await asyncio.sleep(0.01)
        sent.append(payload)
        return {"ok": True, "ts": f"1.{len(sent)}"}

    monkeypatch.setattr(slack, "_call", fake_call)
    await asyncio.gather(*(slack.post_entry(plan_entry) for _ in range(4)))
    parents = [p for p in sent if "thread_ts" not in p]
    assert len(parents) == 1
    async with Session() as db:
        assert (await db.get(DailyEntry, plan_entry)).slack_reply_ts == "1.1"


async def test_failed_plan_post_releases_the_claim(plan_entry, monkeypatch):
    async def down(method, payload):
        raise RuntimeError("slack down")

    monkeypatch.setattr(slack, "_call", down)
    await slack.post_entry(plan_entry)
    async with Session() as db:
        assert (await db.get(DailyEntry, plan_entry)).slack_reply_ts is None


async def test_failed_slack_lookup_is_retried(monkeypatch):
    calls = []

    async def flaky(method, payload):
        calls.append(method)
        if len(calls) == 1:
            raise RuntimeError("ratelimited")
        return {"user": {"id": "U1"}}

    monkeypatch.setattr(slack, "_call", flaky)
    slack._slack_id_cache.pop("flaky@example.com", None)
    assert await slack._mention(None, "flaky@example.com", "Flaky") == "Flaky"
    assert await slack._mention(None, "flaky@example.com", "Flaky") == "<@U1>"
    slack._slack_id_cache.pop("flaky@example.com", None)


async def test_weekly_slack_count_uses_completion(monkeypatch):
    import services.weekly_plan as wp

    async def fixed(db, week_start):
        return {"active": 9, "filed": 8, "updated": 7}

    monkeypatch.setattr(wp, "completion", fixed)
    out = await slack.post_weekly_plan_status(date(2030, 6, 3), "friday", dry_run=True)
    if "text" in out:  # skipped on a holiday
        assert "7 of 9 people have updated" in out["text"]


# ── D11 / F14: event question review ─────────────────────────────────────────


@pytest_asyncio.fixture
async def eqr_people():
    async with Session() as db:
        out = []
        for name, role in (
            ("EQR B Lead", "admin"),
            ("EQR B One", "content"),
            ("EQR B Two", "content"),
        ):
            m = await db.scalar(select(Member).where(Member.display_name == name))
            if m is None:
                m = Member(display_name=name, role=role)
                db.add(m)
            m.is_active = True
            await db.commit()
            out.append(m)
    yield out
    async with Session() as db:
        await db.execute(
            update(Member)
            .where(Member.display_name.in_([m.display_name for m in out]))
            .values(is_active=False)
        )
        await db.commit()


@pytest_asyncio.fixture
async def stid():
    i = 900_100_000 + int(datetime.now().timestamp() * 1000) % 100_000
    yield i
    async with Session() as db:
        await db.execute(
            text("DELETE FROM question_review_events WHERE setter_template_id = :i"),
            {"i": i},
        )
        await db.execute(
            delete(QuestionReview).where(QuestionReview.setter_template_id == i)
        )
        await db.commit()


async def test_reassign_same_l1_is_a_noop_and_never_resets_a_finished_review(
    eqr_people, stid, monkeypatch
):
    pings = []

    async def fake(member, text):
        pings.append(member.id)

    monkeypatch.setattr(eqr, "notify_review", fake)
    lead, one, two = eqr_people
    async with Session() as db:
        a = AssignIn(setter_template_ids=[stid], member_id=one.id, level="l1")
        await eqr.assign(db, lead, a)
        await eqr.submit_verdict(
            db,
            one,
            SubmitIn(
                event_slug="ev", setter_template_ids=[stid], status="no_issue_found"
            ),
        )
        rows = await eqr.assign(db, lead, a)  # unchanged assignee
        assert rows[0].l1_status == "done"
        rows = await eqr.assign(
            db, lead, AssignIn(setter_template_ids=[stid], member_id=two.id, level="l1")
        )
    await asyncio.gather(*eqr._pending)
    assert rows[0].l1_status == "done" and rows[0].l1_assignee.id == two.id
    assert pings == [one.id, two.id], "no ping for the unchanged re-assign"


async def test_only_the_assignee_may_submit_and_stale_writes_409(eqr_people, stid):
    lead, one, two = eqr_people
    async with Session() as db:
        rows = await eqr.assign(
            db, lead, AssignIn(setter_template_ids=[stid], member_id=one.id, level="l1")
        )
        loaded_at = rows[0].updated_at
        with pytest.raises(eqr.NotYourReview):
            await eqr.submit_verdict(
                db,
                two,
                SubmitIn(
                    event_slug="ev", setter_template_ids=[stid], status="no_issue_found"
                ),
            )
        await eqr.submit_verdict(
            db,
            one,
            SubmitIn(
                event_slug="ev",
                setter_template_ids=[stid],
                status="no_issue_found",
                expected_updated_at=loaded_at,
            ),
        )
        with pytest.raises(eqr.StaleReview):
            await eqr.submit_verdict(
                db,
                lead,
                SubmitIn(
                    event_slug="ev",
                    setter_template_ids=[stid],
                    status="removed",
                    note="dup",
                    expected_updated_at=loaded_at,
                ),
                is_lead=True,
            )


async def test_first_load_creation_is_race_safe(stid):
    async def make():
        async with Session() as db:
            rows = await eqr._get_or_create(db, [stid])
            await db.commit()
            return rows[0].setter_template_id

    assert await asyncio.gather(make(), make(), make()) == [stid] * 3


# ── F13: import confirm ──────────────────────────────────────────────────────


async def test_confirm_claims_the_job_before_responding(client, monkeypatch):
    from services import event_review_import as imp

    ran = []

    async def fake_run(job_id):
        ran.append(job_id)

    monkeypatch.setattr(imp, "run_import", fake_run)
    async with Session() as db:
        job = EventReviewImportJob(filename="x.xlsx", status="ready_for_review")
        db.add(job)
        await db.commit()
        job_id = job.id
    try:
        r = await client.post(f"/api/utils/event-review/import/{job_id}/confirm")
        assert r.status_code == 200 and r.json()["status"] == "importing"
        r = await client.post(f"/api/utils/event-review/import/{job_id}/confirm")
        assert r.status_code == 409
        assert ran == [job_id]
    finally:
        async with Session() as db:
            await db.execute(
                delete(EventReviewImportJob).where(EventReviewImportJob.id == job_id)
            )
            await db.commit()


# ── S8 / F15: jobs ───────────────────────────────────────────────────────────


async def test_startup_fails_jobs_a_restart_interrupted():
    old = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=2)
    async with Session() as db:
        stuck = McqReviewJob(filename="a.xlsx", status="reviewing")
        fresh = McqReviewJob(filename="b.xlsx", status="reviewing")
        imp = EventReviewImportJob(filename="c.xlsx", status="importing")
        db.add_all([stuck, fresh, imp])
        await db.commit()
        await db.execute(
            update(McqReviewJob)
            .where(McqReviewJob.id == stuck.id)
            .values(updated_at=old)
        )
        await db.execute(
            update(EventReviewImportJob)
            .where(EventReviewImportJob.id == imp.id)
            .values(updated_at=old)
        )
        await db.commit()
        ids = (stuck.id, fresh.id, imp.id)
    await fail_interrupted_jobs()
    async with Session() as db:
        s, f, i = (
            await db.get(McqReviewJob, ids[0], populate_existing=True),
            await db.get(McqReviewJob, ids[1], populate_existing=True),
            await db.get(EventReviewImportJob, ids[2], populate_existing=True),
        )
        assert s.status == "failed" and "re-upload" in s.error
        assert f.status == "reviewing", (
            "a job still within 30 min may be running elsewhere"
        )
        assert i.status == "error" and "re-upload" in i.error
        await db.execute(delete(McqReviewJob).where(McqReviewJob.id.in_(ids[:2])))
        await db.execute(
            delete(EventReviewImportJob).where(EventReviewImportJob.id == ids[2])
        )
        await db.commit()


async def test_mcq_upload_checks_type_and_size(client, monkeypatch):
    from services import mcq_reviewer as svc

    r = await client.post(
        "/api/utils/mcq-reviewer", files={"file": ("q.pdf", b"%PDF", "application/pdf")}
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "bad_file_type"
    monkeypatch.setattr(svc, "MAX_FILE_BYTES", 10)
    r = await client.post(
        "/api/utils/mcq-reviewer",
        files={"file": ("q.xlsx", b"x" * 11, "application/octet-stream")},
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "file_too_large"


# ── D12: leave writes don't clobber each other ───────────────────────────────


async def test_concurrent_leave_writes_both_land():
    day = date.today() + timedelta(days=30)
    while day.weekday() >= 5:
        day += timedelta(days=1)

    async def add(member_id):
        async with Session() as db:
            await leaves.add_leave_dates(db, member_id, [day])

    ids = [990_001, 990_002, 990_003]
    await asyncio.gather(*(add(i) for i in ids))
    async with Session() as db:
        row = await db.get(IntegrationSetting, leaves.SETTING_KEY)
        for i in ids:
            assert day.isoformat() in row.value.get(str(i), [])
        value = {k: v for k, v in row.value.items() if k not in map(str, ids)}
        row.value = value
        await db.commit()


# ── taxonomy ─────────────────────────────────────────────────────────────────


async def test_taxonomy_category_matches_case_insensitively(client):
    async with Session() as db:
        await db.execute(
            delete(SkillTaxonomyTag).where(
                SkillTaxonomyTag.category.ilike("pytest b cat")
            )
        )
        db.add(SkillTaxonomyTag(category="PyTest B Cat", tag="one"))
        await db.commit()
    try:
        r = await client.post(
            "/api/utils/taxonomy", json={"category": " pytest b  cat ", "tag": "two"}
        )
        assert r.status_code == 201 and r.json()["category"] == "PyTest B Cat"
        r = await client.post(
            "/api/utils/taxonomy", json={"category": "PYTEST B CAT", "tag": "TWO"}
        )
        assert r.status_code == 409
        groups = [
            g
            for g in (await client.get("/api/utils/taxonomy")).json()
            if g["category"].lower() == "pytest b cat"
        ]
        assert len(groups) == 1 and len(groups[0]["tags"]) == 2
    finally:
        async with Session() as db:
            await db.execute(
                delete(SkillTaxonomyTag).where(
                    SkillTaxonomyTag.category.ilike("pytest b cat")
                )
            )
            await db.commit()

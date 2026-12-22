import logging
from datetime import UTC, date, datetime, timedelta

from fastapi import APIRouter, BackgroundTasks, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import get_session
from core.dates import today
from core.deps import ADMINS, LEADS, require_role
from core.orm import SyncCursor
from core.sync_state import reconcile_stale_runs
from core.users import current_user
from integrations import jira, slack
from services import content_requests as cr

log = logging.getLogger(__name__)

admin_only = Depends(require_role(*ADMINS))
leads_only = Depends(require_role(*LEADS))

router = APIRouter(
    prefix="/api", tags=["integrations"], dependencies=[Depends(current_user)]
)


@router.get("/content-requests")
async def list_content_requests(
    status: str | None = None,
    assignee: str | None = None,
    priority: str | None = None,
    issue_type: str | None = None,
    frm: date | None = Query(None, alias="from"),
    to: date | None = None,
    q: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
    db: AsyncSession = Depends(get_session),
):
    return await cr.query(
        db,
        status=status,
        assignee=assignee,
        priority=priority,
        issue_type=issue_type,
        frm=frm,
        to=to,
        q=q,
        page=page,
        page_size=page_size,
    )


@router.get("/content-requests/filters")
async def content_request_filters(db: AsyncSession = Depends(get_session)):
    return await cr.facets(db)


@router.get("/content-requests/stats")
async def content_request_stats(
    frm: date | None = Query(None, alias="from"),
    to: date | None = None,
    db: AsyncSession = Depends(get_session),
):
    return await cr.stats(db, frm, to)


@router.post("/content-requests/sync", dependencies=[leads_only])
async def sync_content_requests():
    """On-demand version of the scheduled sync. Always calls Jira, even after an
    auth failure parked the timer — this is how you retry a fixed token."""
    return await cr.sync(force=True)


class DigestIn(BaseModel):
    kind: str
    on: date | None = None
    # A preview unless asked otherwise — posting to the team channel is not
    # something to do by accident.
    dry_run: bool = True


@router.post("/integrations/slack/digest", dependencies=[admin_only])
async def slack_digest(data: DigestIn):
    """Replaces `manage.py post_slack_daily`."""
    from core.dates import today

    return await slack.post_digest(data.on or today(), data.kind, data.dry_run)


class RollCallIn(BaseModel):
    phase: str
    on: date | None = None


@router.post("/integrations/slack/roll-call", dependencies=[admin_only])
async def slack_roll_call(data: RollCallIn):
    """On-demand version of the 11:05/19:35 cron jobs — post the roster's
    plan/update status right now, regardless of the schedule."""
    return await slack.post_roll_call(data.on or today(), data.phase)


@router.post("/integrations/email/plan-reminder", dependencies=[admin_only])
async def send_plan_reminder(
    dry_run: bool = True, db: AsyncSession = Depends(get_session)
):
    """Who would be nudged, and optionally do it now rather than waiting for 11am.
    Defaults to a dry run — sending mail is not something to do by accident."""
    from integrations import email as mail
    from services.entries import members_without_a_plan

    people = await members_without_a_plan(db, today())
    if dry_run:
        return {
            "dry_run": True,
            "would_email": [m.display_name for m in people],
            "enabled": settings.EMAIL_ENABLED,
        }
    return await mail.send_plan_reminders(people, f"{settings.FRONTEND_URL}/my-day")


@router.get("/integrations/jira/health")
async def jira_health(db: AsyncSession = Depends(get_session)):
    """Config + credential check. Never writes."""
    try:
        cfg = await jira.config(db)
    except jira.JiraDisabled as e:
        return {"ok": False, "reason": str(e)}
    async with jira._client() as c:
        r = await c.get("/rest/api/3/myself")
    return {
        "ok": r.status_code < 400,
        "project_key": cfg["project_key"],
        "issue_type": cfg["issue_type"],
        "account": r.json().get("displayName") if r.status_code < 400 else None,
        "error": None if r.status_code < 400 else jira._explain(r),
    }


@router.post("/integrations/jira/retry-pending", dependencies=[admin_only])
async def retry_pending():
    """The only place `failed` items get retried — a person clicked this, so
    trying a permanently-broken item again is a deliberate choice, not the
    automatic 5-minute sweep hammering it forever (see sweep_pending)."""
    return {"retried": await jira.sweep_pending(include_failed=True)}


@router.get("/meta/sync-status")
async def sync_status(db: AsyncSession = Depends(get_session)):
    await reconcile_stale_runs()
    rows = await db.scalars(select(SyncCursor))
    return [
        {
            "key": r.key,
            "last_synced_at": r.last_synced_at,
            "last_status": r.last_status,
            "last_error": r.last_error,
            "started_at": r.started_at,
            # Old names, until the frontend moves to the ones above.
            "status": r.last_status,
            "error": r.last_error,
        }
        for r in rows
    ]


async def _sync_history(force: bool = False) -> None:
    """Background body of the on-demand sync. Failures are already recorded on
    the cursor by `sync_run`; this only keeps them out of the server log's
    unhandled-exception path."""
    from scripts.backfill_jira import sync_history

    try:
        await sync_history(force)
    except Exception:
        log.exception("jira history sync failed")


@router.post("/integrations/jira/sync", dependencies=[leads_only])
async def sync_jira_history(
    background: BackgroundTasks,
    force: bool = False,
    db: AsyncSession = Depends(get_session),
):
    """Refresh ticket and effort data from Jira. Called when the dashboard opens.

    Returns immediately — a first pass reads ~1,200 issues and would time out the
    request. Poll `/api/meta/sync-status` (key `jira_backfill`) for the result.
    The background run takes the real lock; the checks here only answer the
    caller honestly about whether one will start.
    """
    from scripts.backfill_jira import CURSOR, cooldown_left

    cursor = await db.get(SyncCursor, CURSOR)
    if (
        cursor is not None
        and cursor.last_status == "running"
        and cursor.started_at is not None
        # A run that died with its process would otherwise block forever.
        and datetime.now(UTC).replace(tzinfo=None) - cursor.started_at
        < timedelta(minutes=30)
    ):
        return {"started": False, "reason": "running"}
    if await cooldown_left(force):
        return {"started": False, "reason": "cooldown"}
    background.add_task(_sync_history, force)
    return {"started": True}

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import engine, get_session
from core.dates import month_bounds
from core.deps import require_role
from core.users import current_user
from services import content_health as ch

router = APIRouter(
    prefix="/api", tags=["content-health"], dependencies=[Depends(current_user)]
)


leads_only = Depends(require_role())


async def sync_running(key: str) -> bool:
    """Whether a core.sync_state run holds `key` right now. Probes the same
    advisory lock and lets it go at once, so a crashed run's stale 'running'
    row never blocks a fresh start."""
    async with engine.connect() as conn, conn.begin():
        got = await conn.scalar(
            text("SELECT pg_try_advisory_xact_lock(hashtext(:k))"),
            {"k": f"sync:{key}"},
        )
    return not got


@router.get("/content-health/overview")
async def content_health_overview(
    frm: date = Query(..., alias="from"),
    to: date = Query(...),
    db: AsyncSession = Depends(get_session),
):
    return await ch.usage_overview(db, frm, to)


@router.get("/content-health/coverage")
async def content_health_coverage(
    problem_type: str,
    frm: date = Query(..., alias="from"),
    to: date = Query(...),
    db: AsyncSession = Depends(get_session),
):
    return await ch.topic_breakdown(db, problem_type, frm, to)


@router.get("/content-health/companies")
async def content_health_companies(
    problem_type: str,
    frm: date = Query(..., alias="from"),
    to: date = Query(...),
    db: AsyncSession = Depends(get_session),
):
    return await ch.top_companies(db, problem_type, frm, to)


@router.post("/integrations/redash/sync", dependencies=[leads_only])
async def sync_redash(
    background: BackgroundTasks,
    frm: date = Query(..., alias="from"),
    to: date = Query(...),
):
    """Kicks off in the background — a run can take a long time (many slow,
    sequential Redash queries), so that's expected, not a timeout to chase.
    Poll /api/meta/sync-status for the result, same as the Jira sync.

    from/to must bound a single full calendar month — content_health rows are
    read back by exact (period_from, period_to) match, so a stray sub-month
    range (e.g. a single day) creates a bogus period no reader expects, sitting
    alongside the real month with zeroed test counts."""
    if (frm, to) != month_bounds(frm):
        raise HTTPException(
            422,
            {
                "code": "validation",
                "detail": "Pick one whole calendar month (first to last day).",
            },
        )
    if await sync_running(ch.CURSOR):
        return {"started": False, "reason": "running"}
    background.add_task(ch.sync, frm, to)
    return {"started": True}

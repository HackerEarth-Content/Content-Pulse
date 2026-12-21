from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_session
from core.deps import ADMINS, LEADS, Viewer, get_viewer, require_role
from core.users import current_user
from schemas.weekly_plan import (
    WeeklyPlanCompletionOut,
    WeeklyPlanItemIn,
    WeeklyPlanItemOut,
    WeeklyPlanItemPatch,
    WeeklyPlanOverrideIn,
    WeeklyPlanOverrideOut,
    WeeklyPlanWindowOut,
)
from services import weekly_plan as svc

router = APIRouter(
    prefix="/api/weekly-plan",
    tags=["weekly-plan"],
    dependencies=[Depends(current_user)],
)

leads_only = Depends(require_role(*LEADS))
admin_only = Depends(require_role(*ADMINS))


def _target_member(viewer: Viewer, requested: int | None) -> int:
    """Everyone defaults to their own week; a lead may name someone else's."""
    target = viewer.scope(requested)
    if target is None:
        target = viewer.member.id if viewer.member else None
    if target is None:
        raise svc.err(403, "no_member", "Your account isn't linked to a team member.")
    return target


@router.get("", response_model=list[WeeklyPlanItemOut])
async def list_weekly_plan(
    week: date,
    member_id: int | None = None,
    db: AsyncSession = Depends(get_session),
    viewer: Viewer = Depends(get_viewer),
):
    # A lead asking for no one in particular means "show me the team", not
    # "show me my own plan" — `_target_member` exists for everyone else, who
    # has no "everyone" mode to fall back to.
    if viewer.is_lead and member_id is None:
        items = await svc.list_items_for_all(db, week)
    else:
        target = _target_member(viewer, member_id)
        items = await svc.list_items(db, target, week)
    return [WeeklyPlanItemOut.of(i) for i in items]


@router.post("/items", response_model=WeeklyPlanItemOut, status_code=201)
async def create_weekly_plan_item(
    body: WeeklyPlanItemIn,
    db: AsyncSession = Depends(get_session),
    viewer: Viewer = Depends(get_viewer),
):
    # Always filed as yourself — a weekly plan is a self-report, not something
    # a lead files on someone else's behalf.
    if viewer.member is None:
        raise svc.err(403, "no_member", "Your account isn't linked to a team member.")
    item = await svc.create_item(db, viewer.member.id, body.week_start, body.action)
    return WeeklyPlanItemOut.of(item)


@router.patch("/items/{item_id}", response_model=WeeklyPlanItemOut)
async def patch_weekly_plan_item(
    item_id: int,
    body: WeeklyPlanItemPatch,
    db: AsyncSession = Depends(get_session),
    viewer: Viewer = Depends(get_viewer),
):
    # Only the row's own member may reword it or record an achievement. An
    # admin may also move the status of anyone's item, in any week.
    status_only = body.action is None and body.achievement is None
    admin_status = viewer.role in ADMINS and status_only
    if viewer.member is None and not admin_status:
        raise svc.err(403, "no_member", "Your account isn't linked to a team member.")
    item = await svc.patch_item(
        db,
        item_id,
        None if admin_status else viewer.member.id,
        status=body.status,
        achievement=body.achievement,
        action=body.action,
    )
    return WeeklyPlanItemOut.of(item)


@router.delete("/items/{item_id}", status_code=204)
async def delete_weekly_plan_item(
    item_id: int,
    db: AsyncSession = Depends(get_session),
    viewer: Viewer = Depends(get_viewer),
):
    if viewer.member is None and not viewer.is_lead:
        raise svc.err(403, "no_member", "Your account isn't linked to a team member.")
    await svc.delete_item(
        db,
        item_id,
        viewer.member.id if viewer.member else None,
        is_lead=viewer.is_lead,
    )


@router.get("/window", response_model=WeeklyPlanWindowOut)
async def weekly_plan_window(db: AsyncSession = Depends(get_session)):
    return await svc.window(db)


@router.get(
    "/completion", response_model=WeeklyPlanCompletionOut, dependencies=[leads_only]
)
async def weekly_plan_completion(week: date, db: AsyncSession = Depends(get_session)):
    return await svc.completion(db, week)


@router.get("/override", response_model=WeeklyPlanOverrideOut)
async def get_weekly_plan_override(db: AsyncSession = Depends(get_session)):
    return await svc.override_state(db)


@router.post(
    "/override", response_model=WeeklyPlanOverrideOut, dependencies=[admin_only]
)
async def open_weekly_plan_override(
    body: WeeklyPlanOverrideIn,
    db: AsyncSession = Depends(get_session),
    viewer: Viewer = Depends(get_viewer),
):
    return await svc.open_override(db, body.phase, viewer.user.email or "admin")


@router.delete("/override", status_code=204, dependencies=[admin_only])
async def close_weekly_plan_override(db: AsyncSession = Depends(get_session)):
    await svc.close_override(db)

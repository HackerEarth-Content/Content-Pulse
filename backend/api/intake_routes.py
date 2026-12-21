"""Slack Workflow Builder webhook. Token-authenticated, not cookie — this is
the one route a browser never calls."""

from __future__ import annotations

import secrets
from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, Header
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import get_session
from core.dates import today
from core.orm import DailyEntry, EntryItem, EntryItemStatusEvent, Member, TaskType
from integrations import slack
from schemas.entries import ItemIn, PlanIn
from services import entries as entries_svc
from services import publish
from services.entries import err

router = APIRouter(prefix="/api/intake", tags=["intake"])


class IntakeItem(BaseModel):
    task_type: str = Field(alias="taskType")
    question_type: str | None = Field(default=None, alias="questionType")
    customer: str | None = None
    count: int | None = Field(default=None, gt=0)
    notes: str | None = None
    # Opt in, same as the web form — a Slack-filed plan used to ticket every item.
    create_jira: bool = Field(default=False, alias="createJira")

    model_config = {"populate_by_name": True}


class IntakePayload(BaseModel):
    member: str
    kind: str = Field(pattern="^(plan|update)$")
    # Not named `date` — that would shadow the imported type in this namespace.
    entry_date: date | None = Field(default=None, alias="date")
    raw_text: str | None = Field(default=None, alias="rawText")
    items: list[IntakeItem] = []
    # Send a stable value and a retried webhook won't duplicate the entry.
    idempotency_key: str | None = Field(default=None, alias="idempotencyKey")

    model_config = {"populate_by_name": True}


async def verify_token(x_intake_token: str = Header(default="")) -> None:
    if not settings.INTAKE_TOKEN:
        raise err(503, "intake_disabled", "INTAKE_TOKEN is not configured.")
    # compare_digest, not == — a plain compare leaks the token by timing.
    if not secrets.compare_digest(x_intake_token, settings.INTAKE_TOKEN):
        raise err(401, "bad_token", "Invalid or missing X-Intake-Token.")


@router.post("/slack", dependencies=[Depends(verify_token)], status_code=201)
async def intake(
    payload: IntakePayload,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_session),
):
    if payload.idempotency_key:
        existing = await db.scalar(
            select(DailyEntry.id).where(
                DailyEntry.idempotency_key == payload.idempotency_key
            )
        )
        if existing:
            return {"entry_id": existing, "items": 0, "duplicate": True}

    name = payload.member.strip()
    member = await db.scalar(
        select(Member).where(func.lower(func.trim(Member.display_name)) == name.lower())
    )
    # The Django app get_or_create'd here, so every typo minted a new member and
    # split that person's metrics across the duplicates. Reject instead.
    if member is None:
        raise err(
            422,
            "unknown_member",
            f"No member named {name!r}. Add them first, or fix the Slack workflow.",
        )

    entry_date = payload.entry_date or today()
    types = {
        name.lower(): id_
        for name, id_ in await db.execute(
            select(func.lower(TaskType.name), TaskType.id)
        )
    }
    task_type_ids = []
    for raw in payload.items:
        if (task_type_id := types.get(raw.task_type.strip().lower())) is None:
            raise err(
                422, "unknown_task_type", f"No task type named {raw.task_type!r}."
            )
        task_type_ids.append(task_type_id)

    if payload.kind == "plan":
        # The web form's own path: same 409 rules (a Jira-synced mirror day is
        # upgraded, not a clash), same opt-in, same Jira/Slack dispatch.
        # `model_construct` because Slack items may lack the notes and due date
        # the web form requires.
        plan = PlanIn.model_construct(
            member_id=member.id,
            entry_date=entry_date,
            raw_text=payload.raw_text,
            post_at=None,
            idempotency_key=payload.idempotency_key,
            items=[
                ItemIn.model_construct(
                    task_type_id=task_type_id,
                    pipeline="content_task",
                    question_type_ids=[],
                    customer=raw.customer,
                    count=raw.count,
                    notes=raw.notes,
                    due_at=None,
                    effort_minutes=None,
                    status="open",
                    create_jira=raw.create_jira,
                    parent_issue_key=None,
                )
                for raw, task_type_id in zip(payload.items, task_type_ids, strict=True)
            ],
        )
        entry = await entries_svc.create_plan(db, plan, None, source="slack")
        await publish.dispatch(db, background, entry)
        # `dispatch` only posts to Slack for today's entries; intake always did.
        if entry.entry_date != today():
            background.add_task(slack.post_entry, entry.id)
        return {"entry_id": entry.id, "items": len(plan.items), "duplicate": False}

    entry = DailyEntry(
        member_id=member.id,
        entry_date=entry_date,
        kind=payload.kind,
        raw_text=payload.raw_text,
        source="slack",
        idempotency_key=payload.idempotency_key,
    )
    db.add(entry)
    await db.flush()

    for order, (raw, task_type_id) in enumerate(
        zip(payload.items, task_type_ids, strict=True)
    ):
        item = EntryItem(
            entry_id=entry.id,
            task_type_id=task_type_id,
            customer=raw.customer,
            count=raw.count,
            notes=raw.notes,
            status="closed",
            sort_order=order,
        )
        db.add(item)
        await db.flush()
        db.add(
            EntryItemStatusEvent(
                entry_item_id=item.id, to_status="closed", source="slack"
            )
        )

    await db.commit()
    background.add_task(slack.post_entry, entry.id)
    return {"entry_id": entry.id, "items": len(payload.items), "duplicate": False}

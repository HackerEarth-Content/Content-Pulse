"""One run at a time per sync, with its state visible in `sync_cursors`.

    from core.sync_state import sync_run

    async with sync_run("content_issues") as started:
        if not started:
            return {"started": False, "reason": "running"}
        ...do the sync...

On entry, takes a Postgres advisory lock keyed on `key`. If another run (this
process or another one) holds it, yields False and writes nothing. Otherwise
marks the cursor row `last_status='running'`, `started_at=now()`,
`last_error=NULL`, and yields True. On exit:

  * the body raised        -> `last_status='error'`, `last_error=<message>`,
                              then the exception propagates;
  * the body returned and the row still says `running`
                           -> `last_status='ok'`, `last_synced_at=now()`;
  * the run was cancelled (server shutting down)
                           -> `last_status='error'`, then re-raised;
  * the body wrote its own status (e.g. 'ok' with its own incremental
    `last_synced_at`, or 'disabled'/'auth_failed'/'error' for a handled
    failure) -> left as the body wrote it.

A killed process (deploy, OOM) writes nothing, so `reconcile_stale_runs`
clears any `running` row whose lock nobody holds.

The lock is a transaction-level lock held on a dedicated connection for the
whole run, not a session-level one: production sits behind Supabase's
transaction pooler, which can hand a session-level unlock to a different
server connection than the one that took the lock. An open transaction pins
the server connection, so the lock and its release always meet. Status
writes go through their own short sessions so they are visible immediately.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert

from core.database import Session, engine
from core.orm import SyncCursor


async def _write(key: str, **values) -> None:
    async with Session() as db:
        await db.execute(
            insert(SyncCursor)
            .values(key=key, **values)
            .on_conflict_do_update(index_elements=["key"], set_=values)
        )
        await db.commit()


async def _try_lock(conn, key: str) -> bool:
    return await conn.scalar(
        text("SELECT pg_try_advisory_xact_lock(hashtext(:k))"), {"k": f"sync:{key}"}
    )


async def reconcile_stale_runs() -> None:
    async with Session() as db:
        keys = (
            await db.scalars(
                select(SyncCursor.key).where(SyncCursor.last_status == "running")
            )
        ).all()
    for key in keys:
        # Updated while holding the lock, so no new run can slip in between.
        async with engine.connect() as conn, conn.begin():
            if await _try_lock(conn, key):
                await conn.execute(
                    update(SyncCursor)
                    .where(SyncCursor.key == key, SyncCursor.last_status == "running")
                    .values(
                        last_status="error",
                        last_error="Interrupted by a server restart. Run the sync again.",
                    )
                )


@asynccontextmanager
async def sync_run(key: str) -> AsyncIterator[bool]:
    async with engine.connect() as conn, conn.begin():
        if not await _try_lock(conn, key):
            yield False
            return
        await _write(key, last_status="running", started_at=func.now(), last_error=None)
        try:
            yield True
        except asyncio.CancelledError:
            await asyncio.shield(
                _write(key, last_status="error", last_error="Interrupted by shutdown.")
            )
            raise
        except Exception as e:
            await _write(key, last_status="error", last_error=str(e)[:500] or repr(e))
            raise
        async with Session() as db:
            await db.execute(
                update(SyncCursor)
                .where(SyncCursor.key == key, SyncCursor.last_status == "running")
                .values(last_status="ok", last_synced_at=func.now())
            )
            await db.commit()

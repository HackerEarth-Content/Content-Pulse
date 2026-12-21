"""Seed question_reviews / question_review_events with the REAL already-reviewed
data from a reference workbook's assessment sheets, then best-effort enrich
each event from live Redash (see EVENT_QUESTION_REVIEW.md).

    uv run python -m scripts.seed_event_review

Clears (only) the Event Question Review tables first — question_reviews,
question_review_events, event_review_syncs — since this script is the sole
source of local EQR test data; nothing else in the app writes to them. The
earlier synthetic "Demo Reviewer A/B" members are deactivated, not deleted
(history rows may still reference them).

Reviewer names in the sheet are first names only ("Vishal", "Shivendra", ...)
and are resolved dynamically against existing `members.display_name` rows —
see `services.event_review_import.resolve_reviewer`, shared with the
admin-facing import feature so the two never drift. A name with no unique
match is left unassigned (warned, not fatal): never a fake account.

WORKBOOK FORMAT — what any file handed to this script needs:
  * A "data sheet" is any sheet whose header row (row 1) has both a
    `QuestionType` column and a `Setter Template ID` (or `Setter ID`) column
    — anything else (a summary tab, notes, a blank sheet) is skipped
    automatically, no config needed.
  * The sheet's NAME is used as the event slug everywhere (Redash lookup,
    the app's own event URL) — it must match the real HackerEarth event
    slug, or Redash enrichment silently returns nothing for that sheet and
    only the sheet's own columns get used.
  * Required columns: QuestionType, Problem ID, Setter Template ID (or
    Setter ID), Title, Level, Tags, Score, Description.
  * Optional review columns: L1 reviewer, L1 review status, L1 review
    comments, L2 reviewer, L2 review status, L2 review comments. Missing
    entirely is fine — those questions just seed as fully unreviewed.
  * L1/L2 review status vocabulary is a closed set (see L1_VERDICT_MAP /
    L2_VERDICT_MAP below) — a status string outside that set is reported
    and left without a verdict rather than guessed at. Add new grading
    vocabulary to those maps as it comes up.
  * Trailing blank rows are fine (stops at the first row with no ID); a row
    with every column but a blank ID is skipped, not an error.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

from openpyxl import load_workbook
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import Session
from core.orm import EventReviewSync, Member, QuestionReview, QuestionReviewEvent
from services.event_review import (
    EventReviewError,
    _apply_redash_fields,
    _fetch_redash_rows,
)
from services.event_review_import import (
    apply_l1,
    apply_l2,
    classify_l1,
    classify_l2,
    clean,
    discover_data_sheets,
    read_sheet,
    resolve_reviewer,
)

XLSX_PATH = Path(
    "/home/hackerearth478/Downloads/Copy of Egnyte - Assessment review.xlsx"
)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def _enrich_from_redash(
    db: AsyncSession, slug: str, seeded: dict[int, QuestionReview], when: datetime
) -> list[int]:
    """Best-effort: fills the fields the sheet doesn't have (workspace,
    created_by, added_by, company, library_type, content_created_at) and lets
    Redash's copy of title/level/tags/score/description win, since Redash is
    this app's declared source of truth for question content everywhere
    else. Redash is VPN-gated and expected to occasionally be unreachable —
    that's not fatal here, just means this sheet keeps its own field values.

    Also seeds a bare (unreviewed) row for any question Redash returns that
    the sheet doesn't have — the event's live question set can drift from a
    point-in-time export — so the cached id list matches current reality
    instead of silently going stale forever (event_review_syncs has no TTL).
    Returns the full id list (sheet ∪ live) to cache.
    """
    try:
        redash_rows = await _fetch_redash_rows(slug)
    except EventReviewError as e:
        print(
            f"  ! Redash unreachable for {slug!r} ({e}) — enrichment skipped, sheet fields kept"
        )
        return list(seeded)

    redash_by_id = {int(r["Setter Template ID"]): r for r in redash_rows}
    for stid, qr in seeded.items():
        if stid in redash_by_id:
            _apply_redash_fields(qr, redash_by_id[stid], when)

    new_ids = set(redash_by_id) - set(seeded)
    for stid in new_ids:
        qr = await db.get(QuestionReview, stid)
        if qr is None:
            qr = QuestionReview(setter_template_id=stid)
            db.add(qr)
        _apply_redash_fields(qr, redash_by_id[stid], when)
        # No review columns for this one — it wasn't in the sheet at all,
        # genuinely unreviewed, not just missing data.

    gone = set(seeded) - set(redash_by_id)
    print(
        f"  {slug}: enriched {len(redash_by_id) - len(new_ids)}, +{len(new_ids)} new since sheet, {len(gone)} no longer live"
    )
    return sorted(set(seeded) | set(redash_by_id))


async def main() -> None:
    async with Session() as db:
        await db.execute(delete(QuestionReviewEvent))
        await db.execute(delete(QuestionReview))
        await db.execute(delete(EventReviewSync))
        await db.execute(
            update(Member)
            .where(Member.display_name.in_(("Demo Reviewer A", "Demo Reviewer B")))
            .values(is_active=False)
        )
        await db.commit()

        wb = load_workbook(XLSX_PATH, data_only=True)
        sheet_names = discover_data_sheets(wb)
        if not sheet_names:
            raise RuntimeError(
                f"No review sheets found in {XLSX_PATH} — a data sheet needs a header row "
                "with a QuestionType column and a Setter Template ID (or Setter ID) column."
            )

        reviewer_cache: dict[str, int | None] = {}
        total_rows = total_events = 0
        # No real per-sheet dates in the source — spread sheets across time
        # in workbook order (oldest first), most recent landing 5 days ago.
        n = len(sheet_names)

        for i, slug in enumerate(sheet_names):
            rows = read_sheet(wb[slug])
            anchor = _now() - timedelta(days=5 + 30 * (n - 1 - i))
            seeded: dict[int, QuestionReview] = {}

            for row_i, d in enumerate(rows):
                stid = d["_stid"]
                qr = await db.get(QuestionReview, stid)
                if qr is None:
                    qr = QuestionReview(setter_template_id=stid)
                    db.add(qr)
                seeded[stid] = qr

                # Spread rows across a few days either side of the anchor,
                # and put each row's L2 sign-off visibly after its own L1
                # review, rather than stamping every row (and both levels)
                # with one identical instant, which read as a bulk-import
                # artifact.
                l1_when = anchor - timedelta(hours=(row_i * 7) % 96)
                l2_when = l1_when + timedelta(hours=4 + (row_i * 3) % 44)

                qr.question_type = clean(d.get("QuestionType"))
                qr.problem_id = int(d.get("Problem ID") or 0)
                qr.title = clean(d.get("Title"))
                qr.level = clean(d.get("Level"))
                qr.tags = [
                    t.strip() for t in clean(d.get("Tags")).split(",") if t.strip()
                ]
                qr.score = int(d.get("Score") or 0)
                qr.description = clean(d.get("Description"))
                qr.last_reviewed_slug = slug
                qr.synced_at = anchor

                l1_reviewer, w1 = await resolve_reviewer(
                    db, reviewer_cache, clean(d.get("L1 reviewer"))
                )
                l2_reviewer, w2 = await resolve_reviewer(
                    db, reviewer_cache, clean(d.get("L2 reviewer"))
                )
                if w1:
                    print(f"  ! {w1}, leaving unassigned")
                if w2:
                    print(f"  ! {w2}, leaving unassigned")

                l1_outcome = classify_l1(
                    clean(d.get("L1 review status")), clean(d.get("L1 review comments"))
                )
                l2_outcome = classify_l2(
                    clean(d.get("L2 review status")), clean(d.get("L2 review comments"))
                )
                if l1_outcome and l1_outcome.warning:
                    print(f"  ! {l1_outcome.warning} on {stid}, leaving unset")
                if l2_outcome and l2_outcome.warning:
                    print(f"  ! {l2_outcome.warning} on {stid}, leaving unset")

                events = [
                    (apply_l1(qr, l1_reviewer, l1_outcome, l1_when), l1_when),
                    (apply_l2(qr, l2_reviewer, l2_outcome, l2_when), l2_when),
                ]
                for event, ts in events:
                    if event is None:
                        continue
                    level, actor_id, verdict, note = event
                    db.add(
                        QuestionReviewEvent(
                            setter_template_id=stid,
                            event_slug=slug,
                            level=level,
                            actor_member_id=actor_id,
                            verdict=verdict,
                            note=note or "",
                            created_at=ts,
                        )
                    )
                    total_events += 1

            all_ids = await _enrich_from_redash(db, slug, seeded, anchor)
            db.add(
                EventReviewSync(
                    event_slug=slug, setter_template_ids=all_ids, synced_at=anchor
                )
            )
            total_rows += len(rows)
            print(f"  {slug}: {len(rows)} questions from sheet")

        await db.commit()
        print(
            f"Seeded {total_rows} question rows, {total_events} history events across {n} events."
        )
        print("Try slugs:", ", ".join(sheet_names))


if __name__ == "__main__":
    asyncio.run(main())

"""Shared schema types."""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import PlainSerializer


def _utc_iso(v: datetime) -> str:
    return (
        (v if v.tzinfo else v.replace(tzinfo=UTC))
        .astimezone(UTC)
        .isoformat()
        .replace("+00:00", "Z")
    )


# A naive column holding a UTC instant (server `now()`), sent with a "Z" so the
# browser doesn't read it as local time. Not for IST wall-clock columns
# (post_at, posted_at), which must stay offset-less.
UtcDatetime = Annotated[datetime, PlainSerializer(_utc_iso, return_type=str)]

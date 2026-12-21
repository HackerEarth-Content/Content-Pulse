from __future__ import annotations

from typing import Annotated
from urllib.parse import urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from schemas import UtcDatetime


def _http_url(v: str) -> str:
    """Only web links: a `javascript:` URL would run when a lead opens this
    member's board, and a scheme-less one opens as an in-app path. Kept as the
    string the user typed rather than pydantic's normalised AnyHttpUrl."""
    v = v.strip()
    parts = urlsplit(v)
    if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
        raise ValueError("Enter a full web link starting with http:// or https://")
    return v


HttpUrlStr = Annotated[str, Field(min_length=1), AfterValidator(_http_url)]


class QuickLinkIn(BaseModel):
    name: str = Field(min_length=1)
    url: HttpUrlStr


class QuickLinkPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1)
    url: HttpUrlStr | None = None


class QuickLinkOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    member_id: int
    name: str
    url: str
    sort_order: int
    updated_at: UtcDatetime

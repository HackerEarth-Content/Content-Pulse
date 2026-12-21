"""Jira Cloud v3 — one issue per task, plus status transitions.

Async port of the Django tracker's jira_client.py. Two behaviours are carried
over verbatim because they encode real quirks of the TCE workflow:

  * "Done" isn't reachable from "To Do" — you must step through "In Progress".
  * The Done transition has validators requiring Task Type / Question type /
    Test count / Effort Logged, even though the schema marks them optional.

Everything that was hardcoded there now lives in `integration_settings`.
"""

from __future__ import annotations

import asyncio
import base64
import logging
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from core.config import settings
from core.database import Session
from core.orm import PIPELINES, AuditLog, DailyEntry, EntryItem, IntegrationSetting

log = logging.getLogger(__name__)

# Inverse of core.orm.PIPELINES, so the two never drift apart.
ISSUE_TYPES = {slug: name for name, slug in PIPELINES.items()}
# Only these carry a customer field in Jira.
CUSTOMER_TYPES = {"Content Requests"}
# Leaf-level types this app creates or Jira already treats as a leaf — Jira's
# hierarchy refuses to let either kind parent another issue.
NON_PARENT_TYPES = {"Content Tasks", "TCE subtask"}

DEFAULTS: dict[str, Any] = {
    "project_key": "TCE",
    "issue_type": "Content Tasks",
    "customer_field": "customfield_10225",
    # Content Tasks and their container types are the same Jira hierarchy
    # level, so `parent` can't link them — this issue-link type carries that
    # relationship instead. "Relates" is the only generic type this project
    # has; swap it for a dedicated one if TCE ever adds "is part of".
    "parent_link_type": "Relates",
    "status_names": {
        "open": ["To Do"],
        "in_progress": ["In Progress"],
        "blocked": ["Blocked"],
        "closed": ["Done"],
    },
    # Validator-required custom fields on the Done transition, with the neutral
    # fallbacks the Django client used.
    "done_fields": {
        "task_type": "customfield_10230",
        "question_count": "customfield_10233",
        "test_count": "customfield_10234",
        "question_type": "customfield_10235",
        "due_at": "customfield_10521",
        "effort_logged": "customfield_10526",
        "question_type_fallback_id": "10244",
    },
}


class JiraDisabled(Exception):
    """No credentials, or writes are switched off. Callers treat this as skip."""


def _writes_allowed() -> None:
    """Guard on every mutating call. Reads never go through this."""
    if not settings.JIRA_WRITES_ENABLED:
        raise JiraDisabled("JIRA_WRITES_ENABLED is off — no issue was created or moved")


async def config(db) -> dict[str, Any]:
    if not (settings.JIRA_API_TOKEN and settings.JIRA_EMAIL and settings.JIRA_BASE_URL):
        raise JiraDisabled("JIRA_EMAIL / JIRA_API_TOKEN not set")
    row = await db.get(IntegrationSetting, "jira")
    return {**DEFAULTS, **(row.value if row else {})}


async def _send(c: httpx.AsyncClient, method: str, path: str, **kw) -> httpx.Response:
    """One retry policy for every Jira call.

    429 carries Retry-After and must be obeyed — ignoring it is how an account
    gets throttled harder. 5xx is transient, so back off. 4xx is our mistake and
    retrying just repeats it, so it returns immediately.

    Except a 5xx on issue *create*: Jira can 502 after it has already made the
    issue, and re-POSTing is how duplicate tickets were born. That one fails
    instead, and the retry path finds the issue by its label (`_find_labelled`).
    """
    retry_5xx = not (method == "POST" and path == "/rest/api/3/issue")
    delay = 1.0
    for attempt in range(4):
        r = await c.request(method, path, **kw)
        if r.status_code == 429:
            wait = float(r.headers.get("Retry-After") or delay)
            log.warning(
                "jira rate limited, waiting %.1fs (attempt %d)", wait, attempt + 1
            )
            await asyncio.sleep(min(wait, 60))
        elif 500 <= r.status_code < 600 and retry_5xx:
            log.warning("jira %s on %s, retrying in %.1fs", r.status_code, path, delay)
            await asyncio.sleep(delay)
        else:
            return r
        delay *= 2
    return r


def _client() -> httpx.AsyncClient:
    auth = base64.b64encode(
        f"{settings.JIRA_EMAIL}:{settings.JIRA_API_TOKEN}".encode()
    ).decode()
    return httpx.AsyncClient(
        base_url=settings.JIRA_BASE_URL,
        headers={"Authorization": f"Basic {auth}", "Accept": "application/json"},
        timeout=20,
    )


def _explain(r: httpx.Response) -> str:
    try:
        body = r.json()
    except ValueError:
        return f"HTTP {r.status_code}: {r.text[:200]}"
    detail = body.get("errorMessages") or [
        f"{k}: {v}" for k, v in (body.get("errors") or {}).items()
    ]
    return f"HTTP {r.status_code}: {'; '.join(map(str, detail)) or r.text[:200]}"


async def issue_exists(db, key: str) -> bool:
    """A parent-eligibility check — Content Requests must reference a real,
    linkable parent issue, verified once at creation time rather than trusted
    blind. Reads are always allowed, so this runs regardless of
    JIRA_WRITES_ENABLED.

    Existing isn't enough: Jira's own hierarchy rejects a Content Task or a
    subtask as somebody else's parent ("Please select valid parent issue.")
    even though the key resolves fine, so that class of key must be treated
    as not-a-valid-parent here too rather than surfacing that 400 only once
    `create_issue` actually tries to use it.
    """
    await config(db)  # raises JiraDisabled if credentials aren't set
    async with _client() as c:
        r = await c.get(f"/rest/api/3/issue/{key}", params={"fields": "issuetype"})
    if r.status_code == 404:
        return False
    if r.status_code >= 400:
        raise RuntimeError(_explain(r))
    issue_type = r.json()["fields"]["issuetype"]["name"]
    return issue_type not in NON_PARENT_TYPES


def _adf(text: str) -> dict:
    return {
        "type": "doc",
        "version": 1,
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "text", "text": line}] if line else [],
            }
            for line in (text or "").split("\n")
        ],
    }


async def option_ids(
    db, c: httpx.AsyncClient, cfg: dict, issue_type: str, force_refresh: bool = False
) -> dict[str, dict]:
    """Jira wants option *ids*, not the labels we store. Fetch the map once from
    createmeta and cache it — 45 Task Types and 11 Question types that change
    about never. Refreshed by deleting the `jira_options` settings row, or by
    passing `force_refresh` when a caller's own lookup just missed and a new
    Jira-side option is the likely reason."""
    key = f"jira_options:{issue_type}"
    row = await db.get(IntegrationSetting, key)
    if row is not None:
        # Even "changes about never" picklists get edited eventually — an
        # option renamed or re-ordered in Jira leaves the id we cached
        # pointing at a different label forever, with nothing to notice the
        # drift, since a stale id still "matches" (see `create_issue`, which
        # only refreshes when a name finds *no* id at all). A week-old cache
        # is refreshed unconditionally so that drift can't stand indefinitely.
        stale = datetime.now(UTC).replace(tzinfo=None) - row.updated_at > timedelta(
            days=7
        )
        if not force_refresh and not stale:
            return row.value

    r = await c.get("/rest/api/3/issue/createmeta/TCE/issuetypes")
    # Jira's own issue type names carry stray whitespace ("HC Request " with a
    # trailing space) that ours never will, so a bare lookup missed real types.
    types = {t["name"].strip(): t["id"] for t in r.json().get("issueTypes", [])}
    issue_type = issue_type.strip()
    if issue_type not in types:
        raise RuntimeError(f"Jira has no issue type {issue_type!r}")
    r = await c.get(f"/rest/api/3/issue/createmeta/TCE/issuetypes/{types[issue_type]}")
    fields = {f["fieldId"]: f for f in r.json().get("fields", [])}

    f = cfg["done_fields"]
    value = {
        name: {
            o["value"]: o["id"]
            for o in (fields.get(fid, {}).get("allowedValues") or [])
        }
        for name, fid in (
            ("task_type", f["task_type"]),
            ("question_type", f["question_type"]),
        )
    }
    # Upsert, and no commit: two pushes refreshing at once used to race on a
    # delete+insert, and a commit here ended the caller's transaction mid-push.
    await db.execute(
        pg_insert(IntegrationSetting)
        .values(key=key, value=value)
        .on_conflict_do_update(
            index_elements=["key"], set_={"value": value, "updated_at": func.now()}
        )
    )
    return value


def _find_option(options: dict[str, str], name: str) -> str | None:
    """Exact match first, then case/whitespace-insensitive — Jira's picklist
    label and our stored name have drifted before (`Other` vs `Others`)."""
    if (id_ := options.get(name)) is not None:
        return id_
    folded = name.strip().casefold()
    for label, id_ in options.items():
        if label.strip().casefold() == folded:
            return id_
    return None


async def _account_id(db, c: httpx.AsyncClient, member) -> str | None:
    """`jira_account_id` was never written anywhere, so it was always empty and
    every issue landed unassigned — Jira's project default (a specific person,
    not "nobody") silently ate the assignment instead. Resolve it from the
    member's email on first use and cache it, so this self-heals per person
    instead of needing a manual admin step.
    """
    if member.jira_account_id:
        return member.jira_account_id
    if not getattr(member, "email", None):
        return None
    r = await c.get(
        "/rest/api/3/user/search", params={"query": member.email, "maxResults": 1}
    )
    users = r.json() if r.status_code < 400 else []
    if not isinstance(users, list) or not users:
        return None
    # Saved with the caller's commit, not here — see `option_ids`.
    member.jira_account_id = users[0]["accountId"]
    return member.jira_account_id


def _title(entry: DailyEntry, item: EntryItem) -> str:
    """Task type first (what it is), customer next (who it's for), then a
    one-line notes excerpt — a Jira issue list should be scannable without
    opening each ticket. Notes are often absent on a freshly-planned item, so
    fall back to who/when rather than leaving a bare trailing colon."""
    lead = item.task_type.name
    if item.customer:
        lead += f" — {item.customer}"
    if item.notes:
        snippet = item.notes.strip().splitlines()[0]
        tail = snippet if len(snippet) <= 80 else snippet[:79] + "…"
    else:
        tail = f"{entry.member.display_name} · {entry.entry_date}"
    return f"{lead}: {tail}"[:254]


def _describe(entry: DailyEntry, item: EntryItem) -> str:
    lines = [
        f"ContentOps — {entry.kind.title()} — {entry.entry_date} — {entry.member.display_name}",
        f"Source: {entry.source}",
        "",
        f"Task: {item.task_type.name}",
    ]
    if item.question_types:
        lines.append(f"Question type: {', '.join(q.name for q in item.question_types)}")
    for label, value in (("Customer", item.customer), ("Count", item.count)):
        if value is not None:
            lines.append(f"{label}: {value}")
    if item.notes:
        lines += ["", item.notes]
    return "\n".join(lines)


# ── writes ────────────────────────────────────────────────────────────────────


async def create_issue(
    db, entry: DailyEntry, item: EntryItem
) -> tuple[str, str, str | None]:
    """Creates the issue carrying every field the analytics later read back.
    Returns (key, url, link_warning) — link_warning is set when the issue was
    created fine but linking it to its parent failed (see below).

    Sending only a summary produced tickets with no work type, no customer and
    no assignee — invisible to the reporting this app then does.

    Always a Content Task, regardless of `item.pipeline` — this app never
    files a new Content Request/HC Request/etc. issue of its own, it only
    ever spins off a task under an existing one. `pipeline` still names that
    existing parent's work type for reporting; it no longer picks what gets
    created here.

    The parent is carried as an issue *link*, not Jira's `parent` field —
    Content Tasks and their container types (Content Requests, HC Request,
    ...) all sit at the same hierarchy level in this project, and Jira's
    `parent` field only ever works one level down (Epic → standard, or
    standard → subtask). Setting it between two same-level issues 400s with
    "Please select valid parent issue" no matter how valid the key is.
    """
    cfg = await config(db)
    _writes_allowed()
    f = cfg["done_fields"]
    issue_type = cfg["issue_type"]

    fields: dict[str, Any] = {
        "project": {"key": cfg["project_key"]},
        "summary": _title(entry, item),
        "description": _adf(_describe(entry, item)),
        "issuetype": {"name": issue_type},
    }
    if (item_id := getattr(item, "id", None)) is not None:
        fields["labels"] = [label_for(item_id)]
    if item.due_at:
        fields["duedate"] = item.due_at.isoformat()
        fields[f["due_at"]] = item.due_at.isoformat()
    if item.count is not None:
        fields[f["question_count"]] = item.count
    if item.effort_minutes is not None:
        fields[f["effort_logged"]] = item.effort_minutes
    if item.customer and issue_type in CUSTOMER_TYPES:
        fields[cfg["customer_field"]] = item.customer

    async with _client() as c:
        if account_id := await _account_id(db, c, entry.member):
            fields["assignee"] = {"id": account_id}
        options = await option_ids(db, c, cfg, issue_type)
        # Task Type is required on Content Tasks; an unmapped name would 400.
        if tt := _find_option(options["task_type"], item.task_type.name):
            fields[f["task_type"]] = {"id": tt}
        else:
            log.warning(
                "no Jira task-type option matches %r for issue type %r — field left unset",
                item.task_type.name,
                issue_type,
            )
        matched_qts = [
            qt
            for q in item.question_types
            if (qt := _find_option(options["question_type"], q.name))
        ]
        if len(matched_qts) != len(item.question_types):
            # The cached picklist (see `option_ids`) can go stale — a name
            # added since caching finds no id at all, and a name whose id was
            # reassigned to a different option "matches" but is simply wrong.
            # Either way, refetch once before accepting a partial/no match.
            options = await option_ids(db, c, cfg, issue_type, force_refresh=True)
            matched_qts = [
                qt
                for q in item.question_types
                if (qt := _find_option(options["question_type"], q.name))
            ]
        if matched_qts:
            fields[f["question_type"]] = [{"id": qt} for qt in matched_qts]
        elif item.question_types:
            log.warning(
                "no Jira question-type option matches %r for issue type %r even after "
                "a cache refresh — field left unset",
                [q.name for q in item.question_types],
                issue_type,
            )

        r = await _send(c, "POST", "/rest/api/3/issue", json={"fields": fields})
        if r.status_code == 400 and "labels" in r.text and "labels" in fields:
            # A project whose create screen lacks Labels rejects the field;
            # the row claim still prevents duplicates without it.
            del fields["labels"]
            r = await _send(c, "POST", "/rest/api/3/issue", json={"fields": fields})
        if r.status_code >= 400:
            raise RuntimeError(_explain(r))
        key = r.json()["key"]
        link_warning = None
        if item.parent_issue_key:
            # Best-effort: the issue itself is already created at this point,
            # so a link failure shouldn't discard its key and orphan a ticket
            # (or, worse, get retried into a duplicate by the pending sweep).
            # It's surfaced to the caller rather than only logged, though —
            # a ticket that silently isn't linked to the parent it was split
            # off from defeats the entire point of asking for a parent ticket.
            try:
                await _link_parent(c, cfg, key, item.parent_issue_key)
            except Exception as e:
                link_warning = (
                    f"Created but not linked to parent {item.parent_issue_key}: {e}"
                )
                log.warning(
                    "created %s but failed to link it to parent %s: %s",
                    key,
                    item.parent_issue_key,
                    e,
                )
    return key, f"{settings.JIRA_BASE_URL}/browse/{key}", link_warning


def label_for(item_id: int) -> str:
    """Stamped on every issue this app creates, so a create whose response
    was lost (timeout, 5xx after commit) can be found and adopted instead of
    filed a second time — and so the history sync can tell it's ours."""
    return f"cpulse-item-{item_id}"


async def _find_labelled(item_id: int, project_key: str) -> str | None:
    """The key of an issue already created for this item, if any.

    Only issues this app's own account created in our project count: anyone
    can put a label on an issue, and adopting an outsider's issue would tie
    a member's ticket (and its later status changes) to it."""
    async with _client() as c:
        r = await _send(
            c,
            "GET",
            "/rest/api/3/search/jql",
            params={
                "jql": (
                    f'project = "{project_key}" AND creator = currentUser() '
                    f'AND labels = "{label_for(item_id)}"'
                ),
                "fields": "key",
                "maxResults": 1,
            },
        )
    if r.status_code >= 400:
        # Unknown is not "none": creating blind is exactly the duplicate risk.
        raise RuntimeError(f"cannot check for an existing issue: {_explain(r)}")
    issues = r.json().get("issues") or []
    return issues[0].get("key") if issues else None


async def _link_parent(
    c: httpx.AsyncClient, cfg: dict, key: str, parent_key: str
) -> None:
    r = await _send(
        c,
        "POST",
        "/rest/api/3/issueLink",
        json={
            "type": {"name": cfg["parent_link_type"]},
            "inwardIssue": {"key": key},
            "outwardIssue": {"key": parent_key},
        },
    )
    if r.status_code >= 400:
        raise RuntimeError(_explain(r))


async def _done_fields(
    c: httpx.AsyncClient,
    cfg: dict,
    key: str,
    due_at: date | None,
    effort_minutes: int | None = None,
) -> dict:
    """Carry the issue's existing values back through the Done transition, so a
    validator never blocks the status change.

    Refuses to guess. If the read fails we raise rather than fall back to zeroes:
    Effort Logged is the team's entire time dataset, and a transient 429 must
    never be the reason someone's recorded hours become 0.
    """
    f = cfg["done_fields"]
    ids = ",".join(v for k, v in f.items() if k != "question_type_fallback_id")
    r = await _send(c, "GET", f"/rest/api/3/issue/{key}", params={"fields": ids})
    if r.status_code >= 400:
        raise RuntimeError(
            f"cannot read {key} before transitioning to Done ({_explain(r)}); "
            "refusing to write default values over existing fields"
        )
    cur = r.json().get("fields", {})

    out: dict[str, Any] = {}
    if (tt := cur.get(f["task_type"])) and tt.get("id"):
        out[f["task_type"]] = {"id": tt["id"]}

    qt = cur.get(f["question_type"])
    if isinstance(qt, list) and qt:
        out[f["question_type"]] = [{"id": str(v["id"])} for v in qt if v.get("id")]
    elif isinstance(qt, dict) and qt.get("id"):
        out[f["question_type"]] = [{"id": str(qt["id"])}]
    else:
        out[f["question_type"]] = [{"id": f["question_type_fallback_id"]}]

    for name in ("question_count", "test_count"):
        out[f[name]] = cur.get(f[name]) or 0

    # Our minutes win when we have them; otherwise keep whatever Jira holds,
    # including a genuine 0. Never invent a value.
    existing_effort = cur.get(f["effort_logged"])
    if effort_minutes is not None:
        out[f["effort_logged"]] = effort_minutes
    elif existing_effort is not None:
        out[f["effort_logged"]] = existing_effort
    if due := (due_at.isoformat() if due_at else cur.get(f["due_at"])):
        out[f["due_at"]] = str(due)[:10]
    return out


def _pick(transitions: list[dict], want: set[str]) -> dict | None:
    for t in transitions:
        if ((t.get("to") or {}).get("name") or "").strip().lower() in want:
            return t
    for t in transitions:  # loose match: "Done" vs "Done ✅"
        name = ((t.get("to") or {}).get("name") or "").strip().lower()
        if any(w in name or name in w for w in want):
            return t
    return None


async def transition(
    db,
    key: str,
    status: str,
    *,
    comment: str | None = None,
    due_at: date | None = None,
    effort_minutes: int | None = None,
    pipeline: str | None = None,
    task_type_name: str | None = None,
) -> None:
    cfg = await config(db)
    _writes_allowed()
    want = {n.lower() for n in cfg["status_names"].get(status, [])}

    async with _client() as c:

        async def options() -> list[dict]:
            r = await _send(
                c,
                "GET",
                f"/rest/api/3/issue/{key}/transitions",
                params={"expand": "transitions.fields"},
            )
            if r.status_code >= 400:
                raise RuntimeError(_explain(r))
            return r.json().get("transitions", [])

        available = await options()
        chosen = _pick(available, want)

        if chosen is None and status == "closed":
            # Done only appears once the issue is In Progress. Step through.
            step = _pick(
                available, {n.lower() for n in cfg["status_names"]["in_progress"]}
            )
            if step:
                await _send(
                    c,
                    "POST",
                    f"/rest/api/3/issue/{key}/transitions",
                    json={"transition": {"id": step["id"]}},
                )
                chosen = _pick(await options(), want)

        if chosen is None:
            names = [(t.get("to") or {}).get("name") for t in available]
            raise RuntimeError(f"No transition to {status!r}. Available: {names}")

        payload: dict[str, Any] = {"transition": {"id": chosen["id"]}}
        fields: dict[str, Any] = {}
        if status == "closed":
            fields = await _done_fields(c, cfg, key, due_at, effort_minutes)
        elif due_at:
            for fk, fv in (chosen.get("fields") or {}).items():
                if "due" in str((fv or {}).get("name", "")).lower():
                    fields[fk] = due_at.isoformat()
                    break
        # Set on the transition itself, not a follow-up call: a workflow
        # transition can carry its own field defaults/validators, which — for
        # a Done transition in particular — silently reset Task Type if it
        # isn't part of THIS request. A later "fix it up" call is too late to
        # stop that from ever having happened. Overwrites whatever
        # `_done_fields` read back from Jira, so our freshly-chosen type
        # always wins over Jira's currently-stored one.
        if task_type_name:
            issue_type = (
                ISSUE_TYPES.get(pipeline, cfg["issue_type"])
                if pipeline
                else cfg["issue_type"]
            )
            options_map = await option_ids(db, c, cfg, issue_type)
            if tt := _find_option(options_map["task_type"], task_type_name):
                fields[cfg["done_fields"]["task_type"]] = {"id": tt}
        if fields:
            payload["fields"] = fields
        if comment and comment.strip():
            payload["update"] = {"comment": [{"add": {"body": _adf(comment.strip())}}]}

        r = await _send(c, "POST", f"/rest/api/3/issue/{key}/transitions", json=payload)
        if r.status_code >= 400:
            # A workflow that doesn't expose the due-date field on its screen
            # rejects the whole payload — retry bare so the status still moves.
            r = await _send(
                c,
                "POST",
                f"/rest/api/3/issue/{key}/transitions",
                json={"transition": {"id": chosen["id"]}},
            )
            if r.status_code >= 400:
                raise RuntimeError(_explain(r))


# ── background workers ────────────────────────────────────────────────────────


async def _audit(db, action: str, item: EntryItem, detail: dict) -> None:
    """audit_log has existed unused since the schema was written. Every Jira
    write lands here, so "who made this ticket" is answerable."""
    db.add(
        AuditLog(
            action=action,
            entity_type="entry_item",
            entity_id=str(item.id),
            payload={"jira_issue_key": item.jira_issue_key, **detail},
        )
    )


# States a create may be (re)claimed from. `creating` is deliberately absent:
# it means a create is in flight, and only the sweep's stale-claim reset
# hands it back.
_CLAIMABLE = ("pending", "failed", "deferred")


def _fail(item: EntryItem, op: str, e: Exception) -> None:
    item.jira_state, item.jira_op, item.jira_error = "failed", op, str(e)[:500]


def _defer(item: EntryItem, op: str, e: Exception) -> None:
    """Writes are off: park it for the sweep to pick up once they're on."""
    item.jira_state, item.jira_op, item.jira_error = "deferred", op, str(e)


def _done(item: EntryItem) -> None:
    item.jira_state, item.jira_op, item.jira_error = "ok", None, None


async def push_item(item_id: int) -> None:
    """Create the Jira issue for one item. Runs after the response is sent, so
    a slow or broken Jira never blocks someone saving their plan.

    Claims the row first (`pending|failed|deferred` -> `creating`, only while
    it has no key) so the request path, the sweep and an admin retry can't
    all create a ticket for the same item. Then looks for an issue already
    carrying this item's label before creating one, which covers the case of
    a create that succeeded in Jira but whose response never arrived."""
    async with Session() as db:
        claimed = await db.scalar(
            update(EntryItem)
            .where(
                EntryItem.id == item_id,
                EntryItem.jira_issue_key.is_(None),
                EntryItem.jira_state.in_(_CLAIMABLE),
            )
            .values(jira_state="creating", jira_op="create", updated_at=func.now())
            .returning(EntryItem.id)
        )
        await db.commit()
        if claimed is None:
            return
        item = await db.get(EntryItem, item_id)
        entry = await db.get(DailyEntry, item.entry_id)
        try:
            cfg = await config(db)
            _writes_allowed()
            adopted = await _find_labelled(item_id, cfg["project_key"])
            if adopted:
                key, url, link_warning = (
                    adopted,
                    f"{settings.JIRA_BASE_URL}/browse/{adopted}",
                    None,
                )
            else:
                key, url, link_warning = await create_issue(db, entry, item)
        except JiraDisabled as e:
            if item.jira_wanted:
                _defer(item, "create", e)
            else:
                item.jira_state, item.jira_op, item.jira_error = "none", None, str(e)
            await db.commit()
            return
        except Exception as e:
            _fail(item, "create", e)
            log.warning("jira push failed for item %s: %s", item_id, e)
            await db.commit()
            return

        # The key is saved before anything else can fail: losing it is what
        # turns a later retry into a second ticket.
        item.jira_issue_key, item.jira_issue_url = key, url
        _done(item)
        if link_warning:
            item.jira_op, item.jira_error = "link", link_warning
        await _audit(
            db,
            "jira.adopt" if adopted else "jira.create",
            item,
            {"pipeline": item.pipeline},
        )
        await db.commit()

        if item.status != "open":
            try:
                # Just created as a Content Task above, whatever
                # `item.pipeline` says — the option lookup must match that,
                # not the reporting pipeline, or it fetches the wrong issue
                # type's Task Type dropdown for the ticket that exists.
                await transition(
                    db,
                    key,
                    item.status,
                    comment=item.notes,
                    due_at=item.due_at,
                    effort_minutes=item.effort_minutes,
                    task_type_name=item.task_type.name,
                )
            except JiraDisabled as e:
                _defer(item, "transition", e)
            except Exception as e:
                _fail(item, "transition", e)
                log.warning("jira transition failed for item %s: %s", item_id, e)
            await db.commit()


async def push_status(item_id: int, status: str, note: str | None = None) -> None:
    """Moves the Jira issue, syncs our effort onto it, and reasserts task type
    on the same transition call — see `transition()`'s task_type_name.

    `note` is posted as a transition comment. Retries pass none, so a retried
    move doesn't repeat the comment the first attempt may already have left."""
    async with Session() as db:
        item = await db.get(EntryItem, item_id)
        if item is None or not item.jira_issue_key:
            return
        try:
            await transition(
                db,
                item.jira_issue_key,
                status,
                comment=note,
                due_at=item.due_at,
                effort_minutes=item.effort_minutes,
                pipeline=item.pipeline,
                task_type_name=item.task_type.name,
            )
            _done(item)
            await _audit(
                db,
                "jira.transition",
                item,
                {"to": status, "effort_minutes": item.effort_minutes},
            )
        except JiraDisabled as e:
            _defer(item, "transition", e)
        except Exception as e:
            _fail(item, "transition", e)
            log.warning("jira transition failed for item %s: %s", item_id, e)
        await db.commit()


async def push_fields(item_id: int) -> None:
    """Re-syncs summary, task type and question type onto an existing issue
    after an edit. Without this, editing notes or task type only ever updated
    our own dashboard — the Jira issue silently drifted out of date. It's
    also the only way to correct a ticket whose question type field was set
    from a since-stale option id (see `option_ids`) — there's no field-only
    resync, so re-saving the whole item is what re-fetches fresh options."""
    async with Session() as db:
        item = await db.get(EntryItem, item_id)
        if item is None or not item.jira_issue_key:
            return
        entry = await db.get(DailyEntry, item.entry_id)
        try:
            cfg = await config(db)
            _writes_allowed()
            f = cfg["done_fields"]
            issue_type = ISSUE_TYPES.get(item.pipeline, cfg["issue_type"])
            fields: dict[str, Any] = {"summary": _title(entry, item)}
            async with _client() as c:
                options = await option_ids(db, c, cfg, issue_type)
                if tt := _find_option(options["task_type"], item.task_type.name):
                    fields[f["task_type"]] = {"id": tt}
                if item.question_types:
                    matched_qts = [
                        qt
                        for q in item.question_types
                        if (qt := _find_option(options["question_type"], q.name))
                    ]
                    if len(matched_qts) != len(item.question_types):
                        options = await option_ids(
                            db, c, cfg, issue_type, force_refresh=True
                        )
                        matched_qts = [
                            qt
                            for q in item.question_types
                            if (qt := _find_option(options["question_type"], q.name))
                        ]
                    if matched_qts:
                        fields[f["question_type"]] = [{"id": qt} for qt in matched_qts]
                r = await _send(
                    c,
                    "PUT",
                    f"/rest/api/3/issue/{item.jira_issue_key}",
                    json={"fields": fields},
                )
            if r.status_code >= 400:
                raise RuntimeError(_explain(r))
            _done(item)
            await _audit(db, "jira.update_fields", item, {"summary": fields["summary"]})
        except JiraDisabled as e:
            _defer(item, "fields", e)
        except Exception as e:
            _fail(item, "fields", e)
            log.warning("jira field sync failed for item %s: %s", item_id, e)
        await db.commit()


async def push_link(item_id: int) -> None:
    """Retry linking an already-created issue to its parent."""
    async with Session() as db:
        item = await db.get(EntryItem, item_id)
        if item is None or not item.jira_issue_key or not item.parent_issue_key:
            return
        try:
            cfg = await config(db)
            _writes_allowed()
            async with _client() as c:
                await _link_parent(c, cfg, item.jira_issue_key, item.parent_issue_key)
            _done(item)
        except JiraDisabled as e:
            _defer(item, "link", e)
        except Exception as e:
            # Still state 'ok': the ticket exists, only its link is missing.
            item.jira_op = "link"
            item.jira_error = (
                f"Created but not linked to parent {item.parent_issue_key}: {e}"
            )[:500]
        await db.commit()


async def cancel_issue(key: str) -> None:
    """Best-effort: transition the Jira issue when its ContentOps ticket is
    deleted, so the delete doesn't leave an orphaned issue behind. The item
    row is already gone by the time this runs, so it takes the issue key
    directly rather than an item id."""
    async with Session() as db:
        try:
            cfg = await config(db)
            _writes_allowed()
        except JiraDisabled:
            return
        try:
            async with _client() as c:
                r = await _send(c, "GET", f"/rest/api/3/issue/{key}/transitions")
                if r.status_code >= 400:
                    raise RuntimeError(_explain(r))
                available = r.json().get("transitions", [])
                chosen = _pick(
                    available,
                    {"cancelled", "canceled", "won't do", "wont do", "rejected"},
                )
                if chosen is None:
                    chosen = _pick(
                        available, {n.lower() for n in cfg["status_names"]["closed"]}
                    )
                if chosen is None:
                    log.warning(
                        "no cancel/close transition available for %s after delete", key
                    )
                    return
                r = await _send(
                    c,
                    "POST",
                    f"/rest/api/3/issue/{key}/transitions",
                    json={"transition": {"id": chosen["id"]}},
                )
                if r.status_code >= 400:
                    raise RuntimeError(_explain(r))
        except Exception as e:
            log.warning("jira cancel failed for %s: %s", key, e)
            # The item row is already gone, so the audit log is the only place
            # a failed cancel can be found again.
            db.add(
                AuditLog(
                    action="jira.cancel_failed",
                    entity_type="jira_issue",
                    entity_id=key,
                    payload={"jira_issue_key": key, "error": str(e)[:500]},
                )
            )
            await db.commit()


async def sweep_pending(limit: int = 25, include_failed: bool = False) -> int:
    """BackgroundTasks die with the process — a restart mid-write strands items
    on `pending` (or a create mid-flight on `creating`). That's always safe to
    retry automatically: it only ever means a crash interrupted a write. A
    `creating` claim older than 10 minutes is handed back to `pending` first;
    `push_item` then looks for the labelled issue before creating anything.

    `pending` rows are only picked up once they're 2 minutes old, so the sweep
    doesn't race the request's own background task for the same write.

    `deferred` (wanted while writes were off) is picked up once writes are on.

    `failed` is NOT included by default. A failed write can be a transient
    blip (worth retrying) or something permanent a retry can never fix — a
    Jira workflow with no path to the target status, a deleted or inaccessible
    issue. Retrying those automatically every 5 minutes just re-hits the same
    wall. So `failed` (and a missing parent link) is opt-in: pass
    `include_failed=True` for the on-demand admin retry.

    Each row is retried with the operation that failed (`jira_op`): a create,
    a status move, a field sync or a parent link. Retried moves never re-post
    the notes comment.
    """
    async with Session() as db:
        await db.execute(
            update(EntryItem)
            .where(
                EntryItem.jira_state == "creating",
                EntryItem.updated_at < func.now() - timedelta(minutes=10),
            )
            .values(jira_state="pending")
        )
        await db.commit()
        due = [
            (EntryItem.jira_state == "pending")
            & (EntryItem.updated_at < func.now() - timedelta(minutes=2))
        ]
        if settings.JIRA_WRITES_ENABLED:
            due.append(EntryItem.jira_state == "deferred")
        if include_failed:
            due += [
                EntryItem.jira_state == "failed",
                (EntryItem.jira_state == "ok") & (EntryItem.jira_op == "link"),
            ]
        rows = (
            await db.execute(
                select(
                    EntryItem.id,
                    EntryItem.jira_issue_key,
                    EntryItem.status,
                    EntryItem.jira_op,
                )
                .where(or_(*due))
                .limit(limit)
            )
        ).all()
    for item_id, jira_issue_key, status, op in rows:
        await retry(item_id, jira_issue_key, status, op)
    return len(rows)


async def retry(
    item_id: int, jira_issue_key: str | None, status: str, op: str | None
) -> None:
    """Re-run whichever write is outstanding for one item."""
    if not jira_issue_key:
        await push_item(item_id)
    elif op == "fields":
        await push_fields(item_id)
    elif op == "link":
        await push_link(item_id)
    else:
        await push_status(item_id, status)

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import func, text, update
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

from api.analytics_routes import router as analytics_router
from api.auth_routes import router as auth_router
from api.content_health_routes import router as content_health_router
from api.content_issue_routes import router as content_issue_router
from api.entries_routes import router as entries_router
from api.export_routes import router as export_router
from api.holidays_routes import router as holidays_router
from api.intake_routes import router as intake_router
from api.integrations_routes import router as integrations_router
from api.leaves_routes import router as leaves_router
from api.members_routes import router as members_router
from api.quick_links_routes import router as quick_links_router
from api.skills_routes import router as skills_router
from api.utils_routes import router as utils_router
from api.weekly_plan_routes import router as weekly_plan_router
from core.config import settings
from core.database import Session, engine
from core.orm import DailyEntry, EventReviewImportJob, McqReviewJob
from core.scheduler import start as start_scheduler
from core.users import OAuthNotAllowedError

log = logging.getLogger(__name__)

INTERRUPTED = "Interrupted by a server restart — please re-upload"


async def fail_interrupted_jobs() -> None:
    """Upload jobs run as in-process background tasks, so a deploy kills them
    mid-flight and they'd poll as "reviewing"/"importing" forever. Anything
    in flight that hasn't moved for 30 minutes can't still be running."""
    stale = func.now() - text("interval '30 minutes'")
    async with Session() as db:
        for model, live, failed in (
            (McqReviewJob, ("parsing", "parsed", "reviewing"), "failed"),
            (EventReviewImportJob, ("validating", "importing"), "error"),
        ):
            await db.execute(
                update(model)
                .where(model.status.in_(live), model.updated_at < stale)
                .values(status=failed, error=INTERRUPTED)
            )
        # A Slack post claims its entry with 'posting' before sending; a
        # restart mid-post would otherwise leave that plan unposted forever.
        await db.execute(
            update(DailyEntry)
            .where(DailyEntry.slack_reply_ts == "posting")
            .values(slack_reply_ts=None)
        )
        await db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        await fail_interrupted_jobs()
    except Exception:
        log.exception("startup: could not sweep interrupted jobs")
    scheduler = start_scheduler()
    yield
    scheduler.shutdown(wait=False)
    await engine.dispose()


app = FastAPI(
    title="Content-Pulse API",
    lifespan=lifespan,
    # No public API docs — this is a single-frontend internal app, not
    # something meant to be browsed or called by anyone else.
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

# Cookie auth needs credentialed CORS, which browsers only allow with an
# explicit origin — "*" is rejected once allow_credentials is on. Methods and
# headers are spelled out rather than "*": every route is GET/POST/PATCH/
# DELETE, and the only header the frontend ever sends is Content-Type — auth
# rides on the session cookie, not a header.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.FRONTEND_URL],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)


@app.exception_handler(OAuthNotAllowedError)
async def oauth_not_allowed(request: Request, exc: OAuthNotAllowedError):
    """This fires mid-redirect, in the address bar — send them back to the SPA
    with a flag rather than a bare JSON error."""
    return RedirectResponse(
        f"{settings.FRONTEND_URL}?authError=not_allowed", status_code=302
    )


OAUTH_CALLBACK = "/api/auth/google/callback"
# fastapi-users' codes for a bad/expired/forged `state` or CSRF cookie.
STATE_ERRORS = {
    "ACCESS_TOKEN_DECODE_ERROR",
    "ACCESS_TOKEN_ALREADY_EXPIRED",
    "OAUTH_INVALID_STATE",
}


def _auth_error_redirect(request: Request, exc: Exception) -> RedirectResponse:
    """The OAuth callback runs in the address bar, so any failure there goes
    back to the login page with a code instead of a raw JSON body."""
    detail = getattr(exc, "detail", None)
    detail = str(getattr(detail, "value", detail) or "")  # ErrorCode is a str Enum
    if request.query_params.get("error") == "access_denied":
        code = "cancelled"
    elif detail in STATE_ERRORS:
        code = "state_mismatch"
    else:
        code = "generic"
        log.warning("oauth callback failed: %r", exc)
    return RedirectResponse(
        f"{settings.FRONTEND_URL}/login?authError={code}", status_code=302
    )


@app.exception_handler(StarletteHTTPException)
async def http_error(request: Request, exc: StarletteHTTPException):
    if request.url.path == OAUTH_CALLBACK:
        return _auth_error_redirect(request, exc)
    return await http_exception_handler(request, exc)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    fields: dict[str, str] = {}
    detail = "Some of the details sent aren't valid."
    for err in exc.errors():
        loc = [str(p) for p in err.get("loc", ())]
        if loc and loc[0] in ("body", "query", "path", "header", "cookie"):
            loc = loc[1:]
        field = ".".join(loc)
        msg = str(err.get("msg", "Invalid value")).removeprefix("Value error, ")
        if not fields:
            # Our own validators write full sentences; pydantic's generic ones
            # ("Field required") need the field name to mean anything.
            custom = err.get("type") == "value_error"
            detail = msg if custom or not field else f"{field}: {msg}"
        fields.setdefault(field, msg)
    return JSONResponse(
        status_code=422,
        content={"detail": {"code": "validation", "detail": detail, "fields": fields}},
    )


@app.exception_handler(IntegrityError)
async def integrity_error(request: Request, exc: IntegrityError):
    log.warning("integrity error on %s: %s", request.url.path, exc.orig)
    return JSONResponse(
        status_code=409,
        content={
            "detail": {
                "code": "conflict",
                "detail": "This was already saved or conflicts with existing data.",
            }
        },
    )


@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    if request.url.path == OAUTH_CALLBACK:
        return _auth_error_redirect(request, exc)
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    response = JSONResponse(
        status_code=500,
        content={
            "detail": {
                "code": "internal",
                "detail": "Something went wrong on our side.",
            }
        },
    )
    # This handler runs outside CORSMiddleware; without these the browser
    # reports a CORS failure instead of the message above.
    if request.headers.get("origin") == settings.FRONTEND_URL:
        response.headers["Access-Control-Allow-Origin"] = settings.FRONTEND_URL
        response.headers["Access-Control-Allow-Credentials"] = "true"
    return response


@app.get("/api/health")
async def health():
    return {"ok": True, "environment": settings.ENVIRONMENT}


app.include_router(auth_router)
app.include_router(members_router)
app.include_router(entries_router)
app.include_router(analytics_router)
app.include_router(content_health_router)
app.include_router(content_issue_router)
app.include_router(integrations_router)
app.include_router(intake_router)
app.include_router(export_router)
app.include_router(weekly_plan_router)
app.include_router(skills_router)
app.include_router(quick_links_router)
app.include_router(leaves_router)
app.include_router(holidays_router)
app.include_router(utils_router)

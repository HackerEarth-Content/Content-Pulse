import type {
  JiraState,
  Adherence,
  AreaByMember,
  AreaStat,
  Aging,
  ContentHealthCompanies,
  ContentHealthCoverage,
  ContentHealthOverview,
  ContentIssueOverview,
  EffortBreakdown,
  QualityMix,
  ContentRequest,
  CurrentUser,
  CustomerPage,
  CycleTime,
  DataQuality,
  DueRisk,
  Entry,
  EqrEventReview,
  EqrEventListItem,
  EqrHistory,
  EqrImportJob,
  EqrQuestionRow,
  EqrVerdict,
  Holiday,
  Lookup,
  McqReviewJobDetail,
  McqReviewJobSummary,
  Member,
  MemberProfile,
  MemberStat,
  OpenItem,
  Page,
  PipelineStat,
  QuickLink,
  TaxonomyGroup,
  TaxonomyTag,
  PlanDailyStatus,
  Status,
  Summary,
  SyncStatus,
  TaskTypeStat,
  TodayStatus,
  TrendPoint,
  Skill,
  SkillGraphData,
  SkillRatings,
  SkillWindow,
  WeeklyPlanCompletion,
  WeeklyPlanItem,
  WeeklyPlanOverride,
  WeeklyPlanWindow,
  WorkLogRow,
  Area,
  EntryItem,
} from "./types";

/** A failed request. `message` is always copy fit to show a person (status
 * mapped to plain words for 401/403/network/5xx); `detail` keeps the server's
 * own text and `fields` its per-field validation messages (Part E contract:
 * `{detail: {code, detail, fields?}}`, or FastAPI's 422 array). */
export class ApiError extends Error {
  readonly detail: string;
  readonly fields: Record<string, string>;
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
    fields: Record<string, string> = {}
  ) {
    super(friendlyMessage(status, code, message));
    this.detail = message;
    this.fields = fields;
  }
}

/** Plain-language copy for the failures a person can't act on by rereading
 * the form. Anything else keeps the server's own (specific) message. */
export function friendlyMessage(status: number, code: string, detail: string): string {
  if (code === "network" || status === 0) return "Can't reach the server. Check your connection and try again.";
  if (status === 401) return "Your session expired. Sign in again to continue.";
  if (status === 403) return "You don't have access to this.";
  if (status >= 500) return "Something went wrong on our side. Try again in a moment.";
  if (status === 422 && (!detail || detail === "Unprocessable Entity")) return "Some fields need fixing.";
  return detail || "That didn't work. Try again.";
}

/** Any thrown value → copy fit to show a person. */
export const errorMessage = (e: unknown): string =>
  e instanceof ApiError ? e.message : friendlyMessage(0, "network", "");

/** Fired on window for every 401, so the app can show "session expired"
 * without unmounting (and losing) whatever the person was typing. */
export const UNAUTHORIZED_EVENT = "cp:unauthorized";

/** A fresh idempotency key for one logical submit. Reuse it on retries of the
 * same submit; the server returns the original entry instead of a duplicate. */
export const newIdempotencyKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

type Params = Record<string, string | number | boolean | null | undefined>;

function qs(params: Params = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

/* useApi cancels superseded fetches without every fetcher having to thread a
 * signal through: it sets this just before calling the fetcher, and request()
 * picks it up synchronously (before its first await). Only the first request
 * a fetcher makes is covered; chained awaits run uncancelled, which is safe. */
let ambientSignal: AbortSignal | undefined;
export function withSignal<T>(signal: AbortSignal | undefined, run: () => T): T {
  const prev = ambientSignal;
  ambientSignal = signal;
  try {
    return run();
  } finally {
    ambientSignal = prev;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let code = String(res.status);
  let message = res.statusText;
  let extra: Record<string, unknown> = {};
  const fields: Record<string, string> = {};
  try {
    const body = await res.json();
    const detail = body?.detail;
    if (Array.isArray(detail)) {
      // FastAPI's raw 422: [{loc: ["body", "field"], msg}]
      code = "validation";
      for (const e of detail as { loc?: unknown[]; msg?: string }[]) {
        const field = (e.loc ?? []).filter((p) => p !== "body").join(".") || "_";
        fields[field] = e.msg ?? "Invalid value";
      }
      message = Object.values(fields).join("; ");
    } else if (detail && typeof detail === "object") {
      const { code: c, detail: d, fields: f, ...rest } = detail as Record<string, unknown>;
      code = typeof c === "string" ? c : code;
      message = typeof d === "string" ? d : message;
      if (f && typeof f === "object") Object.assign(fields, f);
      extra = rest;
    } else if (typeof detail === "string") {
      message = detail;
    }
  } catch {
    /* non-JSON error body: keep the status text */
  }
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return new ApiError(res.status, code, message, extra, fields);
}

/* Requests in flight, for the top-of-page progress bar. */
let inflight = 0;
const inflightSubs = new Set<(n: number) => void>();
const bumpInflight = (d: number) => {
  inflight += d;
  inflightSubs.forEach((f) => f(inflight));
};
/** Subscribe to the number of API requests in flight; returns unsubscribe. */
export function onInflight(f: (n: number) => void): () => void {
  inflightSubs.add(f);
  f(inflight);
  return () => inflightSubs.delete(f);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  bumpInflight(1);
  try {
    return await requestInner<T>(path, init);
  } finally {
    bumpInflight(-1);
  }
}

async function requestInner<T>(path: string, init?: RequestInit): Promise<T> {
  const signal = init?.signal ?? ambientSignal;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      signal,
      // A FormData body sets its own multipart boundary; only JSON gets the header.
      headers:
        typeof init?.body === "string"
          ? { "Content-Type": "application/json", ...init?.headers }
          : init?.headers,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "network", String(e));
  }
  if (!res.ok) throw await parseError(res);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const get = <T>(path: string, params?: Params) => request<T>(`${path}${qs(params)}`);
const send = <T>(method: string, path: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** Fetch a file and hand it to the browser. Throws ApiError (with the
 * server's detail) on failure, so ExportButton can say why. */
async function download(path: string, params: Params, filename: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api${path}${qs(params)}`);
  } catch (e) {
    throw new ApiError(0, "network", String(e));
  }
  if (!res.ok) throw await parseError(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** A sync start (Jira / Redash / content issues / content requests). */
export interface SyncStart {
  started: boolean;
  reason?: "running" | "cooldown" | string;
}

export interface EntryFilters extends Params {
  pipeline?: string;
  from?: string;
  to?: string;
  member_id?: number;
  kind?: string;
  status?: string;
  task_type_id?: number;
  customer?: string;
  q?: string;
  page?: number;
  page_size?: number;
}

export const api = {
  me: () => get<CurrentUser>("/users/me"),
  logout: () => send<void>("POST", "/auth/logout"),

  members: (params?: Params) => get<Member[]>("/members", params),
  memberProfile: (id: number, p: Params) => get<MemberProfile>(`/members/${id}/profile`, p),
  createMember: (body: unknown) => send<Member>("POST", "/members", body),
  patchMember: (id: number, body: unknown) => send<Member>("PATCH", `/members/${id}`, body),
  removeMember: (id: number) =>
    send<{ deleted: boolean; entries: number; detail: string }>("DELETE", `/members/${id}`),
  taskTypes: () => get<Lookup[]>("/meta/lookups/task-types"),
  workTypes: () => get<{ key: string; label: string }[]>("/meta/work-types"),
  /** The single area taxonomy: every page splits "requests" the same way. */
  areas: () => get<Area[]>("/meta/areas"),
  questionTypes: () => get<Lookup[]>("/meta/lookups/question-types"),
  lookups: (kind: string, includeInactive = false) =>
    get<Lookup[]>(`/meta/lookups/${kind}`, { include_inactive: includeInactive }),
  createLookup: (kind: string, body: unknown) => send<Lookup>("POST", `/meta/lookups/${kind}`, body),
  patchLookup: (kind: string, id: number, body: unknown) =>
    send<Lookup>("PATCH", `/meta/lookups/${kind}/${id}`, body),

  today: () => get<TodayStatus>("/today"),
  workLog: (f: EntryFilters) => get<Page<WorkLogRow>>("/work-log", f),
  entries: (f: EntryFilters) => get<Page<Entry>>("/entries", f),
  entry: (id: number) => get<Entry>(`/entries/${id}`),
  planFor: (member_id: number, on: string) => get<Entry>("/entries/plan", { member_id, on }),
  /** Pass the same `idempotencyKey` when retrying one submit — a repeat
   * returns the original entry (200) instead of filing a duplicate. */
  createPlan: (body: object, idempotencyKey?: string) =>
    send<Entry>("POST", "/entries/plans", idempotencyKey ? { ...body, idempotency_key: idempotencyKey } : body),
  createUpdate: (body: object, idempotencyKey?: string) =>
    send<Entry>("POST", "/entries/updates", idempotencyKey ? { ...body, idempotency_key: idempotencyKey } : body),
  patchItem: (id: number, body: unknown) => send<EntryItem>("PATCH", `/entry-items/${id}`, body),
  deleteItem: (id: number) => send<void>("DELETE", `/entry-items/${id}`),
  itemHistory: (id: number) =>
    get<{ from_status: Status | null; to_status: Status; changed_at: string; note: string | null }[]>(
      `/entry-items/${id}/history`
    ),
  jiraState: (entryId: number) =>
    get<{
      items: { id: number; jira_state: JiraState; jira_issue_key: string | null;
                jira_issue_url: string | null; jira_error?: string | null }[];
      pending: boolean;
    }>(`/entries/${entryId}/jira-state`),
  /** Retry one item's failed Jira write. 409 `jira_not_wanted` when it never
   * asked for a ticket; `{queued:false, reason}` when there's nothing to do. */
  retryItemJira: (id: number) =>
    send<{ queued: boolean; reason?: string; jira_state?: JiraState }>("POST", `/entry-items/${id}/jira`),

  summary: (p: Params) => get<Summary>("/analytics/summary", p),
  trend: (p: Params) => get<TrendPoint[]>("/analytics/trend", p),
  byMember: (p: Params) => get<MemberStat[]>("/analytics/by-member", p),
  byArea: (p: Params) => get<AreaStat[]>("/analytics/by-area", p),
  byRequestType: (p: Params) =>
    get<{ request_type: string; tasks: number; effort_minutes: number }[]>(
      "/analytics/by-request-type", p),
  byPipeline: (p: Params) => get<PipelineStat[]>("/analytics/by-pipeline", p),
  byTaskType: (p: Params) => get<TaskTypeStat[]>("/analytics/by-task-type", p),
  byQuestionType: (p: Params) =>
    get<{ question_type: string; tasks: number; volume: number }[]>("/analytics/by-question-type", p),
  byCustomer: (p: Params) => get<CustomerPage>("/analytics/by-customer", p),
  statusFlow: (p: Params) =>
    get<{ from: Status; to: Status; count: number }[]>("/analytics/status-flow", p),
  effortBreakdown: (p: Params) => get<EffortBreakdown>("/analytics/effort-breakdown", p),
  areaByMember: (p: Params) => get<AreaByMember[]>("/analytics/area-by-member", p),
  qualityMix: (p: Params) => get<QualityMix>("/analytics/quality-mix", p),
  cycleTime: (p: Params) => get<CycleTime>("/analytics/cycle-time", p),
  adherence: (p: Params) => get<Adherence[]>("/analytics/plan-adherence", p),
  planDailyStatus: (p: Params) => get<PlanDailyStatus[]>("/analytics/plan-daily-status", p),
  aging: (p: Params) => get<Aging>("/analytics/aging", p),
  dueRisk: (p: Params) => get<DueRisk>("/analytics/due-risk", p),
  throughput: (p: Params) => get<{ date: string; closed: number }[]>("/analytics/throughput", p),
  workload: (p: Params) =>
    get<{ member: string; date: string; tasks: number; volume: number; effort_minutes: number }[]>(
      "/analytics/workload",
      p
    ),
  openItems: (p: Params) => get<OpenItem[]>("/analytics/open-items", p),
  dataQuality: (p: Params) => get<DataQuality>("/analytics/data-quality", p),

  contentRequests: (p: Params) => get<Page<ContentRequest>>("/content-requests", p),
  contentRequestFilters: () =>
    get<{ statuses: string[]; assignees: string[]; priorities: string[]; issue_types: string[] }>(
      "/content-requests/filters"
    ),
  contentRequestStats: (p: Params) =>
    get<{
      total: number;
      open_backlog: number;
      by_status: { key: string; count: number }[];
      by_assignee: { key: string; count: number }[];
      by_priority: { key: string; count: number }[];
    }>("/content-requests/stats", p),
  syncContentRequests: () =>
    send<SyncStart & { ok?: boolean; synced?: number }>("POST", "/content-requests/sync"),
  /** Normalised to the Part E shape; older servers sent `status`/`error`. */
  syncStatus: () =>
    get<(SyncStatus & { status?: string | null; error?: string | null })[]>("/meta/sync-status").then(
      (rows) =>
        rows.map((r) => ({
          ...r,
          last_status: (r.last_status ?? r.status ?? null) as SyncStatus["last_status"],
          last_error: r.last_error ?? r.error ?? null,
          started_at: r.started_at ?? null,
        }))
    ),
  syncJira: (force = false) =>
    send<SyncStart>("POST", `/integrations/jira/sync${force ? "?force=true" : ""}`),
  jiraHealth: () =>
    get<{ ok: boolean; account?: string | null; error?: string | null }>("/integrations/jira/health"),
  retryPendingJira: () => send<{ retried: number }>("POST", "/integrations/jira/retry-pending"),
  slackDigest: (kind: string, dryRun: boolean) =>
    send<Record<string, unknown>>("POST", "/integrations/slack/digest", { kind, dry_run: dryRun }),
  slackRollCall: (phase: "morning" | "evening") =>
    send<Record<string, unknown>>("POST", "/integrations/slack/roll-call", { phase }),

  exportWorkLog: (f: EntryFilters, format: "xlsx" | "csv") =>
    download(`/exports/work-log.${format}`, f, `work-log-${f.from}_${f.to}.${format}`),
  exportAnalytics: (p: Params) =>
    download("/exports/analytics.xlsx", p, `analytics-${p.from}_${p.to}.xlsx`),
  exportContentRequests: (p: Params) =>
    download("/exports/content-requests.xlsx", p, "content-requests.xlsx"),
  exportOverview: (p: Params) =>
    download("/exports/overview.xlsx", p, `team-overview-${p.from}_${p.to}.xlsx`),
  exportMemberOverview: (memberId: number, memberName: string, p: Params) =>
    download(
      "/exports/member.xlsx",
      { ...p, member_id: memberId },
      `${memberName}-${p.from}_${p.to}.xlsx`
    ),

  weeklyPlan: (week: string, memberId?: number) =>
    get<WeeklyPlanItem[]>("/weekly-plan", { week, member_id: memberId }),
  /** Server-decided add/review window for the current week. */
  weeklyPlanWindow: () => get<WeeklyPlanWindow>("/weekly-plan/window"),
  createWeeklyPlanItem: (week_start: string, action: string) =>
    send<WeeklyPlanItem>("POST", "/weekly-plan/items", { week_start, action }),
  patchWeeklyPlanItem: (id: number, body: { status?: string; achievement?: string; action?: string }) =>
    send<WeeklyPlanItem>("PATCH", `/weekly-plan/items/${id}`, body),
  deleteWeeklyPlanItem: (id: number) => send<void>("DELETE", `/weekly-plan/items/${id}`),
  weeklyPlanCompletion: (week: string) =>
    get<WeeklyPlanCompletion>("/weekly-plan/completion", { week }),
  weeklyPlanOverride: () => get<WeeklyPlanOverride>("/weekly-plan/override"),
  openWeeklyPlanOverride: (phase: "monday" | "friday") =>
    send<WeeklyPlanOverride>("POST", "/weekly-plan/override", { phase }),
  closeWeeklyPlanOverride: () => send<void>("DELETE", "/weekly-plan/override"),

  skills: () => get<Skill[]>("/skills"),
  createSkill: (body: { name: string; category: string; sub_domain?: string | null; sort_order?: number }) =>
    send<Skill>("POST", "/skills", body),
  patchSkill: (id: number, body: unknown) => send<Skill>("PATCH", `/skills/${id}`, body),
  skillWindow: () => get<SkillWindow>("/skills/window"),
  setSkillWindow: (body: { open_weekdays?: number[]; excluded_member_ids?: number[] }) =>
    send<SkillWindow>("PATCH", "/skills/window", body),
  mySkillRatings: () => get<SkillRatings>("/skills/ratings/me"),
  saveMySkillRatings: (ratings: { skill_id: number; level: number }[]) =>
    send<SkillRatings>("PUT", "/skills/ratings/me", { ratings }),
  skillGraph: () => get<SkillGraphData>("/skills/graph"),

  quickLinks: (memberId?: number) => get<QuickLink[]>("/quick-links", { member_id: memberId }),
  createQuickLink: (body: { name: string; url: string }) =>
    send<QuickLink>("POST", "/quick-links", body),
  patchQuickLink: (id: number, body: { name?: string; url?: string }) =>
    send<QuickLink>("PATCH", `/quick-links/${id}`, body),
  deleteQuickLink: (id: number) => send<void>("DELETE", `/quick-links/${id}`),

  myLeaves: (memberId?: number) =>
    get<{ dates: string[] }>("/leaves", { member_id: memberId }),
  markLeave: (dates: string[], memberId?: number) =>
    send<{ dates: string[] }>("POST", `/leaves${qs({ member_id: memberId })}`, { dates }),
  unmarkLeave: (on: string, memberId?: number) =>
    send<{ dates: string[] }>("DELETE", `/leaves/${on}${qs({ member_id: memberId })}`),

  holidays: () => get<Holiday[]>("/holidays"),
  addHoliday: (date: string, name: string) => send<Holiday[]>("POST", "/holidays", { date, name }),
  removeHoliday: (on: string) => send<Holiday[]>("DELETE", `/holidays/${on}`),

  contentHealthOverview: (p: Params) => get<ContentHealthOverview>("/content-health/overview", p),
  contentHealthCoverage: (problemType: string, p: Params) =>
    get<ContentHealthCoverage>("/content-health/coverage", { ...p, problem_type: problemType }),
  contentHealthCompanies: (problemType: string, p: Params) =>
    get<ContentHealthCompanies>("/content-health/companies", { ...p, problem_type: problemType }),
  syncRedash: (p: Params) =>
    request<SyncStart>(`/integrations/redash/sync${qs(p)}`, { method: "POST" }),

  contentIssuesOverview: (p: Params) => get<ContentIssueOverview>("/content-issues/overview", p),
  syncContentIssues: () => request<SyncStart>("/content-issues/sync", { method: "POST" }),

  uploadMcqReview: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<McqReviewJobSummary>("/utils/mcq-reviewer", { method: "POST", body });
  },
  mcqReviewJob: (id: number) => get<McqReviewJobDetail>(`/utils/mcq-reviewer/${id}`),
  myMcqReviewJobs: () => get<McqReviewJobSummary[]>("/utils/mcq-reviewer"),
  downloadMcqReview: (id: number, filename: string) =>
    download(`/utils/mcq-reviewer/${id}/download`, {}, filename),

  taxonomy: () => get<TaxonomyGroup[]>("/utils/taxonomy"),
  addTaxonomyTag: (category: string, tag: string) =>
    send<TaxonomyTag>("POST", "/utils/taxonomy", { category, tag }),
  removeTaxonomyTag: (id: number) => send<void>("DELETE", `/utils/taxonomy/${id}`),

  eventReviewList: () => get<EqrEventListItem[]>("/utils/event-review"),
  eventReview: (slug: string) => get<EqrEventReview>(`/utils/event-review/${slug}`),
  eventReviewSubmit: (body: {
    event_slug: string;
    setter_template_ids: number[];
    status: EqrVerdict;
    note?: string;
    expected_updated_at?: string | null;
  }) => send<EqrQuestionRow[]>("POST", "/utils/event-review/submit", body),
  eventReviewAssign: (body: {
    setter_template_ids: number[];
    member_id: number;
    level: "l1" | "l2";
    event_slug?: string;
  }) => send<EqrQuestionRow[]>("POST", "/utils/event-review/assign", body),
  eventReviewClaim: (body: { setter_template_id: number; level: "l1" | "l2" }) =>
    send<EqrQuestionRow>("POST", "/utils/event-review/claim", body),
  eventReviewL2Submit: (body: {
    setter_template_ids: number[];
    verdict: EqrVerdict;
    comment?: string;
    expected_updated_at?: string | null;
  }) =>
    send<EqrQuestionRow[]>("POST", "/utils/event-review/l2-submit", body),
  eventReviewReassignL2: (body: { setter_template_id: number; member_id: number }) =>
    send<EqrQuestionRow>("POST", "/utils/event-review/reassign-l2", body),
  eventReviewHistory: (id: number) => get<EqrHistory>(`/utils/event-review/history/${id}`),
  exportEventReview: (slug: string) =>
    download(`/utils/event-review/${slug}/export.xlsx`, {}, `event-review-${slug}.xlsx`),

  uploadEventReviewImport: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<EqrImportJob>("/utils/event-review/import", { method: "POST", body });
  },
  eventReviewImportJob: (id: number) => get<EqrImportJob>(`/utils/event-review/import/${id}`),
  confirmEventReviewImport: (id: number) =>
    send<EqrImportJob>("POST", `/utils/event-review/import/${id}/confirm`),
};

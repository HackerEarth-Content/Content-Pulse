import { lazy } from "react";
import type { ComponentType, LazyExoticComponent, ReactNode } from "react";
import type { IconName } from "./components/Icon";
import type { State } from "./hooks/useApi";
import type { Range } from "./hooks/usePeriod";
import type { CurrentUser, TodayStatus } from "./types";

export type Role = "admin" | "manager" | "member";
export type NavGroup = "my-work" | "team" | "quality" | "tools" | "settings";

export const GROUP_LABELS: Record<Exclude<NavGroup, "settings">, string> = {
  "my-work": "My work",
  team: "Team",
  quality: "Content quality",
  tools: "Tools",
};

/** What every route renderer gets. */
export interface RouteCtx {
  user: CurrentUser;
  me: CurrentUser["member"];
  range: Range;
  today: State<TodayStatus | null>;
}

/** One route: drives the sidebar, the role guard, document.title, whether the
 * period picker shows, and whether the pane is kept alive between visits.
 * Add a page here and nowhere else. */
export interface RouteDef {
  /** React Router path (may contain params). */
  path: string;
  /** Page title: `<title>` is "<title> · Content Pulse". Pages render their
   * own <h1> (PageHeader) and should use this same string. */
  title: string;
  /** Sidebar label (absent = not in the nav). Same words as `title`. */
  label?: string;
  /** Sidebar tooltip / one-line description. */
  description?: string;
  group?: NavGroup;
  icon?: IconName;
  /** Effective roles allowed; absent = everyone signed in. */
  roles?: Role[];
  /** Reads the global period (shows the picker and the footer range). */
  usesPeriod?: boolean;
  /** Stay mounted when navigating away (instant return, state kept). */
  keepAlive?: boolean;
  /** Match the path exactly in the nav (for "/"). */
  end?: boolean;
  render: (ctx: RouteCtx) => ReactNode;
}

/** `lazy()` for this codebase's named exports. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function page<M extends Record<K, ComponentType<any>>, K extends keyof M>(load: () => Promise<M>, name: K): LazyExoticComponent<M[K]> {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}

const MyDay = page(() => import("./routes/MyDay"), "MyDay");
const WeeklyPlan = page(() => import("./routes/WeeklyPlan"), "WeeklyPlan");
const WorkLog = page(() => import("./routes/WorkLog"), "WorkLog");
const Overview = page(() => import("./routes/Overview"), "Overview");
const Members = page(() => import("./routes/Members"), "Members");
const MemberDetail = page(() => import("./routes/MemberDetail"), "MemberDetail");
const Leaderboard = page(() => import("./routes/Leaderboard"), "Leaderboard");
const PlanBoard = page(() => import("./routes/PlanBoard"), "PlanBoard");
const Requests = page(() => import("./routes/Requests"), "Requests");
const Analytics = page(() => import("./routes/Analytics"), "Analytics");
const ContentIssueAnalysis = page(() => import("./routes/ContentIssueAnalysis"), "ContentIssueAnalysis");
const ContentHealth = page(() => import("./routes/ContentHealth"), "ContentHealth");
const ContentRequests = page(() => import("./routes/ContentRequests"), "ContentRequests");
const SkillGraph = page(() => import("./routes/SkillGraph"), "SkillGraph");
const Utils = page(() => import("./routes/Utils"), "Utils");
const McqReviewer = page(() => import("./routes/McqReviewer"), "McqReviewer");
const TaxonomyManager = page(() => import("./routes/TaxonomyManager"), "TaxonomyManager");
const EventQuestionReview = page(() => import("./routes/EventQuestionReview"), "EventQuestionReview");
const QuickLinks = page(() => import("./routes/QuickLinks"), "QuickLinks");
const Admin = page(() => import("./routes/Admin"), "Admin");

export const ROUTES: RouteDef[] = [
  // ── My work
  { path: "/my-day", title: "My Day", label: "My Day", group: "my-work", icon: "calendar", keepAlive: true,
    description: "Plan today and report progress",
    render: (c) => <MyDay me={c.me} today={c.today} /> },
  { path: "/weekly-plan", title: "Weekly plan", label: "Weekly plan", group: "my-work", icon: "trend", keepAlive: true,
    description: "File Monday morning, report Friday afternoon",
    render: (c) => <WeeklyPlan me={c.me} /> },
  { path: "/work-log", title: "Work log", label: "Work log", group: "my-work", icon: "list", keepAlive: true,
    usesPeriod: true, description: "Every ticket, filterable",
    render: (c) => <WorkLog range={c.range} me={c.me} /> },

  // ── Team
  { path: "/", title: "Overview", label: "Overview", group: "team", icon: "grid", keepAlive: true, end: true,
    usesPeriod: true, description: "Headline numbers for the period",
    render: (c) => <Overview range={c.range} /> },
  { path: "/members", title: "Members", label: "Members", group: "team", icon: "users", keepAlive: true,
    usesPeriod: true, description: "Per-person workload and effort",
    render: (c) => <Members range={c.range} /> },
  { path: "/leaderboard", title: "Leaderboard", label: "Leaderboard", group: "team", icon: "bars", keepAlive: true,
    usesPeriod: true, description: "Effort logged per person, by area",
    render: (c) => <Leaderboard range={c.range} /> },
  { path: "/plan-board", title: "Plan board", label: "Plan board", group: "team", icon: "board", keepAlive: true,
    roles: ["admin", "manager"], description: "Who's filed a plan and logged an update today",
    render: () => <PlanBoard /> },
  { path: "/requests", title: "Requests", label: "Requests", group: "team", icon: "streams", keepAlive: true,
    roles: ["admin"], usesPeriod: true,
    description: "Requests, assessments, programs and technical writing",
    render: (c) => <Requests range={c.range} /> },
  { path: "/analytics", title: "Insights", label: "Insights", group: "team", icon: "chart", keepAlive: true,
    roles: ["admin"], usesPeriod: true, description: "Delivery, timing, customers and data quality",
    render: (c) => <Analytics range={c.range} /> },

  // ── Content quality
  { path: "/content-issue-analysis", title: "Content issues", label: "Content issues", group: "quality",
    icon: "warning", keepAlive: true, description: "Valid, invalid and customer content issues from Jira",
    render: () => <ContentIssueAnalysis /> },
  { path: "/content-health", title: "Content health", label: "Content health", group: "quality", icon: "heart",
    keepAlive: true, description: "Candidate usage, feedback and topic coverage for the question library",
    render: () => <ContentHealth /> },
  { path: "/skills", title: "Skill graph", label: "Skill graph", group: "quality", icon: "hexagon", keepAlive: true,
    description: "Self-rated skills, team strengths and gaps",
    render: (c) => <SkillGraph me={c.me} /> },

  // ── Tools
  { path: "/utils", title: "Utils", label: "Utils", group: "tools", icon: "tool", keepAlive: true,
    description: "MCQ Reviewer, skill taxonomy, and other setter tools",
    render: () => <Utils /> },
  { path: "/quick-links", title: "Quick links", label: "Quick links", group: "tools", icon: "link", keepAlive: true,
    description: "Your saved OKRs, references and dashboards",
    render: (c) => <QuickLinks me={c.me} /> },

  // ── Settings (pinned to the sidebar foot)
  { path: "/settings", title: "Settings", label: "Settings", group: "settings", icon: "settings", keepAlive: true,
    roles: ["admin"], description: "People, calendar, work types and integrations",
    render: () => <Admin /> },

  // ── Off-nav pages
  { path: "/members/:id", title: "Member", usesPeriod: true,
    render: (c) => <MemberDetail range={c.range} me={c.me} /> },
  { path: "/utils/mcq-reviewer", title: "MCQ Reviewer", render: () => <McqReviewer /> },
  { path: "/utils/mcq-reviewer/:jobId", title: "MCQ Reviewer", render: () => <McqReviewer /> },
  { path: "/utils/taxonomy", title: "Skill taxonomy", render: () => <TaxonomyManager /> },
  { path: "/utils/event-review", title: "Event question review", render: (c) => <EventQuestionReview me={c.me} /> },
  { path: "/utils/event-review/:slug", title: "Event question review", render: (c) => <EventQuestionReview me={c.me} /> },
  { path: "/content-requests", title: "Content requests", render: () => <ContentRequests /> },
];

/** Old URLs that keep working. */
export const REDIRECTS: Record<string, string> = {
  "/admin": "/settings",
  "/plans/new": "/my-day",
  "/updates/new": "/my-day",
};

/** The role used for gating: server's effective_role, else the member role. */
export function roleOf(user: CurrentUser): Role {
  const r = user.effective_role ?? user.member?.role;
  return r === "admin" || r === "manager" ? r : "member";
}

export const canSee = (route: RouteDef, role: Role) => !route.roles || route.roles.includes(role);

import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, matchPath, useLocation } from "react-router-dom";
import "./theme.css";
import "./App.css";

import { api } from "./api";
import { PeriodPicker } from "./components/PeriodPicker";
import { Shell } from "./components/Shell";
import { SyncControl } from "./components/SyncControl";
import { TodayStrip } from "./components/TodayStrip";
import { ToastProvider } from "./components/Toast";
import { Banner, Button, Skeleton } from "./components/ui";
import { Icon } from "./components/Icon";
import { dmy, setTeamToday } from "./format";
import { useApi, type State } from "./hooks/useApi";
import { signIn, useAuth } from "./hooks/useAuth";
import { useJiraSync } from "./hooks/useJiraSync";
import { PaneContext, useDirtyPanes } from "./hooks/usePane";
import { usePeriod, type Range } from "./hooks/usePeriod";
import { ThemeProvider } from "./hooks/useTheme";
import { REDIRECTS, ROUTES, canSee, roleOf, type RouteCtx, type RouteDef } from "./routeManifest";
import { Login } from "./routes/Login";
import type { CurrentUser, TodayStatus } from "./types";

const REVIEW_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSdKp8mrHZHsExTXTXPXajJ9h0NVfo53lfD4fj8XYOQTYJQNAQ/viewform?usp=publish-editor";

/** Kept-alive panes beyond this are unmounted, least recently visited first
 * (dirty panes — unsaved input — are never evicted). */
const MAX_KEPT_ALIVE = 5;

export const routeFor = (pathname: string): RouteDef | undefined =>
  ROUTES.find((r) => matchPath({ path: r.path, end: true }, pathname));

/** Most-recently-visited kept-alive paths, newest last. Adjusted during
 * render so the new tab is never missing for a frame. */
function useKeepAliveOrder(current: string, isTab: boolean, dirty: ReadonlySet<string>): string[] {
  const [order, setOrder] = useState<string[]>(isTab ? [current] : []);
  let next = order;
  if (isTab && order[order.length - 1] !== current) {
    next = [...order.filter((p) => p !== current), current];
    setOrder(next);
  }
  // Evict the oldest clean panes past the cap; dirty ones always stay.
  const clean = next.filter((p) => !dirty.has(p));
  const evict = new Set(clean.slice(0, Math.max(0, clean.length - MAX_KEPT_ALIVE)));
  return next.filter((p) => !evict.has(p));
}

function RouteSkeleton() {
  return (
    <div style={{ marginTop: 32 }}>
      <Skeleton rows={1} height={40} />
      <div style={{ height: 24 }} />
      <Skeleton rows={4} height={72} />
    </div>
  );
}

function NoAccess({ title }: { title: string }) {
  return (
    <div className="route-state">
      <h1>No access</h1>
      <p className="muted">
        {title} is limited to admins{title === "Plan board" ? " and managers" : ""}. Ask an admin if you need it.
      </p>
      <Link className="btn-secondary" to="/my-day">Go to My Day</Link>
    </div>
  );
}

function NotFound() {
  const { pathname } = useLocation();
  return (
    <div className="route-state">
      <h1>Page not found</h1>
      <p className="muted">
        Nothing lives at <code>{pathname}</code>. It may have moved, or the link has a typo.
      </p>
      <Link className="btn-secondary" to="/">Go to Overview</Link>
    </div>
  );
}

/** A route's element: role guard + its own Suspense boundary. */
function RouteBody({ route, ctx }: { route: RouteDef; ctx: RouteCtx }) {
  if (!canSee(route, roleOf(ctx.user))) return <NoAccess title={route.title} />;
  return <Suspense fallback={<RouteSkeleton />}>{route.render(ctx)}</Suspense>;
}

/** Kept-alive tabs (hidden unless active) plus a normal <Routes> for the
 * rest. Each pane gets a PaneContext so URL-state hooks freeze while hidden. */
function Panes({ ctx }: { ctx: RouteCtx }) {
  const location = useLocation();
  const route = routeFor(location.pathname);
  const isTab = !!route?.keepAlive;
  const dirty = useDirtyPanes();
  const order = useKeepAliveOrder(location.pathname, isTab, dirty);
  const tabs = ROUTES.filter((r) => r.keepAlive && order.includes(r.path));

  // document.title from the manifest.
  useEffect(() => {
    document.title = route ? `${route.title} · Content Pulse` : "Page not found · Content Pulse";
  }, [route]);

  // Scroll: each kept-alive tab returns where you left it; other routes start at the top.
  const scrolls = useRef(new Map<string, number>());
  const previous = useRef(location.pathname);
  useLayoutEffect(() => {
    const prev = previous.current;
    if (prev !== location.pathname) {
      scrolls.current.set(prev, window.scrollY);
      previous.current = location.pathname;
      window.scrollTo(0, isTab ? scrolls.current.get(location.pathname) ?? 0 : 0);
    }
  }, [location.pathname, isTab]);

  return (
    <>
      {tabs.map((t) => {
        const active = t.path === location.pathname;
        return (
          <div key={t.path} hidden={!active}>
            <PaneContext.Provider value={{ path: t.path, active }}>
              <RouteBody route={t} ctx={ctx} />
            </PaneContext.Provider>
          </div>
        );
      })}

      <Routes>
        {ROUTES.filter((r) => r.keepAlive).map((r) => (
          <Route key={r.path} path={r.path} element={null} />
        ))}
        {ROUTES.filter((r) => !r.keepAlive).map((r) => (
          <Route
            key={r.path}
            path={r.path}
            element={
              <PaneContext.Provider value={{ path: r.path, active: true }}>
                <RouteBody route={r} ctx={ctx} />
              </PaneContext.Provider>
            }
          />
        ))}
        {Object.entries(REDIRECTS).map(([from, to]) => (
          <Route key={from} path={from} element={<Navigate to={to} replace />} />
        ))}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}

/** Shown over the app (which stays mounted, drafts intact) when a request
 * comes back 401 mid-session. */
function SessionExpired() {
  return (
    <div className="overlay" role="alertdialog" aria-modal="true" aria-labelledby="expired-title">
      <div className="card">
        <h2 id="expired-title" className="card-title" style={{ fontSize: 20 }}>Your session expired</h2>
        <p className="muted">Sign in again to keep going. What you've typed on this page is still here.</p>
        <Button variant="primary" onClick={signIn} autoFocus>
          Sign in again
        </Button>
      </div>
    </div>
  );
}

function SignedIn({ user, logout, logoutError, expired }: {
  user: CurrentUser; logout: () => void; logoutError: string | null; expired: boolean;
}) {
  const range: Range = usePeriod();
  const location = useLocation();
  const route = routeFor(location.pathname);
  const jira = useJiraSync(true);

  // TodayStrip (every page) and My Day share this one request.
  const today: State<TodayStatus | null> = useApi(() => api.today(), [], { key: "today" });
  useEffect(() => setTeamToday(today.data?.team_today), [today.data?.team_today]);

  const ctx: RouteCtx = { user, me: user.member, range, today };

  return (
    <Shell
      user={user}
      onLogout={logout}
      aside={route?.usesPeriod ? <PeriodPicker range={range} /> : null}
      trailing={<SyncControl sync={jira.sync} label="Jira" onStart={() => jira.sync.start(true)} />}
      strip={<TodayStrip me={user.member} today={today} />}
    >
      {logoutError ? <Banner tone="error">{logoutError}</Banner> : null}
      <Panes ctx={ctx} />

      <footer className="footer">
        {route?.usesPeriod ? (
          <>
            <span className="live-dot" />
            <span>
              {dmy(range.from)} – {dmy(range.to)}
            </span>
          </>
        ) : null}
        <span className="topbar-spacer" />
        <a className="tag" href={REVIEW_FORM_URL} target="_blank" rel="noreferrer">
          Leave a review <Icon name="external" size={12} />
        </a>
        <span>Signed in as {user.email}</span>
      </footer>
      {expired ? <SessionExpired /> : null}
    </Shell>
  );
}

function Gate() {
  const { user, loading, error, retry, expired, logout, logoutError } = useAuth();

  if (loading && !user) {
    return (
      <div className="wrap">
        <Skeleton rows={4} height={64} />
      </div>
    );
  }
  if (!user && error) {
    return (
      <div className="route-state">
        <h1>Can't load Content Pulse</h1>
        <Banner tone="error" action={<Button icon="refresh" onClick={retry}>Try again</Button>}>
          {error}
        </Banner>
      </div>
    );
  }
  // Everything is behind sign-in; this dashboard reports on named people's work.
  if (!user) return <Login />;
  return <SignedIn user={user} logout={logout} logoutError={logoutError} expired={expired} />;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <Gate />
      </ToastProvider>
    </ThemeProvider>
  );
}

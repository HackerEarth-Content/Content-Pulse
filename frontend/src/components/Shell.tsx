import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { GROUP_LABELS, ROUTES, canSee, roleOf, type NavGroup, type RouteDef } from "../routeManifest";
import { useTheme } from "../hooks/useTheme";
import type { CurrentUser } from "../types";
import { Icon } from "./Icon";
import { onInflight } from "../api";

/** The HackerEarth wordmark: the "h" mark plus lowercase "ackerearth", never
 * recoloured (on dark it uses the official light asset). */
export function Wordmark({ large = false }: { large?: boolean }) {
  const [theme] = useTheme();
  return (
    <span className="wordmark" aria-label="HackerEarth" role="img">
      <img
        src={theme === "dark" ? "/hackerearth_logo_light.png" : "/hackerearth_logo.png"}
        alt=""
        width={large ? 32 : 22}
        height={large ? 32 : 22}
      />
      <span aria-hidden="true">ackerearth</span>
    </span>
  );
}

/** Wordmark with the product name set apart beneath it (the kit forbids
 * locking anything up with the wordmark itself). */
export function BrandLockup({ large = false }: { theme?: string; large?: boolean }) {
  return (
    <div className={`brand${large ? " brand-large" : ""}`}>
      <Wordmark large={large} />
      <span className="brand-product">Content Pulse</span>
    </div>
  );
}

/** Nav links carry the picked range (period/from/to) so switching tabs
 * doesn't reset it; a page's own filters stay with that page. */
function Item({ route }: { route: RouteDef }) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const carried = new URLSearchParams();
  for (const key of ["period", "from", "to"]) {
    const value = search.get(key);
    if (value) carried.set(key, value);
  }
  return (
    <NavLink
      to={{ pathname: route.path, search: carried.toString() }}
      end={route.end}
      title={route.description}
      className={({ isActive }) => `side-link${isActive ? " active" : ""}`}
    >
      {route.icon ? (
        <span className="side-icon">
          <Icon name={route.icon} size={18} />
        </span>
      ) : null}
      <span>{route.label}</span>
    </NavLink>
  );
}

const GROUPS: Exclude<NavGroup, "settings">[] = ["my-work", "team", "quality", "tools"];

/** The application frame: grouped sidebar (a drawer below 1000px), sticky
 * top bar with the period slot, sync state and account. Nav entries come
 * from the route manifest, filtered by the person's effective role. */
export function Shell({
  user,
  onLogout,
  children,
  strip,
  aside,
  trailing,
}: {
  user: CurrentUser;
  onLogout: () => void;
  children: ReactNode;
  strip?: ReactNode;
  /** Left of the bar: the period picker on range-aware pages. */
  aside?: ReactNode;
  /** Right of the bar, before the account controls (sync state). */
  trailing?: ReactNode;
}) {
  const [theme, toggleTheme] = useTheme();
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();
  const role = roleOf(user);
  const visible = ROUTES.filter((r) => r.label && canSee(r, role));
  const settings = visible.find((r) => r.group === "settings");

  // Close the drawer on navigation and on Esc.
  useEffect(() => setDrawer(false), [location.pathname]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  return (
    <div className={`shell${drawer ? " drawer-open" : ""}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar" id="app-nav" aria-label="Main">
        <div className="sidebar-brand">
          <BrandLockup />
          <button type="button" className="btn-quiet menu-btn" aria-label="Close menu" onClick={() => setDrawer(false)}>
            <Icon name="close" />
          </button>
        </div>

        <nav className="side-nav" aria-label="Sections">
          {GROUPS.map((g) => {
            const items = visible.filter((r) => r.group === g);
            if (items.length === 0) return null;
            return (
              <div className="side-group" key={g} role="group" aria-labelledby={`nav-${g}`}>
                <span className="side-group-label" id={`nav-${g}`}>
                  {GROUP_LABELS[g]}
                </span>
                {items.map((r) => (
                  <Item key={r.path} route={r} />
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          {settings ? <Item route={settings} /> : null}
          <button
            type="button"
            className="side-link"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          >
            <span className="side-icon">
              <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
            </span>
            <span>{theme === "dark" ? "Light" : "Dark"} theme</span>
          </button>
        </div>
      </aside>
      <div className="drawer-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />

      <div className="shell-main">
        <TopProgress />
        <header className="topbar">
          <button
            type="button"
            className="btn-quiet menu-btn"
            aria-label="Open menu"
            aria-controls="app-nav"
            aria-expanded={drawer}
            onClick={() => setDrawer(true)}
          >
            <Icon name="menu" size={20} />
          </button>
          {aside}
          <span className="topbar-spacer" />
          {trailing}
          <div className="user-chip">
            <strong>{user.member?.display_name ?? user.name ?? user.email}</strong>
            <span className="user-role">{role}</span>
            <button type="button" className="btn-quiet" onClick={onLogout} aria-label="Sign out" title="Sign out">
              <Icon name="logout" />
            </button>
          </div>
        </header>

        {strip}

        <main className="shell-content" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

/** A thin orange bar sweeping across the top while any API request is in
 * flight. Waits 150ms before showing so fast responses never flash it. */
function TopProgress() {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onInflight((n) => {
      clearTimeout(timer);
      if (n > 0) timer = setTimeout(() => setBusy(true), 150);
      else setBusy(false);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
  return <div className={`top-progress${busy ? " is-busy" : ""}`} role="presentation" aria-hidden="true" />;
}

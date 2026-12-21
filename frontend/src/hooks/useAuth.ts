import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, UNAUTHORIZED_EVENT } from "../api";
import type { CurrentUser } from "../types";

const NEXT_KEY = "cp:next";
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("cp-auth") : null;

/** Remember where the person was, then go to Google. After sign-in the app
 * comes back to `/` and restores this path (X2). */
export function signIn(): void {
  const here = window.location.pathname + window.location.search;
  if (here !== "/" && !here.startsWith("/login")) sessionStorage.setItem(NEXT_KEY, here);
  window.location.assign("/api/auth/google/login");
}

export interface Auth {
  user: CurrentUser | null;
  loading: boolean;
  /** Set when /users/me failed for a reason other than "not signed in" —
   * show a retry, not the login screen. */
  error: string | null;
  retry: () => void;
  /** A request got 401 mid-session: show the overlay, keep the app mounted
   * so typed work survives. */
  expired: boolean;
  logout: () => Promise<void>;
  logoutError: string | null;
}

/** Who is signed in, and what happens when that changes. */
export function useAuth(): Auth {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .me()
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        setExpired(false);
        const next = sessionStorage.getItem(NEXT_KEY);
        if (next) {
          sessionStorage.removeItem(NEXT_KEY);
          if (next.startsWith("/") && !next.startsWith("//")) {
            window.history.replaceState(null, "", next);
            // Tell React Router the URL moved (it listens for popstate).
            window.dispatchEvent(new PopStateEvent("popstate"));
          }
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setUser(null);
        if (!(e instanceof ApiError && e.status === 401)) setError(errorMessage(e));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Any 401 after sign-in means the session lapsed.
  useEffect(() => {
    const onUnauthorized = () => setExpired((was) => was || user !== null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [user]);

  // Signing out in one tab signs out every tab.
  useEffect(() => {
    if (!channel) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data === "logout") setUser(null);
    };
    channel.addEventListener("message", onMessage);
    return () => channel.removeEventListener("message", onMessage);
  }, []);

  const logout = useCallback(async () => {
    setLogoutError(null);
    try {
      await api.logout();
      channel?.postMessage("logout");
      setUser(null);
    } catch (e) {
      setLogoutError(`Couldn't sign out: ${errorMessage(e)}`);
    }
  }, []);

  return { user, loading, error, retry: () => setAttempt((n) => n + 1), expired, logout, logoutError };
}

/* Small pieces shared by the Utils / Settings / Skill / Quick links pages. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError, api } from "../api";
import { Icon } from "../components/Icon";
import { useApi } from "../hooks/useApi";
import { roleOf, type Role } from "../routeManifest";
import "../styles/tools.css";

/** The signed-in person's effective role (admin | manager | member), or null
 * while /users/me loads. Gate on this, never on member.role. */
export function useRole(): Role | null {
  const me = useApi(() => api.me(), [], { key: "users/me", staleMs: 5 * 60_000 });
  return me.data ? roleOf(me.data) : null;
}

export const isLeadRole = (r: Role | null) => r === "admin" || r === "manager";

/** "‹ Utils" — a sub-page's way back, used as the PageHeader eyebrow. */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="tools-back">
      <Icon name="chevron-left" size={14} />
      {children}
    </Link>
  );
}

export interface JobPoll<T> {
  data: T | null;
  /** The last poll failed; we're retrying with backoff (data kept). */
  reconnecting: boolean;
  /** A poll error with nothing to show yet, or a non-retryable one (404/403). */
  error: ApiError | null;
  /** Stopped watching after `maxMs` while still pending. */
  timedOut: boolean;
  /** Start watching again (after a timeout), optionally from a fresh copy. */
  restart: (seed?: T) => void;
}

const BACKOFF_CAP_MS = 30_000;

/** Poll a background job until `isPending` turns false. A failed poll is a
 * blip, not a verdict: it retries with exponential backoff (capped at 30s)
 * and keeps the last job on screen. 404/403 stop immediately. After `maxMs`
 * it stops and reports `timedOut` so the page can offer Retry. */
export function useJobPoll<T>(
  id: number | null,
  fetcher: (id: number) => Promise<T>,
  isPending: (job: T) => boolean,
  { intervalMs = 2000, maxMs = 30 * 60_000, seed = null }: { intervalMs?: number; maxMs?: number; seed?: T | null } = {}
): JobPoll<T> {
  const [data, setData] = useState<T | null>(seed);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [run, setRun] = useState(0);
  const latest = useRef({ fetcher, isPending, seed });
  latest.current = { fetcher, isPending, seed };

  useEffect(() => {
    setData(latest.current.seed);
    setError(null);
    setReconnecting(false);
    setTimedOut(false);
  }, [id]);

  useEffect(() => {
    if (id === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    const began = Date.now();
    const tick = async () => {
      let next = intervalMs;
      try {
        const job = await latest.current.fetcher(id);
        if (cancelled) return;
        misses = 0;
        setData(job);
        setError(null);
        setReconnecting(false);
        if (!latest.current.isPending(job)) return;
      } catch (e) {
        if (cancelled) return;
        const err = e instanceof ApiError ? e : new ApiError(0, "network", String(e));
        if (err.status === 404 || err.status === 403) {
          setError(err);
          return;
        }
        misses += 1;
        setError(err);
        setReconnecting(true);
        next = Math.min(intervalMs * 2 ** misses, BACKOFF_CAP_MS);
      }
      if (Date.now() - began > maxMs) {
        setTimedOut(true);
        return;
      }
      timer = setTimeout(tick, next);
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, run, intervalMs, maxMs]);

  const restart = useCallback((fresh?: T) => {
    if (fresh !== undefined) setData(fresh);
    setTimedOut(false);
    setError(null);
    setRun((n) => n + 1);
  }, []);

  return { data, reconnecting, error, timedOut, restart };
}

import { useCallback, useEffect, useId, useReducer, useRef } from "react";
import { ApiError, friendlyMessage, withSignal } from "../api";
import { useDataVersion } from "./useDataVersion";

/** What useApi returns. `loading` is true only while there is nothing to show
 * yet for this key; `fetching` is true for any request in flight (first load,
 * reload, revalidation). A failed refetch keeps the last data and sets `error`
 * — the screen keeps its numbers and shows a small error chip. */
export interface State<T> {
  data: T | null;
  loading: boolean;
  fetching: boolean;
  error: ApiError | null;
  /** True when `data` is from a previous key (keepPreviousData) or a refetch
   * is in flight over it — `<Async>` dims it. */
  stale: boolean;
  reload: () => void;
}

/** A cache key. Strings are used as-is; arrays are joined with "/", so
 * `["weekly-plan", week]` → `"weekly-plan/2026-08-10"`. Use a leading
 * resource name so `invalidate("weekly-plan")` reaches every variant. */
export type CacheKey = string | readonly (string | number | boolean | null | undefined)[];

export interface UseApiOptions {
  /** Share this result across every component using the same key, serve it
   * instantly on remount (stale-while-revalidate), and let mutations reach it
   * via `invalidate()` / `mutate()`. Without a key the result is private to
   * this component and dropped on unmount. Keys must include every input the
   * fetch depends on — that is the whole contract. */
  key?: CacheKey;
  /** Skip revalidating on mount when the cached copy is younger than this.
   * Default 10s (dedupes the burst of mounts a navigation causes). */
  staleMs?: number;
  /** Keep showing the previous key's data (dimmed) while the new key loads,
   * instead of clearing. For a period switch, not for a different person. */
  keepPreviousData?: boolean;
  /** Don't fetch (e.g. waiting on a prerequisite). */
  enabled?: boolean;
}

interface Entry {
  data: unknown;
  error: ApiError | null;
  fetching: boolean;
  ts: number;
  stale: boolean;
  promise: Promise<void> | null;
  controller: AbortController | null;
  fetcher: ((signal: AbortSignal) => Promise<unknown>) | null;
  subs: Set<() => void>;
}

const cache = new Map<string, Entry>();

export const keyString = (key: CacheKey): string =>
  typeof key === "string" ? key : key.map((p) => (p === null || p === undefined ? "" : String(p))).join("/");

function entryFor(key: string): Entry {
  let e = cache.get(key);
  if (!e) {
    e = {
      data: null, error: null, fetching: false, ts: 0, stale: false,
      promise: null, controller: null, fetcher: null, subs: new Set(),
    };
    cache.set(key, e);
  }
  return e;
}

const notify = (e: Entry) => e.subs.forEach((f) => f());

const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

const toApiError = (err: unknown): ApiError =>
  err instanceof ApiError ? err : new ApiError(0, "network", friendlyMessage(0, "network", String(err)));

function cancel(e: Entry) {
  e.controller?.abort();
  e.controller = null;
  e.promise = null;
  e.fetching = false;
}

function run(key: string, e: Entry): Promise<void> {
  if (e.promise) return e.promise;
  const fetcher = e.fetcher;
  if (!fetcher) return Promise.resolve();
  const controller = new AbortController();
  e.controller = controller;
  e.fetching = true;
  const p = withSignal(controller.signal, () => {
    try {
      return Promise.resolve(fetcher(controller.signal));
    } catch (err) {
      return Promise.reject(err);
    }
  })
    .then((data) => {
      if (controller.signal.aborted) return;
      e.data = data;
      e.error = null;
      e.ts = Date.now();
      e.stale = false;
    })
    .catch((err) => {
      if (controller.signal.aborted || isAbort(err)) return;
      e.error = toApiError(err);
    })
    .finally(() => {
      if (e.controller !== controller) return;
      e.controller = null;
      e.promise = null;
      e.fetching = false;
      notify(e);
    });
  e.promise = p;
  notify(e);
  return p;
}

/** Mark every cached entry whose key starts with `prefix` stale and refetch
 * the ones on screen. Use after a mutation instead of `bumpDataVersion()`,
 * which refetches *everything*. An in-flight fetch that started before the
 * mutation is cancelled and restarted so it can't land old data. */
export function invalidate(prefix: CacheKey): void {
  const p = keyString(prefix);
  for (const [key, e] of cache) {
    if (!key.startsWith(p)) continue;
    e.stale = true;
    if (e.subs.size > 0) {
      cancel(e);
      void run(key, e);
    }
  }
}

/** Write to a cache entry directly (optimistic update / render from a POST
 * response). Returns the previous value so the caller can roll back. */
export function mutate<T>(key: CacheKey, updater: T | null | ((prev: T | null) => T | null)): T | null {
  const e = entryFor(keyString(key));
  const prev = e.data as T | null;
  e.data = typeof updater === "function" ? (updater as (p: T | null) => T | null)(prev) : updater;
  e.ts = Date.now();
  notify(e);
  return prev;
}

/** Read a cached value without subscribing (e.g. inside a mutation). */
export const peek = <T>(key: CacheKey): T | null => (cache.get(keyString(key))?.data as T | null) ?? null;

/** One fetch, typed error, cancellation, and an optional shared cache.
 *
 *     const team = useApi(() => api.members(), [], { key: "members" });
 *     const plan = useApi((signal) => api.weeklyPlan(week), [week], { key: ["weekly-plan", week] });
 *
 * `deps` behaves like useEffect's — pass primitives. When the deps (or key)
 * change, data from the old inputs is cleared (never shown under the new
 * ones) unless `keepPreviousData` is set. Superseded requests are aborted.
 * `bumpDataVersion()` (full syncs only) still refetches every instance. */
export function useApi<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
  options: UseApiOptions = {}
): State<T> {
  const { key: userKey, staleMs = 10_000, keepPreviousData = false, enabled = true } = options;
  const id = useId();
  const version = useDataVersion();
  const key = userKey !== undefined ? keyString(userKey) : `~${id}:${JSON.stringify(deps)}`;
  const isPrivate = userKey === undefined;

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [nonce, reload] = useReducer((n: number) => n + 1, 0);
  const seen = useRef({ nonce, version });
  const previous = useRef<T | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const e = entryFor(key);
    e.fetcher = (signal) => fetcherRef.current(signal);
    e.subs.add(rerender);

    const forced = seen.current.nonce !== nonce || seen.current.version !== version;
    seen.current = { nonce, version };
    const fresh = e.ts > 0 && !e.stale && Date.now() - e.ts < staleMs;
    if (forced) cancel(e);
    if (forced || !fresh) void run(key, e);
    rerender();

    return () => {
      e.subs.delete(rerender);
      if (e.subs.size === 0) {
        if (e.fetching) cancel(e);
        if (isPrivate) cache.delete(key);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce, version, enabled]);

  const e = cache.get(key);
  const own = (e?.data ?? null) as T | null;
  if (own !== null) previous.current = own;
  const showingPrevious = own === null && keepPreviousData && previous.current !== null;
  const data = showingPrevious ? previous.current : own;
  // Before the first effect runs there is no entry yet: that's a load too.
  const fetching = enabled && (e ? e.fetching : true);
  const error = e?.error ?? null;

  return {
    data,
    loading: data === null && error === null && fetching,
    fetching,
    error,
    stale: showingPrevious || (data !== null && fetching),
    reload: useCallback(() => reload(), []),
  };
}

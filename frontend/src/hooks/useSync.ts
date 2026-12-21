import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, type SyncStart } from "../api";
import { bumpDataVersion } from "./useDataVersion";

export type SyncStatusName = "idle" | "running" | "done" | "failed" | "declined";

/** Everything a sync control needs to render. */
export interface SyncState<A extends unknown[] = []> {
  status: SyncStatusName;
  /** When the last successful run finished (API timestamp) or null. */
  lastSynced: string | null;
  /** When the current run started (server's started_at, else when we asked). */
  startedAt: string | null;
  /** Failure message (failed) — the server's last_error. */
  error: string | null;
  /** Why the server declined to start (declined): "running", "cooldown", … */
  reason: string | null;
  /** Start a run. Ignored while one is running. */
  start: (...args: A) => void;
}

export interface UseSyncOptions<A extends unknown[]> {
  /** Kick a run on mount (Jira on app open). Uses `autoArgs`. */
  autoStart?: boolean;
  autoArgs?: A;
  /** Poll interval while running (ms). Slows to 3x after the first minute. */
  pollMs?: number;
  /** Stop watching after this long and report a timeout (ms). */
  maxMs?: number;
  /** After a successful run. Default: bumpDataVersion() (refetch everything). */
  onDone?: () => void;
  /** Don't read status or start anything (e.g. signed out). */
  enabled?: boolean;
}

const nowIso = () => new Date().toISOString();

/** One state machine for every background sync (Jira, Redash, content
 * issues, content requests): idle → running → done | failed, or declined.
 *
 * Reads `/meta/sync-status` row `cursorKey` on mount, so a run already in
 * progress (started from another tab, or before a reload) resumes as
 * "running" instead of letting someone start a second one. While running it
 * polls until the row leaves `running` (or its `last_synced_at` moves, for
 * servers that don't report `running`).
 *
 *     const jira = useSync("jira_backfill", (force: boolean) => api.syncJira(force),
 *                          { autoStart: true, autoArgs: [false] });
 *     <SyncControl sync={jira} label="Jira" onStart={() => jira.start(true)} />
 */
export function useSync<A extends unknown[] = []>(
  cursorKey: string,
  startFn: (...args: A) => Promise<SyncStart>,
  options: UseSyncOptions<A> = {}
): SyncState<A> {
  const { pollMs = 3000, maxMs = 30 * 60_000, enabled = true } = options;
  const [state, setState] = useState<Omit<SyncState<A>, "start">>({
    status: "idle", lastSynced: null, startedAt: null, error: null, reason: null,
  });
  const live = useRef({ running: false, stopped: false, timer: 0 as unknown as ReturnType<typeof setTimeout> });
  const opts = useRef(options);
  opts.current = options;
  const startRef = useRef(startFn);
  startRef.current = startFn;

  const read = useCallback(async () => {
    const rows = await api.syncStatus();
    return rows.find((r) => r.key === cursorKey) ?? null;
  }, [cursorKey]);

  const watch = useCallback(
    (before: string | null, startedAt: string) => {
      const l = live.current;
      l.running = true;
      const began = Date.now();
      let sawRunning = false;
      let misses = 0;
      const tick = async () => {
        if (l.stopped) return;
        try {
          const row = await read();
          misses = 0;
          if (l.stopped) return;
          if (row?.last_status === "running") sawRunning = true;
          const moved = !!row?.last_synced_at && row.last_synced_at !== before;
          const left = sawRunning && row?.last_status !== "running";
          if (row && (moved || left) && row.last_status !== "running") {
            l.running = false;
            if (row.last_status === "error") {
              setState((s) => ({ ...s, status: "failed", error: row.last_error ?? "The sync failed.", startedAt: null }));
            } else {
              setState((s) => ({ ...s, status: "done", lastSynced: row.last_synced_at, error: null, startedAt: null }));
              (opts.current.onDone ?? bumpDataVersion)();
            }
            return;
          }
        } catch {
          // A blip while polling isn't a failed sync — keep watching.
          if (++misses > 5) {
            l.running = false;
            setState((s) => ({ ...s, status: "failed", error: "Lost contact with the server while syncing." }));
            return;
          }
        }
        const elapsed = Date.now() - began;
        if (elapsed > maxMs) {
          l.running = false;
          setState((s) => ({
            ...s,
            status: "failed",
            error: "No result yet. It may still finish in the background; check back later.",
          }));
          return;
        }
        l.timer = setTimeout(tick, elapsed > 60_000 ? pollMs * 3 : pollMs);
      };
      setState((s) => ({ ...s, status: "running", startedAt, error: null, reason: null }));
      l.timer = setTimeout(tick, pollMs);
    },
    [read, pollMs, maxMs]
  );

  const start = useCallback(
    (...args: A) => {
      if (live.current.running) return;
      live.current.running = true;
      (async () => {
        let before: string | null = null;
        try {
          before = (await read())?.last_synced_at ?? null;
        } catch {
          /* status unreadable; the start call will say more */
        }
        if (live.current.stopped) return;
        try {
          const res = await startRef.current(...args);
          if (live.current.stopped) return;
          if (res.started) {
            watch(before, nowIso());
          } else if (res.reason === "running") {
            const row = await read().catch(() => null);
            watch(before, row?.started_at ?? nowIso());
          } else if (res.reason === "cooldown") {
            // Fresh already: nothing to report beyond "synced X ago".
            live.current.running = false;
            setState((s) => ({ ...s, status: "idle", reason: "cooldown" }));
          } else {
            live.current.running = false;
            setState((s) => ({ ...s, status: "declined", reason: res.reason ?? "declined" }));
          }
        } catch (e) {
          live.current.running = false;
          if (!live.current.stopped) setState((s) => ({ ...s, status: "failed", error: errorMessage(e) }));
        }
      })();
    },
    [read, watch]
  );

  useEffect(() => {
    if (!enabled) return;
    const l = live.current;
    l.stopped = false;
    read()
      .then((row) => {
        if (l.stopped) return;
        setState((s) => ({
          ...s,
          lastSynced: row?.last_synced_at ?? null,
          error: row?.last_status === "error" ? row.last_error : null,
          status: row?.last_status === "error" ? "failed" : s.status,
        }));
        if (row?.last_status === "running" && !l.running) watch(row.last_synced_at, row.started_at ?? nowIso());
        else if (opts.current.autoStart) start(...((opts.current.autoArgs ?? []) as A));
      })
      .catch(() => {
        if (!l.stopped && opts.current.autoStart) start(...((opts.current.autoArgs ?? []) as A));
      });
    return () => {
      l.stopped = true;
      l.running = false;
      clearTimeout(l.timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, cursorKey]);

  return { ...state, start };
}

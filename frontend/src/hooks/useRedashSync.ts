import { api } from "../api";
import { useSync, type SyncState } from "./useSync";

/** @deprecated thin wrapper over useSync. */
export interface RedashSync {
  syncing: boolean;
  lastSynced: string | null;
  lastError: string | null;
  /** Force a fresh sync for this exact period. */
  refresh: (from: string, to: string) => void;
  sync: SyncState<[string, string]>;
}

/** Content Health data: refreshed by a scheduled job; this reports freshness
 * and lets the tab force one. A Redash run can take a long time. */
export function useRedashSync(): RedashSync {
  const sync = useSync("redash", (from: string, to: string) => api.syncRedash({ from, to }), {
    pollMs: 5000,
    maxMs: 60 * 60_000,
  });
  return {
    syncing: sync.status === "running",
    lastSynced: sync.lastSynced,
    lastError: sync.status === "failed" ? sync.error : null,
    refresh: sync.start,
    sync,
  };
}

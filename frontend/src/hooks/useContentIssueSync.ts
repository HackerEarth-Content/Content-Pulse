import { api } from "../api";
import { useSync, type SyncState } from "./useSync";

/** @deprecated thin wrapper over useSync. */
export interface ContentIssueSync {
  syncing: boolean;
  lastSynced: string | null;
  lastError: string | null;
  refresh: () => void;
  sync: SyncState<[]>;
}

/** Content issues: refreshed by the Monday job; this reports freshness and
 * lets the tab force a full re-mirror. */
export function useContentIssueSync(): ContentIssueSync {
  const sync = useSync("content_issues", () => api.syncContentIssues(), { pollMs: 3000, maxMs: 15 * 60_000 });
  return {
    syncing: sync.status === "running",
    lastSynced: sync.lastSynced,
    lastError: sync.status === "failed" ? sync.error : null,
    refresh: sync.start,
    sync,
  };
}

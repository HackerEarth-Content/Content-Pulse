import { api } from "../api";
import { useSync, type SyncState } from "./useSync";

/** @deprecated thin wrapper over useSync — use `sync` with <SyncControl>. */
export interface JiraSync {
  syncing: boolean;
  lastSynced: string | null;
  /** Force a sync now, ignoring the cooldown. */
  refresh: () => void;
  sync: SyncState<[boolean]>;
}

/** Refresh Jira data when the dashboard opens (server may decline inside its
 * cooldown), refresh the screen when it lands. Never blocks first paint. */
export function useJiraSync(enabled: boolean): JiraSync {
  const sync = useSync("jira_backfill", (force: boolean) => api.syncJira(force), {
    enabled,
    autoStart: true,
    autoArgs: [false],
    pollMs: 2000,
    maxMs: 10 * 60_000,
  });
  return { syncing: sync.status === "running", lastSynced: sync.lastSynced, refresh: () => sync.start(true), sync };
}

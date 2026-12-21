import { parseApiDate, relativeTime } from "../format";
import { useNow } from "../hooks/useNow";
import type { SyncState } from "../hooks/useSync";
import { Icon } from "./Icon";

const REASONS: Record<string, string> = {
  running: "A sync is already running.",
  cooldown: "Synced moments ago, so it's already fresh.",
};

const elapsed = (from: string | null, now: number) => {
  const d = parseApiDate(from);
  if (!d) return "";
  const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Freshness and a way to force it, for any useSync state:
 * idle/done "Jira synced 5m ago" (ticks) · running "Syncing from Jira… 0:42"
 * · failed "Jira sync failed: <reason>" + Retry · declined "<why>".
 *
 *     <SyncControl sync={jira.sync} label="Jira" onStart={() => jira.sync.start(true)} />
 */
export function SyncControl<A extends unknown[]>({
  sync,
  label,
  onStart,
}: {
  sync: SyncState<A>;
  /** Source name, e.g. "Jira", "Redash". */
  label: string;
  /** What the button does (e.g. open a confirm dialog). Default: start(). */
  onStart?: () => void;
}) {
  const running = sync.status === "running";
  const now = useNow(running ? 1000 : 60_000);
  const start = onStart ?? (() => (sync.start as () => void)());

  let text: string;
  let tone = "";
  if (running) text = `Syncing from ${label}… ${elapsed(sync.startedAt, now)}`;
  else if (sync.status === "failed") {
    text = `${label} sync failed: ${sync.error ?? "unknown error"}`;
    tone = " is-error";
  } else if (sync.status === "declined") text = REASONS[sync.reason ?? ""] ?? `${label} didn't start a sync (${sync.reason}).`;
  else text = sync.lastSynced ? `${label} synced ${relativeTime(sync.lastSynced, now)}` : `${label} not synced yet`;

  return (
    <span className="sync">
      <span className={`sync-age${tone}`} role="status" aria-live="polite" title={text}>
        {text}
      </span>
      <button
        type="button"
        className="sync-btn"
        onClick={start}
        disabled={running}
        aria-label={sync.status === "failed" ? `Retry ${label} sync` : `Sync from ${label} now`}
        title={running ? "Sync in progress" : `Pull the latest from ${label}`}
      >
        <Icon name="refresh" size={15} className={running ? "spin" : undefined} />
      </button>
    </span>
  );
}

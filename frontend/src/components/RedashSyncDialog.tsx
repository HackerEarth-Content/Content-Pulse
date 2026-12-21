import { dmy, parseApiDate, relativeTime } from "../format";
import { Button, Dialog } from "./ui";

/** A Redash sync is up to an hour of live, sequential queries against
 * production, so it asks first and says when the scheduled 15-day job would
 * pick it up anyway. */
export function RedashSyncDialog({
  lastSynced, onClose, onConfirm,
}: { lastSynced: string | null; onClose: () => void; onConfirm: () => void }) {
  const last = parseApiDate(lastSynced);
  const next = last ? new Date(last.getTime() + 15 * 24 * 60 * 60 * 1000) : null;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Sync from Redash?"
      footer={
        <>
          <span className="topbar-spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={onConfirm}>Sync now</Button>
        </>
      }
    >
      <dl className="figures">
        <div className="figure"><dt>Last sync</dt><dd>{lastSynced ? relativeTime(lastSynced) : "Never"}</dd></div>
        <div className="figure"><dt>Next scheduled</dt><dd>{next ? dmy(next.toLocaleDateString("en-CA")) : "—"}</dd></div>
      </dl>
      <p className="hint">
        This runs many slow live queries and can take up to an hour. The scheduled job will pick it up
        on its own, so only sync now if you need this month's numbers sooner. It keeps running if you
        leave the page.
      </p>
    </Dialog>
  );
}

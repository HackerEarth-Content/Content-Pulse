import { useRef, useState } from "react";
import { errorMessage } from "../api";
import { Icon } from "./Icon";
import { useToast } from "./Toast";

/** A download that says it's working and says why it failed.
 *
 *     <ExportButton onExport={() => api.exportOverview(params)} />
 *
 * Busy while the file is fetched (a second click is ignored); a failure
 * shows an error toast with the server's reason and a Retry. */
export function ExportButton({
  onExport,
  label = "Export",
  busyLabel = "Exporting…",
}: {
  onExport: () => Promise<void>;
  label?: string;
  busyLabel?: string;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const run = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await onExport();
    } catch (e) {
      toast.error(`Export failed: ${errorMessage(e)}`, { retry: run });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <button type="button" className="btn-secondary" onClick={run} disabled={busy} aria-busy={busy || undefined}>
      {busy ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="download" />} {busy ? busyLabel : label}
    </button>
  );
}

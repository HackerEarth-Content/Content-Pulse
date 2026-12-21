import { useEffect, useState } from "react";

/** `Date.now()` that re-renders every `intervalMs` (default 60s), so relative
 * times ("synced 5m ago") keep ticking instead of freezing at render time.
 * Pass `enabled = false` to stop the timer. */
export function useNow(intervalMs = 60_000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs, enabled]);
  return now;
}

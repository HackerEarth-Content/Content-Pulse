import { useCallback, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { usePaneActive } from "./usePane";

/** A piece of page state that lives in the URL query (`?key=value`), so it
 * survives reload, can be linked, and — unlike a useState initialiser —
 * follows the URL when a link lands on an already-open (kept-alive) tab.
 *
 *     const [status, setStatus] = useUrlState("status", "");
 *     const [page, setPage] = useUrlState("page", "1");   // parse numbers yourself
 *
 * Setting the default value removes the key. Writes replace the history entry
 * unless `{ push: true }`. An empty `key` is inert (returns the default). */
export function useUrlState<T extends string>(
  key: string,
  fallback: T
): [T, (value: T | null, opts?: { push?: boolean }) => void] {
  const [params, setParams] = useSearchParams();
  const active = usePaneActive();
  const frozen = useRef<T>(fallback);

  if (active && key) frozen.current = (params.get(key) as T | null) ?? fallback;
  const value = key ? frozen.current : fallback;

  const set = useCallback(
    (next: T | null, opts?: { push?: boolean }) => {
      if (!key || !active) return;
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          if (next === null || next === fallback || next === "") p.delete(key);
          else p.set(key, next);
          return p;
        },
        { replace: !opts?.push }
      );
    },
    [key, active, fallback, setParams]
  );

  return [value, set];
}

/** Set several URL keys in one navigation (e.g. a filter change that also
 * resets `page`). `null`/"" deletes the key. */
export function useSetUrlParams(): (values: Record<string, string | null>, opts?: { push?: boolean }) => void {
  const [, setParams] = useSearchParams();
  const active = usePaneActive();
  return useCallback(
    (values, opts) => {
      if (!active) return;
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(values)) {
            if (v === null || v === "") p.delete(k);
            else p.set(k, v);
          }
          return p;
        },
        { replace: !opts?.push }
      );
    },
    [active, setParams]
  );
}

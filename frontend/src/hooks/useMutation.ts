import { useCallback, useRef, useState } from "react";
import { ApiError, friendlyMessage } from "../api";
import { useToast } from "../components/Toast";
import { invalidate, type CacheKey } from "./useApi";

export interface MutationOptions<A extends unknown[], R, C> {
  /** Apply the change to the screen before the request (e.g. via `mutate()`).
   * Whatever it returns is handed to `rollback` if the request fails. */
  onOptimistic?: (...args: A) => C;
  /** Undo `onOptimistic` after a failure. */
  rollback?: (context: C, ...args: A) => void;
  onSuccess?: (result: R, ...args: A) => void;
  onError?: (error: ApiError, ...args: A) => void;
  /** Cache prefixes to refetch after success (scoped, not the whole app). */
  invalidates?: CacheKey[];
  /** Toast on success. Omit for silent saves (inline edits). */
  successToast?: string | ((result: R, ...args: A) => string);
  /** Error toast copy (default: the friendly API message). `false` = no
   * toast — the caller renders the error inline instead. */
  errorToast?: string | false;
}

export interface Mutation<A extends unknown[], R> {
  /** Run it. A call while one is in flight is ignored (resolves undefined) —
   * no double submits. Never throws: failures land in `error`. */
  run: (...args: A) => Promise<R | undefined>;
  pending: boolean;
  error: ApiError | null;
  reset: () => void;
}

/** A write with an in-flight guard, optimistic update + rollback, scoped
 * invalidation and toasts (error toasts carry a Retry).
 *
 *     const save = useMutation((id: number, s: Status) => api.patchItem(id, { status: s }), {
 *       onOptimistic: (id, s) => mutate(key, (rows) => ...),   // returns previous rows
 *       rollback: (prev) => mutate(key, prev),
 *       invalidates: ["work-log"],
 *     });
 *     <Button loading={save.pending} onClick={() => save.run(item.id, "closed")}>Done</Button>
 */
export function useMutation<A extends unknown[], R, C = unknown>(
  fn: (...args: A) => Promise<R>,
  options: MutationOptions<A, R, C> = {}
): Mutation<A, R> {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const inFlight = useRef(false);
  const latest = useRef({ fn, options });
  latest.current = { fn, options };

  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setPending(true);
      setError(null);
      const { fn: call, options: o } = latest.current;
      const context = o.onOptimistic?.(...args) as C;
      try {
        const result = await call(...args);
        o.invalidates?.forEach((k) => invalidate(k));
        o.onSuccess?.(result, ...args);
        if (o.successToast) {
          toast.success(typeof o.successToast === "function" ? o.successToast(result, ...args) : o.successToast);
        }
        return result;
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(0, "network", friendlyMessage(0, "network", String(e)));
        if (o.rollback) o.rollback(context, ...args);
        setError(err);
        o.onError?.(err, ...args);
        if (o.errorToast !== false) {
          toast.error(o.errorToast ?? err.message, { retry: () => void run(...args) });
        }
        return undefined;
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
    [toast]
  );

  return { run, pending, error, reset: useCallback(() => setError(null), []) };
}

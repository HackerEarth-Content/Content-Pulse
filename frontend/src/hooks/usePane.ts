import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

/** Which route pane a component renders in. Kept-alive tabs stay mounted
 * while hidden; `active` is false then, so they stop following a URL that
 * belongs to the page on screen. Outside the shell: `{ path: "", active: true }`. */
export const PaneContext = createContext<{ path: string; active: boolean }>({ path: "", active: true });
export const usePane = () => useContext(PaneContext);
export const usePaneActive = () => useContext(PaneContext).active;

/* Panes with unsaved input. The keep-alive LRU never evicts these, and the
 * browser asks before closing/reloading while any exist. */
const dirty = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();
const emit = () => {
  snapshot = new Set(dirty);
  listeners.forEach((l) => l());
};

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (dirty.size === 0) return;
  e.preventDefault();
  e.returnValue = "";
}
window.addEventListener("beforeunload", onBeforeUnload);

/** Mark this pane as holding unsaved work while `isDirty` is true:
 * exempt from keep-alive eviction, and closing the tab asks first.
 *
 *     useDirtyGuard(rows.some((r) => r.text !== ""));
 */
export function useDirtyGuard(isDirty: boolean): void {
  const { path } = usePane();
  const id = path || "~global";
  useEffect(() => {
    if (!isDirty) return;
    dirty.add(id);
    emit();
    return () => {
      dirty.delete(id);
      emit();
    };
  }, [isDirty, id]);
}

/** The set of pane paths currently dirty (re-renders on change). */
export function useDirtyPanes(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot
  );
}

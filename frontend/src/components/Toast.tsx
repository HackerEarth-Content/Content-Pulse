import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

export type ToastTone = "success" | "error" | "info";

export interface ToastOptions {
  tone?: ToastTone;
  message: ReactNode;
  /** One action button: "Undo", "Retry", "View"… Clicking it dismisses. */
  action?: { label: string; onClick: () => void };
  /** ms before auto-dismiss; 0 keeps it until closed. Default 5s, 8s with an action. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
}

export interface ToastApi {
  /** Show a toast; returns its id (for dismiss). */
  show: (t: ToastOptions) => number;
  success: (message: ReactNode, opts?: { undo?: () => void; action?: ToastOptions["action"] }) => number;
  error: (message: ReactNode, opts?: { retry?: () => void }) => number;
  dismiss: (id: number) => void;
}

const noop: ToastApi = { show: () => 0, success: () => 0, error: () => 0, dismiss: () => undefined };
const Ctx = createContext<ToastApi>(noop);

/** Transient feedback: "Saved", "Deleted — Undo", "Couldn't save — Retry".
 * Persistent page state belongs in `<Banner>` instead. Outside a provider
 * (e.g. on Login) every call is a no-op. */
export const useToast = (): ToastApi => useContext(Ctx);

let nextId = 1;

/** Mount once near the root. Renders a polite live region (errors use
 * role=alert) bottom-right, at most 3 toasts. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((t) => t.id !== id));
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);

  const show = useCallback(
    (t: ToastOptions) => {
      const id = nextId++;
      setItems((list) => [...list.slice(-2), { ...t, id }]);
      const ms = t.duration ?? (t.action ? 8000 : 5000);
      if (ms > 0) timers.current.set(id, setTimeout(() => dismiss(id), ms));
      return id;
    },
    [dismiss]
  );

  useEffect(() => {
    const all = timers.current;
    return () => all.forEach(clearTimeout);
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      show,
      dismiss,
      success: (message, opts) =>
        show({
          tone: "success",
          message,
          action: opts?.undo ? { label: "Undo", onClick: opts.undo } : opts?.action,
        }),
      error: (message, opts) =>
        show({
          tone: "error",
          message,
          action: opts?.retry ? { label: "Retry", onClick: opts.retry } : undefined,
          duration: 8000,
        }),
    }),
    [show, dismiss]
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone ?? "info"}`} role={t.tone === "error" ? "alert" : undefined}>
            <Icon name={t.tone === "error" ? "warning" : t.tone === "success" ? "check" : "info"} />
            <span className="toast-body">{t.message}</span>
            {t.action ? (
              <button
                className="btn-secondary btn-sm"
                onClick={() => {
                  dismiss(t.id);
                  t.action!.onClick();
                }}
              >
                {t.action.label}
              </button>
            ) : null}
            <button className="btn-quiet" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

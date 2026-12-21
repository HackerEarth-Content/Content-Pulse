import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** A modal on the native <dialog> (focus trap, top layer, inert page for
 * free). Named by its title (aria-labelledby); Esc, the close button and a
 * backdrop click all go through `onClose`; focus returns to whatever opened
 * it. With `dirty`, closing asks "Discard changes?" first instead of losing
 * what was typed.
 *
 *     <Dialog open={editing} onClose={() => setEditing(false)} title="Edit link" dirty={changed}
 *             footer={<><Button onClick={…}>Cancel</Button><Button variant="primary" type="submit" form="f">Save</Button></>}>
 *       <Form id="f" onSubmit={save}>…</Form>
 *     </Dialog>
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  dirty = false,
  wide = false,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Unsaved input inside — confirm before discarding. */
  dirty?: boolean;
  wide?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<Element | null>(null);
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      trigger.current = document.activeElement;
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
    if (!open) {
      setConfirming(false);
      const t = trigger.current as HTMLElement | null;
      trigger.current = null;
      if (t && typeof t.focus === "function" && document.contains(t)) t.focus();
    }
  }, [open]);

  // Unmounting while open (e.g. route change) still hands focus back.
  useEffect(
    () => () => {
      const t = trigger.current as HTMLElement | null;
      if (t && typeof t.focus === "function" && document.contains(t)) t.focus();
    },
    []
  );

  const requestClose = useCallback(() => {
    if (dirty && !confirming) setConfirming(true);
    else onClose();
  }, [dirty, confirming, onClose]);

  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? " dialog-wide" : ""}${className ? ` ${className}` : ""}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) requestClose();
      }}
    >
      {open ? (
        <>
          <div className="dialog-head">
            <h2 className="dialog-title" id={titleId}>
              {title}
            </h2>
            <button type="button" className="btn-quiet" aria-label="Close" onClick={requestClose}>
              <Icon name="close" />
            </button>
          </div>
          {confirming ? (
            <div className="banner banner-warn" role="alert">
              <Icon name="warning" />
              <div className="banner-body">Discard your changes?</div>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setConfirming(false)}>
                Keep editing
              </button>
              <button type="button" className="btn-secondary btn-sm btn-danger" onClick={onClose}>
                Discard
              </button>
            </div>
          ) : null}
          {children}
          {footer ? <div className="dialog-foot">{footer}</div> : null}
        </>
      ) : null}
    </dialog>
  );
}

/** A yes/no question, replacing window.confirm(). `danger` styles the confirm
 * action destructively; `busy` shows progress while it runs. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: ReactNode;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? "btn btn-danger" : "btn btn-primary"}
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
            autoFocus
          >
            {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
            {confirmLabel}
          </button>
        </>
      }
    >
      {message ? <p className="muted" style={{ margin: 0 }}>{message}</p> : null}
    </Dialog>
  );
}

interface ConfirmRequest {
  title: ReactNode;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

/** Promise-based drop-in for `window.confirm()`:
 *
 *     const [confirm, confirmEl] = useConfirm();
 *     if (await confirm({ title: "Remove this link?", danger: true, confirmLabel: "Remove" })) …
 *     return <>…{confirmEl}</>;
 */
export function useConfirm(): [(req: ConfirmRequest) => Promise<boolean>, ReactNode] {
  const [req, setReq] = useState<(ConfirmRequest & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback(
    (r: ConfirmRequest) => new Promise<boolean>((resolve) => setReq({ ...r, resolve })),
    []
  );
  const done = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };
  const el = (
    <ConfirmDialog
      open={req !== null}
      title={req?.title ?? ""}
      message={req?.message}
      confirmLabel={req?.confirmLabel}
      danger={req?.danger}
      onConfirm={() => done(true)}
      onCancel={() => done(false)}
    />
  );
  return [confirm, el];
}

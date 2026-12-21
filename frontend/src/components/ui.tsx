/* Shared primitives — the HackerEarth kit as components. Import from here:
 *
 *   Button, Field, Select, TextArea, Form          (forms; Enter submits)
 *   PageHeader, SectionHeading, Eyebrow, Card       (structure; real headings)
 *   Stat / StatTile, Banner, EmptyState, Skeleton   (content)
 *   Async                                           (loading / error / empty / stale)
 *   StatusPill, KindPill, BarList                   (data bits)
 *
 * Larger primitives live in their own files and are re-exported here:
 * Dialog, ConfirmDialog, useConfirm, Tabs, Segmented, DataTable, ExportButton,
 * SyncControl, Icon, Toast. */

import { useId } from "react";
import type {
  ButtonHTMLAttributes,
  FormEvent,
  FormHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { num, statusLabel } from "../format";
import type { Status } from "../types";
import { CompassMark, Icon, type IconName } from "./Icon";

export { Icon, CompassMark } from "./Icon";
export type { IconName } from "./Icon";
export { Dialog, ConfirmDialog, useConfirm } from "./Dialog";
export { Tabs, Segmented } from "./Tabs";
export { DataTable } from "./DataTable";
export type { Column } from "./DataTable";
export { ExportButton } from "./ExportButton";
export { SyncControl } from "./SyncControl";
export { ToastProvider, useToast } from "./Toast";

/* ── buttons ──────────────────────────────────────────────────────────────── */

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary = orange CTA, one per view (the page's main action).
   * secondary = text + underline. quiet = icon/utility button. */
  variant?: "primary" | "secondary" | "quiet";
  size?: "md" | "sm";
  /** Shows a spinner, sets aria-busy and blocks clicks. */
  loading?: boolean;
  icon?: IconName;
  danger?: boolean;
}

/** The kit's buttons. An icon-only quiet button needs `aria-label`. */
export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  danger,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = [
    variant === "primary" ? "btn btn-primary" : variant === "quiet" ? "btn-quiet" : "btn-secondary",
    size === "sm" ? "btn-sm" : "",
    danger ? "btn-danger" : "",
    variant === "quiet" && children ? "with-label" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type={type}
      className={cls}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="btn-spinner" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

/* ── form fields ──────────────────────────────────────────────────────────── */

interface FieldChrome {
  label: ReactNode;
  hint?: ReactNode;
  /** Inline error; also sets aria-invalid. */
  error?: string | null;
  /** Hide the label visually (still announced). */
  hideLabel?: boolean;
  wrapClassName?: string;
}

function useFieldIds(id?: string) {
  const auto = useId();
  const base = id ?? auto;
  return { id: base, hint: `${base}-hint`, error: `${base}-error` };
}

function Chrome({
  ids,
  label,
  hint,
  error,
  hideLabel,
  wrapClassName,
  children,
}: FieldChrome & { ids: ReturnType<typeof useFieldIds>; children: ReactNode }) {
  return (
    <div className={`field-wrap${wrapClassName ? ` ${wrapClassName}` : ""}`}>
      <label className={hideLabel ? "label visually-hidden" : "label"} htmlFor={ids.id}>
        {label}
      </label>
      {children}
      {error ? (
        <span className="field-error" id={ids.error}>
          {error}
        </span>
      ) : hint ? (
        <span className="field-hint" id={ids.hint}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

const describedBy = (ids: ReturnType<typeof useFieldIds>, hint: unknown, error: unknown) =>
  error ? ids.error : hint ? ids.hint : undefined;

/** Labelled text input. Every input on a page should be one of these (or
 * carry its own visible <label>). */
export function Field({ label, hint, error, hideLabel, wrapClassName, id, className, ...input }: FieldChrome & InputHTMLAttributes<HTMLInputElement>) {
  const ids = useFieldIds(id);
  return (
    <Chrome ids={ids} label={label} hint={hint} error={error} hideLabel={hideLabel} wrapClassName={wrapClassName}>
      <input
        id={ids.id}
        className={`field${className ? ` ${className}` : ""}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error)}
        {...input}
      />
    </Chrome>
  );
}

/** Labelled <select>. Pass <option>s as children. */
export function Select({ label, hint, error, hideLabel, wrapClassName, id, className, children, ...select }: FieldChrome & SelectHTMLAttributes<HTMLSelectElement>) {
  const ids = useFieldIds(id);
  return (
    <Chrome ids={ids} label={label} hint={hint} error={error} hideLabel={hideLabel} wrapClassName={wrapClassName}>
      <select
        id={ids.id}
        className={`field${className ? ` ${className}` : ""}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error)}
        {...select}
      >
        {children}
      </select>
    </Chrome>
  );
}

/** Labelled <textarea>. */
export function TextArea({ label, hint, error, hideLabel, wrapClassName, id, className, ...area }: FieldChrome & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ids = useFieldIds(id);
  return (
    <Chrome ids={ids} label={label} hint={hint} error={error} hideLabel={hideLabel} wrapClassName={wrapClassName}>
      <textarea
        id={ids.id}
        className={`field${className ? ` ${className}` : ""}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error)}
        {...area}
      />
    </Chrome>
  );
}

/** A real <form>, so Enter submits. `onSubmit` gets no event — default is
 * already prevented. Put the primary action in as `<Button type="submit">`. */
export function Form({
  onSubmit,
  children,
  ...rest
}: Omit<FormHTMLAttributes<HTMLFormElement>, "onSubmit"> & { onSubmit: () => void }) {
  return (
    <form
      {...rest}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

/* ── structure ────────────────────────────────────────────────────────────── */

/** Compass mark + optional `[ 01 ]` index + a short tracked mono label.
 * 2–5 words; a label, not a sentence. */
export function Eyebrow({ index, children, mark = true }: { index?: number; children: ReactNode; mark?: boolean }) {
  return (
    <span className="eyebrow">
      {mark ? <CompassMark /> : null}
      {index !== undefined ? <span className="eyebrow-index">[ {String(index).padStart(2, "0")} ]</span> : null}
      <span>{children}</span>
    </span>
  );
}

/** Wrap one phrase of a string title in <em> (rendered orange, same weight). */
function emphasise(title: ReactNode, emphasis?: string): ReactNode {
  if (typeof title !== "string" || !emphasis) return title;
  const at = title.indexOf(emphasis);
  if (at < 0) return title;
  return (
    <>
      {title.slice(0, at)}
      <em>{emphasis}</em>
      {title.slice(at + emphasis.length)}
    </>
  );
}

/** The page's one <h1>. `emphasis` (a substring of a string title) turns
 * orange — one phrase, page titles only. `period` is a slot for the range
 * control; `actions` for the page's buttons. */
export function PageHeader({
  title,
  emphasis,
  eyebrow,
  lead,
  actions,
  period,
}: {
  title: ReactNode;
  emphasis?: string;
  eyebrow?: ReactNode;
  lead?: ReactNode;
  actions?: ReactNode;
  period?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow ? typeof eyebrow === "string" ? <Eyebrow>{eyebrow}</Eyebrow> : eyebrow : null}
        <h1 className="page-title">{emphasise(title, emphasis)}</h1>
        {lead ? <p className="page-lead">{lead}</p> : null}
      </div>
      {period || actions ? (
        <div className="page-header-actions">
          {period}
          {actions}
        </div>
      ) : null}
    </header>
  );
}

/** A section's <h2>, followed by a hairline and an optional action.
 * `color` is accepted for backward compatibility and ignored. */
export function SectionHeading({
  title,
  action,
  eyebrow,
  index,
  id,
}: {
  title: ReactNode;
  /** @deprecated ignored — the kit has no coloured section dots. */
  color?: string;
  action?: ReactNode;
  eyebrow?: string;
  index?: number;
  id?: string;
}) {
  return (
    <div className="section-heading">
      <div className="section-heading-text">
        {eyebrow ? <Eyebrow index={index}>{eyebrow}</Eyebrow> : null}
        <h2 className="section-title" id={id}>
          {title}
        </h2>
      </div>
      <span className="section-rule" />
      {action}
    </div>
  );
}

/** White card, hairline border. `title` renders as an <h3>. */
export function Card({
  title,
  sub,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`card${className ? ` ${className}` : ""}`}>
      {title || sub || action ? (
        <div className="card-head">
          <div>
            {title ? <h3 className="card-title">{title}</h3> : null}
            {sub ? <div className="card-sub">{sub}</div> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/* ── stats ────────────────────────────────────────────────────────────────── */

/** A kit stat: tick-frame top edge, big display number, muted unit, one-line
 * mono label, optional dashed-baseline sub line. Max 4 per row. Pass
 * `onClick` to make it a pressable filter (aria-pressed via `pressed`). */
export function Stat({
  value,
  unit,
  label,
  sub,
  index,
  onClick,
  pressed,
  className,
}: {
  value: ReactNode;
  unit?: string;
  label: ReactNode;
  sub?: ReactNode;
  index?: number;
  onClick?: () => void;
  pressed?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <span className="stat-frame" aria-hidden="true" />
      {index !== undefined ? <span className="stat-index">{String(index).padStart(2, "0")}</span> : null}
      <div className="stat-value">
        {typeof value === "number" ? num(value) : value}
        {unit ? <span className="stat-unit">{unit}</span> : null}
      </div>
      <span className="stat-label">{label}</span>
      {sub ? <div className="stat-sub">{sub}</div> : null}
    </>
  );
  const cls = `stat${className ? ` ${className}` : ""}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={pressed}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** @deprecated use <Stat>. Kept for existing pages; `accent` is ignored. */
export function StatTile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode; accent?: string }) {
  return <Stat label={label} value={value} sub={sub} />;
}

export const StatusPill = ({ status }: { status: Status }) => (
  <span className={`pill pill-${status}`}>{statusLabel(status)}</span>
);

export const KindPill = ({ kind }: { kind: string }) => (
  <span className={`pill pill-${kind}`}>{kind === "plan" ? "Plan" : "Update"}</span>
);

/* ── states ───────────────────────────────────────────────────────────────── */

export function Skeleton({ rows = 3, height = 44 }: { rows?: number; height?: number }) {
  return (
    <div style={{ display: "grid", gap: 8 }} aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" style={{ height }} />
      ))}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-title">{title}</span>
      {hint}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

const BANNER_ICON: Record<string, IconName> = { error: "warning", warn: "warning", success: "check", info: "info" };

/** Persistent page state (not transient feedback — that's a toast). Errors
 * are announced assertively (role=alert), the rest politely (role=status). */
export function Banner({
  tone = "info",
  children,
  action,
}: {
  tone?: "info" | "warn" | "error" | "success";
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`banner banner-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={BANNER_ICON[tone]} />
      <div className="banner-body">{children}</div>
      {action}
    </div>
  );
}

/** Loading, error, empty and stale — every fetch's states, in one place.
 * Spread a useApi result straight in: `<Async {...members}>{(rows) => …}</Async>`.
 * - first load → skeleton
 * - error with no data → banner + Retry
 * - error with data (a failed refetch) → small chip + Retry, data kept
 * - refetching over old data → content dimmed with a progress hairline */
export function Async<T>({
  loading,
  error,
  data,
  empty,
  skeleton,
  stale,
  reload,
  children,
}: {
  loading: boolean;
  error: { message: string } | null;
  data: T | null;
  empty?: { title: string; hint?: string };
  skeleton?: ReactNode;
  stale?: boolean;
  reload?: () => void;
  fetching?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (loading) return <>{skeleton ?? <Skeleton />}</>;
  const retry = reload ? (
    <Button variant="secondary" size="sm" icon="refresh" onClick={reload}>
      Retry
    </Button>
  ) : undefined;
  if (error && data === null)
    return (
      <Banner tone="error" action={retry}>
        {error.message}
      </Banner>
    );
  if (data === null || (Array.isArray(data) && data.length === 0))
    return <EmptyState title={empty?.title ?? "Nothing here yet"} hint={empty?.hint} />;
  return (
    <>
      {error ? (
        <div className="async-error-chip" role="alert">
          Couldn't refresh: {error.message}
          {retry}
        </div>
      ) : null}
      {/* display: contents, so grid/flex parents still see the children. */}
      <div className={stale ? "async-region async-stale" : "async-region"} aria-busy={stale || undefined}>
        {children(data)}
      </div>
    </>
  );
}

export function BarList({
  items,
  max,
}: {
  items: { label: string; value: number; color?: string }[];
  max?: number;
}) {
  const ceiling = max ?? Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="bar-list">
      {items.map((item) => (
        <div className="bar-row" key={item.label}>
          <div>
            <div className="bar-label" title={item.label}>
              {item.label}
            </div>
            <div className="bar-track">
              <div
                className="bar-fill"
                style={{
                  width: `${(item.value / ceiling) * 100}%`,
                  background: item.color ?? "var(--accent)",
                }}
              />
            </div>
          </div>
          <div className="bar-value">{num(item.value)}</div>
        </div>
      ))}
    </div>
  );
}

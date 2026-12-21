import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { useUrlState } from "../hooks/useUrlState";

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
}

/** Arrow/Home/End move focus *and* selection; only the selected item is in
 * the tab order (roving tabindex). */
function useRoving<V extends string>(items: TabItem<V>[], value: V, onChange: (v: V) => void) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent) => {
    const enabled = items.map((t, i) => (t.disabled ? -1 : i)).filter((i) => i >= 0);
    const at = enabled.indexOf(items.findIndex((t) => t.value === value));
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = enabled[(at + 1) % enabled.length];
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = enabled[(at - 1 + enabled.length) % enabled.length];
    else if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    if (next < 0) return;
    e.preventDefault();
    onChange(items[next].value);
    refs.current[next]?.focus();
  };
  return { refs, onKeyDown };
}

/** Resolve controlled `value`, or URL-backed `?param=`, or a local default. */
function useTabValue<V extends string>(
  items: TabItem<V>[],
  value: V | undefined,
  onChange: ((v: V) => void) | undefined,
  param: string | undefined
): [V, (v: V) => void] {
  const fallback = items[0]?.value ?? ("" as V);
  const [url, setUrl] = useUrlState(param ?? "", fallback);
  const [local, setLocal] = useState<V>(fallback);
  if (value !== undefined) return [value, (v) => onChange?.(v)];
  if (param) {
    const valid = items.some((t) => t.value === url) ? (url as V) : fallback;
    return [valid, (v) => { setUrl(v); onChange?.(v); }];
  }
  return [local, (v) => { setLocal(v); onChange?.(v); }];
}

/** A tab strip (role=tablist). Controlled via `value`/`onChange`, or pass
 * `param="tab"` to keep the selection in the URL (`?tab=`) so it survives
 * reload and links. Render the panel yourself with `id={`${idBase}-panel`}`
 * if you want aria-controls wired: pass the same `idBase`.
 *
 *     <Tabs items={[{value:"setter",label:"By setter"},{value:"status",label:"Status detail"}]} param="tab" />
 */
export function Tabs<V extends string>({
  items,
  value,
  onChange,
  param,
  label,
  idBase,
}: {
  items: TabItem<V>[];
  value?: V;
  onChange?: (v: V) => void;
  param?: string;
  /** Accessible name for the strip. */
  label?: string;
  idBase?: string;
}) {
  const [current, set] = useTabValue(items, value, onChange, param);
  const { refs, onKeyDown } = useRoving(items, current, set);
  const ink = useInk(refs, items.findIndex((t) => t.value === current), items.length);
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      <span className="tab-ink" aria-hidden="true" style={ink} />
      {items.map((t, i) => (
        <button
          key={t.value}
          ref={(el) => (refs.current[i] = el)}
          type="button"
          role="tab"
          className="tab"
          id={idBase ? `${idBase}-tab-${t.value}` : undefined}
          aria-controls={idBase ? `${idBase}-panel` : undefined}
          aria-selected={t.value === current}
          tabIndex={t.value === current ? 0 : -1}
          disabled={t.disabled}
          onClick={() => set(t.value)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** A compact single-choice control (role=radiogroup) — period presets, units,
 * status. Same value/URL options as Tabs. */
export function Segmented<V extends string>({
  items,
  value,
  onChange,
  param,
  label,
}: {
  items: TabItem<V>[];
  value?: V;
  onChange?: (v: V) => void;
  param?: string;
  label: string;
}) {
  const [current, set] = useTabValue(items, value, onChange, param);
  const { refs, onKeyDown } = useRoving(items, current, set);
  return (
    <div className="segmented" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((t, i) => (
        <button
          key={t.value}
          ref={(el) => (refs.current[i] = el)}
          type="button"
          role="radio"
          className="segment"
          aria-checked={t.value === current}
          tabIndex={t.value === current ? 0 : -1}
          disabled={t.disabled}
          onClick={() => set(t.value)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Position of the sliding underline under the selected tab, kept in step
 * with resizes (labels wrap, counts change). */
function useInk(
  refs: React.MutableRefObject<(HTMLButtonElement | null)[]>,
  index: number,
  count: number
): React.CSSProperties {
  const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0 });
  useLayoutEffect(() => {
    const el = refs.current[index];
    if (!el) return;
    const place = () =>
      setStyle({ opacity: 1, width: el.offsetWidth, transform: `translateX(${el.offsetLeft}px)` });
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [refs, index, count]);
  return style;
}

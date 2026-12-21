import type { ReactNode } from "react";
import { Button, Select } from "./ui";

export interface PeriodOption {
  value: string;
  label: string;
}

/** ‹ This week › plus a "Jump to" select — one period at a time instead of a
 * strip of every period that ever existed. `options` are newest first. */
export function PeriodStepper({
  options,
  value,
  onChange,
  display,
  noun,
  children,
}: {
  options: PeriodOption[];
  value: string;
  onChange: (value: string) => void;
  /** What the stepper shows: "This week", "Last month", "14 Dec – 20 Dec". */
  display: string;
  /** "week" / "month", for labels. */
  noun: string;
  children?: ReactNode;
}) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div className="period-bar">
      <div className="stepper" role="group" aria-label={`Choose ${noun}`}>
        <Button
          variant="quiet"
          icon="chevron-left"
          aria-label={`Previous ${noun}`}
          disabled={i < 0 || i >= options.length - 1}
          onClick={() => onChange(options[i + 1].value)}
        />
        <span className="stepper-label" aria-live="polite">
          {display}
        </span>
        <Button
          variant="quiet"
          icon="chevron-right"
          aria-label={`Next ${noun}`}
          disabled={i <= 0}
          onClick={() => onChange(options[i - 1].value)}
        />
      </div>
      <Select label={`Jump to ${noun}`} hideLabel value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      {children}
    </div>
  );
}

/** The last day of the month an ISO date falls in. */
export function monthEnd(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Months from `first` (YYYY-MM-01) to the month of `today`, newest first. */
export function monthsSince(first: string, today: string): string[] {
  const out: string[] = [];
  let [y, m] = today.split("-").map(Number);
  for (;;) {
    const iso = `${y}-${String(m).padStart(2, "0")}-01`;
    if (iso < first) break;
    out.push(iso);
    if (--m === 0) {
      m = 12;
      y--;
    }
  }
  return out;
}

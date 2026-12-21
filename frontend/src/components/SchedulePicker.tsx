import { useId, useState } from "react";
import { dmyTime } from "../format";

/** Local `YYYY-MM-DDTHH:MM`, the format `datetime-local` speaks. Built from
 * local parts: `toISOString()` is UTC and would shift the minimum by the offset. */
function localStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** When an entry should reach Jira and Slack: now, or held for a time.
 *
 * `value` is an offset-aware ISO time (or "" for now). `onChange(iso, valid)`
 * reports `valid=false` while "at a time" is picked without a usable future
 * time, so the caller can block submit instead of silently posting now. */
export function SchedulePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (iso: string, valid: boolean) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(value !== "");
  // What the person typed, in their browser's local time.
  const [local, setLocal] = useState(() => (value ? localStamp(new Date(value)) : ""));

  const at = local ? new Date(local) : null;
  const past = at !== null && at.getTime() <= Date.now();
  const error = !custom ? null : !local ? "Pick a time." : past ? "That time has passed. Pick a later one." : null;

  const chooseNow = () => {
    setCustom(false);
    onChange("", true);
  };
  const chooseCustom = () => {
    setCustom(true);
    const ok = at !== null && !past;
    onChange(ok ? at!.toISOString() : "", ok);
  };
  const type = (next: string) => {
    setLocal(next);
    const d = next ? new Date(next) : null;
    const ok = d !== null && !Number.isNaN(d.getTime()) && d.getTime() > Date.now();
    onChange(ok ? d!.toISOString() : "", ok);
  };

  return (
    <fieldset className="schedule">
      <legend className="label">When should this go out?</legend>

      <div className="schedule-options">
        <label className={`schedule-option${!custom ? " selected" : ""}`}>
          <input type="radio" name={`${id}-when`} checked={!custom} onChange={chooseNow} />
          <span>
            <span className="schedule-option-label">Post now</span>
            <span className="muted">Goes out as soon as you save</span>
          </span>
        </label>
        <label className={`schedule-option${custom ? " selected" : ""}`}>
          <input type="radio" name={`${id}-when`} checked={custom} onChange={chooseCustom} />
          <span>
            <span className="schedule-option-label">At a specific time</span>
            <span className="muted">Choose the date and time</span>
          </span>
        </label>
      </div>

      {custom ? (
        <div className="schedule-custom">
          <label className="label" htmlFor={`${id}-at`}>Date and time</label>
          <input
            id={`${id}-at`}
            className="field"
            type="datetime-local"
            value={local}
            min={localStamp(new Date())}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-summary`}
            onChange={(e) => type(e.target.value)}
          />
        </div>
      ) : null}

      <p id={`${id}-summary`} className={error ? "field-error" : "schedule-summary"} aria-live="polite">
        {error ?? (custom && at ? `Held until ${dmyTime(at.toISOString())} IST.` : "Nothing is held back. This posts straight away.")}
      </p>
    </fieldset>
  );
}

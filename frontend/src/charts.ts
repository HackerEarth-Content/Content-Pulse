/** Chart colour and shared chart config (kit A5).
 *
 * - Series identity = ONE accent at 100 / 60 / 30% intensity (navy on cream,
 *   lifted navy on dark), labelled on the chart; at most 3 series. More parts
 *   than that is a ranked bar with written labels.
 * - Status = the state colours only (success / warning / error).
 * - Orange (`--cta`) only for "act on this" — never a category.
 * - Animation is off under prefers-reduced-motion (`useReducedMotion`).
 */

import { useEffect, useState } from "react";


/** Series identity, strongest first. */
export const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"] as const;
/** @deprecated name kept for existing imports — same as SERIES. */
export const CATEGORICAL = SERIES;

/** Status colours for charts that encode state. */
export const STATE = {
  success: "var(--state-success)",
  warning: "var(--state-warning)",
  error: "var(--state-error)",
  neutral: "var(--text-muted)",
} as const;

/** The one "act on this" colour. */
export const ACTION = "var(--cta)";

/** A single-hue ramp for magnitude (heatmaps, ranked bars). */
export const ORDINAL = ["var(--ord-2)", "var(--ord-3)", "var(--ord-4)", "var(--ord-5)"] as const;

export const MUTED = "var(--text-muted)";

/** Colour follows the entity, never its rank — a filter that drops a series
 * must not repaint the survivors. Unknown keys get the muted colour. */
const FIXED: Record<string, string> = {
  content_task: SERIES[0],
  content_request: SERIES[1],
  content_assessment: SERIES[2],
};

export const colourFor = (key: string, index = 0): string => FIXED[key] ?? SERIES[index] ?? MUTED;

/** Ordinal shade by position — the label identifies the row; colour is only
 * magnitude. */
export const shadeFor = (index: number, total: number): string =>
  ORDINAL[
    ORDINAL.length - 1 -
      Math.min(ORDINAL.length - 1, Math.round((index / Math.max(1, total - 1)) * (ORDINAL.length - 1)))
  ];

export const TOOLTIP = {
  background: "var(--bg-card)",
  border: "1px solid var(--line)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--text)",
  boxShadow: "var(--shadow-float)",
} as const;

export const AXIS = {
  stroke: "var(--text-muted)",
  fontSize: 11,
  fontFamily: "var(--font-mono)",
} as const;

export const GRID = { stroke: "var(--line)", strokeDasharray: "2 4" } as const;

/** Donut geometry; a 2px card-coloured gap keeps adjacent fills legible. */
export const DONUT = {
  innerRadius: 58,
  outerRadius: 92,
  paddingAngle: 2,
  stroke: "var(--bg-card)",
  strokeWidth: 2,
} as const;

const QUERY = "(prefers-reduced-motion: reduce)";

/** True when the person asked for less motion. Pass `!reduced` to recharts'
 * `isAnimationActive`. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** The signal orange: hover cursors, active points, the one trend line that
 * matters on a chart. Never a whole palette. */
export const SIGNAL = "var(--signal)";
export const LINE_CURSOR = { stroke: SIGNAL, strokeWidth: 1, strokeDasharray: "3 3" } as const;
export const BAR_CURSOR = { fill: "var(--signal-soft)" } as const;
export const ACTIVE_DOT = { r: 4, fill: SIGNAL, stroke: "var(--bg-card)", strokeWidth: 2 } as const;

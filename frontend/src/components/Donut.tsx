import { useId } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { CATEGORICAL, DONUT, MUTED, TOOLTIP, useReducedMotion } from "../charts";
import { num, pct } from "../format";

export interface Slice {
  key: string;
  label: string;
  value: number;
  colour?: string;
}

/** A 2–3 part split, with the total called out in the hole.
 *
 * Capped at three coloured slices because only three brand hues survive an
 * all-pairs CVD check; anything beyond that folds into a muted "Other" and the
 * legend carries the names. More parts than this wants a ranked bar instead.
 */
export function Donut({
  slices,
  total,
  totalLabel,
  format = (n) => num(n),
  onSelect,
  selected,
  height = 240,
  // Opt-in only — every other Donut on this app stays at the CVD-safe 3.
  // Set this when the slices already carry their own distinguishable
  // `colour`s and folding into "Other" would defeat the point of the chart.
  maxSlices = CATEGORICAL.length,
}: {
  slices: Slice[];
  total?: number;
  totalLabel?: string;
  format?: (n: number) => string;
  onSelect?: (key: string) => void;
  selected?: string | null;
  height?: number;
  maxSlices?: number;
}) {
  const top = slices.slice(0, maxSlices);
  const rest = slices.slice(maxSlices);
  const data = [
    ...top.map((s, i) => ({ ...s, colour: s.colour ?? CATEGORICAL[i] })),
    ...(rest.length
      ? [{
          key: "other",
          label: `Other (${rest.length})`,
          value: rest.reduce((sum, s) => sum + s.value, 0),
          colour: MUTED,
        }]
      : []),
  ].filter((s) => s.value > 0);

  const sum = total ?? data.reduce((s, d) => s + d.value, 0);
  const gradientId = useId();
  const reduced = useReducedMotion();

  return (
    <div className="donut">
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <defs>
            {/* A gentle depth gradient per slice, base hue to a touch lighter —
                subtle enough to keep the CVD-safe hue identity intact, just
                gives each wedge a lit-from-above feel instead of flat fill. */}
            {data.map((d) => (
              <linearGradient key={d.key} id={`${gradientId}-${d.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={d.colour} stopOpacity={1} />
                <stop offset="100%" stopColor={d.colour} stopOpacity={0.78} />
              </linearGradient>
            ))}
          </defs>
          <Pie
            data={data}
            dataKey="value"
            nameKey="label"
            innerRadius={DONUT.innerRadius}
            outerRadius={DONUT.outerRadius}
            paddingAngle={DONUT.paddingAngle}
            isAnimationActive={!reduced}
            animationDuration={700}
            animationEasing="ease-out"
            onClick={(d: { key?: string }) => d.key && onSelect?.(d.key)}
          >
            {data.map((d) => (
              <Cell
                key={d.key}
                fill={`url(#${gradientId}-${d.key})`}
                stroke={DONUT.stroke}
                strokeWidth={DONUT.strokeWidth}
                opacity={selected && selected !== d.key ? 0.35 : 1}
                cursor={onSelect ? "pointer" : undefined}
                style={{ transition: "opacity 150ms ease" }}
              />
            ))}
          </Pie>
          <Tooltip
            formatter={(v: number, name: string) => [format(v), name]}
            contentStyle={TOOLTIP}
            wrapperStyle={{ zIndex: 3 }}
          />
        </PieChart>
      </ResponsiveContainer>

      {/* The hole carries the total, so the chart answers "how much" as well as
          "what share" without a second tile. */}
      <div className="donut-centre" aria-hidden style={{ height }}>
        {/* Shrink long totals ("1,204h 30m") so they stay inside the hole. */}
        <span className="donut-total" style={{ fontSize: Math.min(24, Math.floor(170 / Math.max(format(sum).length, 1))) }}>
          {format(sum)}
        </span>
        {totalLabel ? <span className="donut-caption">{totalLabel}</span> : null}
      </div>

      {/* Legend is always present for ≥2 slices — identity must never be
          colour-alone. */}
      <ul className="donut-legend reveal-stagger">
        {data.map((d) => (
          <li key={d.key}>
            <button
              className="donut-key"
              onClick={() => onSelect?.(d.key)}
              disabled={!onSelect}
              aria-pressed={selected === d.key}
            >
              <span className="area-dot" style={{ background: d.colour }} />
              <span className="donut-name">{d.label}</span>
              <span className="donut-value mono">{format(d.value)}</span>
              <span className="donut-share mono">
                {sum ? pct(d.value / sum) : "—"}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS, BAR_CURSOR, GRID, TOOLTIP } from "../charts";
import { num } from "../format";

export interface HBarRow {
  name: string;
  /** Per-row colour; only used with a single series. */
  fill?: string;
}

const short = (s: string) => (s.length > 22 ? `${s.slice(0, 21)}…` : s);

/** Horizontal bars in a window that scrolls when there are many rows. Hover or
 * arrow-key to a row for its details; click to pick it. */
export function HBars<T extends HBarRow>({
  label, rows, series, details, onPick, selected,
}: {
  label: string;
  rows: T[];
  /** More than one series stacks them. */
  series: { key: string; label: string; fill: string }[];
  details: (row: T) => ReactNode;
  onPick?: (row: T) => void;
  selected?: string | null;
}) {
  const stacked = series.length > 1;
  const height = rows.length * 34 + (stacked ? 60 : 36);
  return (
    // Scroll only when needed: an always-on overflow shows a stray scrollbar.
    <div style={height > 440 ? { maxHeight: 440, overflowY: "auto" } : undefined} role="figure" aria-label={label}>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart
          accessibilityLayer
          data={rows}
          layout="vertical"
          margin={{ top: 4, right: 56, left: 0, bottom: 0 }}
          style={onPick ? { cursor: "pointer" } : undefined}
          onClick={(s) => { if (s?.activePayload) onPick?.(s.activePayload[0].payload as T); }}
        >
          <CartesianGrid {...GRID} horizontal={false} />
          <XAxis type="number" tick={AXIS} axisLine={false} tickLine={false} />
          <YAxis type="category" dataKey="name" width={160} interval={0} tickFormatter={short}
                 tick={AXIS} axisLine={{ stroke: "var(--line)" }} tickLine={false} />
          <Tooltip
            cursor={BAR_CURSOR}
            content={({ active, payload }) =>
              active && payload?.length
                ? <div style={{ ...TOOLTIP, padding: "8px 12px" }}>{details(payload[0].payload as T)}</div>
                : null}
          />
          {stacked ? <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} /> : null}
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.fill} stackId="s"
                 // Recharts drops value labels when an animation is interrupted by a re-render.
                 isAnimationActive={false}>
              {stacked ? null : (
                <>
                  {rows.map((r) => (
                    <Cell key={r.name} fill={r.fill ?? s.fill} fillOpacity={selected && selected !== r.name ? 0.4 : 1} />
                  ))}
                  <LabelList dataKey={s.key} position="right" formatter={(v: number) => num(v)} style={AXIS} />
                </>
              )}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

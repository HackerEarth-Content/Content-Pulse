import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { AXIS, BAR_CURSOR, GRID, MUTED, SERIES, TOOLTIP, useReducedMotion } from "../charts";
import { PeriodStepper, monthEnd, monthsSince } from "../components/PeriodStepper";
import { Async, Card, DataTable, PageHeader, Segmented, Stat, SyncControl, Tabs } from "../components/ui";
import { addDays, dmy, num, pct, teamToday, weekStart } from "../format";
import { useApi } from "../hooks/useApi";
import { useContentIssueSync } from "../hooks/useContentIssueSync";
import { useUrlState } from "../hooks/useUrlState";
import type { ContentIssueOverview } from "../types";
import "../styles/analytics.css";

type Mode = "week" | "month";
type Setter = ContentIssueOverview["setters"][number];

// "Content Issue" has been tracked in Jira since August 2026; nothing earlier exists.
const FIRST_TRACKED = "2026-08-01";

function weeksSince(first: string, today: string): string[] {
  const out: string[] = [];
  for (let w = weekStart(today); w >= weekStart(first); w = addDays(w, -7)) out.push(w);
  return out;
}

const monthLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** Content issues raised against our questions, one week or month at a time:
 * a sentence, four numbers, one chart, then who and what. */
export function ContentIssueAnalysis() {
  const today = teamToday();
  const [mode, setMode] = useUrlState<Mode>("view", "week");
  const [at, setAt] = useUrlState<string>("at", "");
  const sync = useContentIssueSync().sync;
  const reduced = useReducedMotion();

  const starts = useMemo(
    () => (mode === "week" ? weeksSince(FIRST_TRACKED, today) : monthsSince(FIRST_TRACKED, today)),
    [mode, today]
  );
  const from = starts.includes(at) ? at : starts[0];
  const to = mode === "week" ? addDays(from, 6) : monthEnd(from);
  const label = mode === "week" ? `${dmy(from)} – ${dmy(to)}` : monthLabel(from);
  const display =
    from === starts[0] ? (mode === "week" ? "This week" : "This month")
      : from === starts[1] ? (mode === "week" ? "Last week" : "Last month") : label;

  const overview = useApi(() => api.contentIssuesOverview({ from, to }), [from, to], {
    key: ["content-issues", from, to],
    keepPreviousData: true,
  });

  return (
    <>
      <PageHeader
        title="Content issues"
        lead="Issues reported against our questions, how they were triaged, and whose questions they hit."
        actions={<SyncControl sync={sync} label="Jira" />}
      />

      <PeriodStepper
        noun={mode}
        value={from}
        display={display}
        onChange={(v) => setAt(v === starts[0] ? null : v)}
        options={starts.map((s) => ({
          value: s,
          label: mode === "week" ? `Week of ${dmy(s)}` : monthLabel(s),
        }))}
      >
        <Segmented
          label="Period length"
          value={mode}
          onChange={(m) => { setMode(m === "week" ? null : m); setAt(null); }}
          items={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }]}
        />
      </PeriodStepper>

      <Async
        loading={overview.loading}
        error={overview.error}
        reload={overview.reload}
        stale={overview.fetching}
        // A period with nothing reported gets the empty state, not an empty chart.
        data={overview.data?.total ? overview.data : null}
        empty={{ title: "No content issues in this period", hint: "Try an earlier period, or sync from Jira." }}
      >
        {(data) => <IssueReport data={data} label={label} reduced={reduced} />}
      </Async>
    </>
  );
}

function IssueReport({ data, label, reduced }: { data: ContentIssueOverview; label: string; reduced: boolean }) {
  const other = data.customer_count + data.platform_count;
  const setters = [...data.setters].sort((a, b) => b.count - a.count);
  const daily = data.daily.map((d) => ({
    day: dmy(d.date).slice(0, 5),
    Valid: d.valid,
    Invalid: d.invalid,
    "Other / untriaged": d.customer + d.platform_issue + d.unknown,
  }));

  return (
    <>
      <p className="headline">
        <strong>{num(data.total)} issue{data.total === 1 ? "" : "s"}</strong> reported for {label}.{" "}
        {data.total ? (
          <>
            <strong>{num(data.valid_count)}</strong> were real content problems
            {data.unknown_count ? <>, and <strong>{num(data.unknown_count)}</strong> still need triage</> : null}.
            {setters[0] ? <> Most were on questions set by <strong>{setters[0].setter}</strong>.</> : null}
          </>
        ) : null}
      </p>

      <div className="stat-row stats-gap">
        <Stat label="Reported" value={data.total} />
        <Stat label="Valid" value={data.valid_count} sub={data.total ? `${pct(data.valid_count / data.total)} of reported` : undefined} />
        <Stat label="Invalid" value={data.invalid_count} sub={other ? `+${num(other)} customer or platform` : undefined} />
        <Stat label="Pending triage" value={data.unknown_count} className={data.unknown_count ? "stat--action" : undefined}
              sub="no status set in Jira yet" />
      </div>

      <Card title="Issues per day" sub="Valid against everything else, day by day">
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={daily} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <CartesianGrid {...GRID} vertical={false} />
            <XAxis dataKey="day" tick={AXIS} axisLine={{ stroke: "var(--line)" }} tickLine={false} interval="preserveStartEnd" />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} allowDecimals={false} />
            <Tooltip contentStyle={TOOLTIP} cursor={BAR_CURSOR} />
            <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="Valid" stackId="s" fill={SERIES[0]} isAnimationActive={!reduced} />
            <Bar dataKey="Invalid" stackId="s" fill={SERIES[1]} isAnimationActive={!reduced} />
            <Bar dataKey="Other / untriaged" stackId="s" fill={MUTED} fillOpacity={0.35} radius={[3, 3, 0, 0]}
                 isAnimationActive={!reduced} />
          </BarChart>
        </ResponsiveContainer>
      </Card>

      <div className="section-gap">
        <Tabs
          label="Issue detail"
          param="tab"
          items={[{ value: "setters", label: `By setter (${setters.length})` }, { value: "status", label: "Status detail" }]}
        />
        <TabBody data={data} setters={setters} />
      </div>
    </>
  );
}

function TabBody({ data, setters }: { data: ContentIssueOverview; setters: Setter[] }) {
  const [tab] = useUrlState<"setters" | "status">("tab", "setters");
  if (tab === "status") {
    const rows = [
      { key: "Valid", value: data.valid_count, help: "A real problem in the question: wrong answer, unclear wording, broken test case." },
      { key: "Invalid", value: data.invalid_count, help: "Checked and the question was fine; the report was a misunderstanding." },
      { key: "Customer", value: data.customer_count, help: "Down to the customer's own setup or edits, not our content." },
      { key: "Platform issue", value: data.platform_count, help: "A product bug, passed to the platform team." },
      { key: "Pending triage", value: data.unknown_count, help: "No status set in Jira yet." },
    ];
    return (
      <div className="stack section-gap">
        <DataTable
          rows={rows}
          rowKey={(r) => r.key}
          pageSize={0}
          caption="Every reported issue falls in exactly one status; together they add up to the total."
          columns={[
            { key: "status", header: "Status", cell: (r) => <><strong>{r.key}</strong><span className="cell-sub">{r.help}</span></> },
            { key: "count", header: "Issues", numeric: true, cell: (r) => num(r.value) },
            { key: "share", header: "Share", numeric: true, cell: (r) => (data.total ? pct(r.value / data.total) : "—") },
          ]}
        />
        <Card title="Impact of valid issues">
          <dl className="figures">
            <div className="figure"><dt>Tests affected</dt><dd>{num(data.impact.tests_impacted)}</dd></div>
            <div className="figure"><dt>Candidates affected</dt><dd>{num(data.impact.candidates_impacted)}</dd></div>
            <div className="figure"><dt>Customers affected</dt><dd>{num(data.impact.customers_impacted)}</dd></div>
          </dl>
        </Card>
      </div>
    );
  }
  return (
    <div className="section-gap">
      <DataTable
        rows={setters}
        rowKey={(s) => `${s.setter}|${s.setter_last_modified}`}
        defaultSort={{ key: "count", dir: "descending" }}
        empty={{ title: "No valid issues in this period" }}
        columns={[
          {
            key: "setter", header: "Question setter", sortValue: (s) => s.setter,
            cell: (s) => <><strong>{s.setter}</strong><span className="cell-sub">Last edited by {s.setter_last_modified}</span></>,
          },
          { key: "count", header: "Valid issues", numeric: true, sortValue: (s) => s.count, cell: (s) => num(s.count) },
          { key: "issues", header: "Tickets", cell: (s) => <IssueChips issues={s.issues} /> },
        ]}
      />
    </div>
  );
}

function IssueChips({ issues }: { issues: Setter["issues"] }) {
  return (
    <span className="chips">
      {issues.map((i) => (
        <a key={i.issue_key} className="chip" href={i.url} target="_blank" rel="noreferrer">{i.issue_key}</a>
      ))}
    </span>
  );
}

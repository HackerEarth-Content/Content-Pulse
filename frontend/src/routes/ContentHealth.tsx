import { useState } from "react";
import { api } from "../api";
import { SERIES, STATE } from "../charts";
import { HBars } from "../components/HBars";
import { PeriodStepper, monthEnd, monthsSince } from "../components/PeriodStepper";
import { RedashSyncDialog } from "../components/RedashSyncDialog";
import {
  Async, Button, Card, DataTable, PageHeader, Segmented, Stat, SyncControl, Tabs,
} from "../components/ui";
import { num, pct, teamToday } from "../format";
import { useApi } from "../hooks/useApi";
import { useRedashSync } from "../hooks/useRedashSync";
import { useUrlState } from "../hooks/useUrlState";
import type { ContentHealthOverview, ContentHealthType, CoverageAction, CoverageTopic } from "../types";
import "../styles/analytics.css";

// Content health data starts in May 2026 (scripts/backfill_content_health.py).
const FIRST_TRACKED = "2026-05-01";

// Display-only rename; the stored problem_type keeps its original value.
const PROBLEM_TYPE_LABEL: Record<string, string> = {
  "Full stack": "Project question",
  "Selenium": "Automation testing",
};
const typeLabel = (t: string) => PROBLEM_TYPE_LABEL[t] ?? t;

const ACTIONS: CoverageAction[] = ["add", "top_up", "prune", "balanced"];
const ACTION_LABEL: Record<CoverageAction, string> = {
  add: "Needs more questions", top_up: "Getting tight", prune: "Mostly unused", balanced: "Healthy",
};
// Mirrors backend/services/content_health.py _action(): AttQ_Under=30,
// AttQ_Tight=15, Dead_Prune=0.6. Change both together.
const ACTION_HELP: Record<CoverageAction, string> = {
  add: "30 or more attempts per question: heavily used for its size. Add questions.",
  top_up: "15 to 29 attempts per question. A few more questions would help.",
  prune: "Under 15 attempts per question and 60%+ never attempted. Consider pruning.",
  balanced: "Under 15 attempts per question and under 60% unused. No action needed.",
};

const ACTION_FILL: Record<CoverageAction, string> = {
  add: STATE.error, top_up: STATE.warning, prune: STATE.neutral, balanced: STATE.success,
};

const TYPE_METRICS = [
  { value: "candidates_attempted", label: "Candidate attempts" },
  { value: "tests_with_qt", label: "Tests using it" },
  { value: "tests_with_library", label: "With library questions" },
  { value: "library_questions_used", label: "Library questions used" },
] as const;
type TypeMetric = (typeof TYPE_METRICS)[number]["value"];

const TOPIC_METRICS = [
  { value: "attempts", label: "Attempts" },
  { value: "questions", label: "Questions" },
  { value: "att_per_q", label: "Attempts per question" },
  { value: "dead_pct", label: "Unused %" },
  { value: "avg_health", label: "Avg health" },
  { value: "difficulty", label: "Difficulty mix" },
] as const;
type TopicMetric = (typeof TOPIC_METRICS)[number]["value"];

const monthLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** How the HE question library was used in a month: a sentence, four
 * numbers, question types ranked by use, then one type in detail. */
export function ContentHealth() {
  const months = monthsSince(FIRST_TRACKED, teamToday());
  const [at, setAt] = useUrlState<string>("month", "");
  const [selected, setSelected] = useUrlState<string>("type", "");
  const [confirming, setConfirming] = useState(false);
  const redash = useRedashSync();

  const from = months.includes(at) ? at : months[0];
  const to = monthEnd(from);
  const label = monthLabel(from);

  const overview = useApi(() => api.contentHealthOverview({ from, to }), [from, to], {
    key: ["content-health", from, to],
    keepPreviousData: true,
  });

  return (
    <>
      <PageHeader
        title="Content health"
        lead="How candidates used the HE question library, and where it needs more questions."
        actions={<SyncControl sync={redash.sync} label="Redash" onStart={() => setConfirming(true)} />}
      />

      {confirming ? (
        <RedashSyncDialog
          lastSynced={redash.lastSynced}
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            redash.refresh(from, to);
            setConfirming(false);
          }}
        />
      ) : null}

      <PeriodStepper
        noun="month"
        value={from}
        display={from === months[0] ? "This month" : from === months[1] ? "Last month" : label}
        // A type picked in one month rarely means the same in another; start fresh.
        onChange={(v) => { setAt(v === months[0] ? null : v); setSelected(null); }}
        options={months.map((m) => ({ value: m, label: monthLabel(m) }))}
      />

      <Async
        loading={overview.loading}
        error={overview.error}
        reload={overview.reload}
        stale={overview.fetching}
        data={overview.data?.problem_types.length ? overview.data : null}
        empty={{ title: `No content health data for ${label}`, hint: "Sync from Redash to pull it." }}
      >
        {(data) => (
          <HealthReport
            data={data}
            label={label}
            from={from}
            to={to}
            selected={selected || null}
            onSelect={(t) => setSelected(t === selected ? null : t)}
          />
        )}
      </Async>
    </>
  );
}

function HealthReport({
  data, label, from, to, selected, onSelect,
}: {
  data: ContentHealthOverview;
  label: string;
  from: string;
  to: string;
  selected: string | null;
  onSelect: (type: string) => void;
}) {
  const ranked = [...data.problem_types].sort((a, b) => (b.candidates_attempted ?? 0) - (a.candidates_attempted ?? 0));
  const attempts = ranked.reduce((s, t) => s + (t.candidates_attempted ?? 0), 0);
  const libraryUsed = ranked.reduce((s, t) => s + (t.library_questions_used ?? 0), 0);
  // tests_published is the same platform-wide total on every row: read it once.
  const published = ranked[0]?.tests_published ?? null;
  const top = ranked[0];
  const [metric, setMetric] = useState<TypeMetric>("candidates_attempted");
  const bars = ranked
    .map((t) => ({ ...t, name: typeLabel(t.problem_type), value: t[metric] ?? 0 }))
    .sort((a, b) => b.value - a.value);
  const current = ranked.find((t) => t.problem_type === selected) ?? null;
  const rating = data.feedback?.avg_rating ?? null;

  return (
    <>
      <p className="headline">
        <strong>{num(attempts)} candidate attempts</strong> across {ranked.length} question types in {label}.
        {top && attempts ? (
          <> <strong>{typeLabel(top.problem_type)}</strong> drew {pct((top.candidates_attempted ?? 0) / attempts)} of them.</>
        ) : null}
      </p>

      <div className="stat-row stats-gap">
        <Stat label="Tests published" value={published ?? "—"} sub="platform-wide" />
        <Stat label="Candidate attempts" value={attempts} />
        <Stat label="Library questions used" value={libraryUsed} />
        <Stat
          label="Candidate rating"
          value={rating !== null ? rating.toFixed(2) : "—"}
          unit={rating !== null ? "/ 5" : undefined}
          sub={data.feedback ? `${num(data.feedback.slugs_with_rating)} of ${num(data.feedback.total_slugs)} tests rated` : undefined}
        />
      </div>

      <Card title="Question types" sub="Hover a bar for every figure. Click a bar or a name to see its topics and companies.">
        <Segmented label="Measure" value={metric} onChange={setMetric} items={[...TYPE_METRICS]} />
        <HBars
          label={`${TYPE_METRICS.find((m) => m.value === metric)!.label} by question type`}
          rows={bars}
          series={[{ key: "value", label: TYPE_METRICS.find((m) => m.value === metric)!.label, fill: SERIES[0] }]}
          selected={current ? typeLabel(current.problem_type) : null}
          onPick={(t) => onSelect(t.problem_type)}
          details={(t) => (
            <>
              <strong>{t.name}</strong>
              {TYPE_METRICS.map((m) => <div key={m.value}>{m.label}: {num(t[m.value])}</div>)}
              {attempts ? <div>Share of attempts: {pct((t.candidates_attempted ?? 0) / attempts)}</div> : null}
            </>
          )}
        />
        <div className="filter-chips" role="group" aria-label="Question type">
          {bars.map((t) => (
            <button key={t.problem_type} type="button" className="pill pill-muted pill-button"
                    aria-pressed={selected === t.problem_type} onClick={() => onSelect(t.problem_type)}>
              {t.name}
            </button>
          ))}
        </div>
      </Card>

      {current ? <TypeDetail type={current} from={from} to={to} onClose={() => onSelect(current.problem_type)} /> : null}
    </>
  );
}

function TypeDetail({ type, from, to, onClose }: { type: ContentHealthType; from: string; to: string; onClose: () => void }) {
  const [tab] = useUrlState<"topics" | "companies">("detail", "topics");
  const name = typeLabel(type.problem_type);
  return (
    <Card
      className="drill"
      title={name}
      action={<Button size="sm" variant="quiet" icon="close" aria-label={`Close ${name}`} onClick={onClose} />}
    >
      <dl className="figures">
        <div className="figure"><dt>Tests using it</dt><dd>{num(type.tests_with_qt)}</dd></div>
        <div className="figure"><dt>With library questions</dt><dd>{num(type.tests_with_library)}</dd></div>
        <div className="figure"><dt>Library questions used</dt><dd>{num(type.library_questions_used)}</dd></div>
        <div className="figure"><dt>Candidate attempts</dt><dd>{num(type.candidates_attempted)}</dd></div>
      </dl>
      <div className="section-gap">
        <Tabs label={`${name} detail`} param="detail"
              items={[{ value: "topics", label: "By topic" }, { value: "companies", label: "Top companies" }]} />
        {tab === "companies"
          ? <Companies type={type.problem_type} from={from} to={to} />
          : <Topics type={type.problem_type} from={from} to={to} />}
      </div>
    </Card>
  );
}

function Topics({ type, from, to }: { type: string; from: string; to: string }) {
  const [filter, setFilter] = useState<CoverageAction | null>(null);
  const [metric, setMetric] = useState<TopicMetric>("attempts");
  const coverage = useApi(() => api.contentHealthCoverage(type, { from, to }), [type, from, to], {
    key: ["content-health-coverage", type, from, to],
  });
  return (
    <Async loading={coverage.loading} error={coverage.error} reload={coverage.reload} data={coverage.data}
           empty={{ title: "No per-question data for this type in this month" }}>
      {(cov) => {
        const rows = filter ? cov.topics.filter((t) => t.action === filter) : cov.topics;
        const needs = (cov.verdicts.add ?? 0) + (cov.verdicts.top_up ?? 0);
        return (
          <>
            <p className="drill-summary">
              <strong>{num(cov.summary.topics)} topics</strong>, {num(cov.summary.total_questions)} questions.{" "}
              {needs ? <><strong>{num(needs)}</strong> need more questions; </> : null}
              {num(cov.summary.dead_questions)} questions were never attempted.
            </p>
            <div className="filter-chips" role="group" aria-label="Filter topics by verdict">
              {ACTIONS.map((a) => (
                <button key={a} type="button" className={`pill pill-${a} pill-button`} aria-pressed={filter === a}
                        title={ACTION_HELP[a]} onClick={() => setFilter(filter === a ? null : a)}>
                  {ACTION_LABEL[a]}: {cov.verdicts[a] ?? 0}
                </button>
              ))}
            </div>
            <Segmented label="Topic measure" value={metric} onChange={setMetric} items={[...TOPIC_METRICS]} />
            {rows.length ? <TopicChart rows={rows} metric={metric} /> : null}
            <DataTable<CoverageTopic>
              rows={rows}
              rowKey={(t) => t.topic}
              defaultSort={{ key: "attq", dir: "descending" }}
              empty={{ title: "No topics with this verdict" }}
              columns={[
                { key: "topic", header: "Topic", sortValue: (t) => t.topic, cell: (t) => t.topic },
                { key: "questions", header: "Questions", numeric: true, sortValue: (t) => t.questions, cell: (t) => num(t.questions) },
                { key: "attempts", header: "Attempts", numeric: true, sortValue: (t) => t.attempts, cell: (t) => num(t.attempts) },
                { key: "attq", header: "Attempts per question", numeric: true, sortValue: (t) => t.att_per_q, cell: (t) => num(t.att_per_q) },
                { key: "dead", header: "Unused", numeric: true, sortValue: (t) => t.dead_pct, cell: (t) => pct(t.dead_pct / 100) },
                { key: "health", header: "Avg health", numeric: true, sortValue: (t) => t.avg_health, cell: (t) => t.avg_health ?? "—" },
                {
                  key: "emh", header: <span title="Easy / medium / hard">E / M / H</span>,
                  cell: (t) => <span className="mono">{t.difficulty.easy} / {t.difficulty.medium} / {t.difficulty.hard}</span>,
                },
                {
                  key: "verdict", header: "Verdict", sortValue: (t) => ACTIONS.indexOf(t.action),
                  cell: (t) => <span className={`pill pill-${t.action}`} title={ACTION_HELP[t.action]}>{ACTION_LABEL[t.action]}</span>,
                },
              ]}
            />
          </>
        );
      }}
    </Async>
  );
}

function TopicChart({ rows, metric }: { rows: CoverageTopic[]; metric: TopicMetric }) {
  const label = TOPIC_METRICS.find((m) => m.value === metric)!.label;
  const mix = metric === "difficulty";
  const bars = rows
    .map((t) => ({
      ...t,
      name: t.topic,
      value: metric === "difficulty" ? t.questions : t[metric] ?? 0,
      fill: ACTION_FILL[t.action],
      ...t.difficulty,
    }))
    .sort((a, b) => b.value - a.value);
  return (
    <HBars
      label={`${label} by topic`}
      rows={bars}
      series={mix
        ? [
            { key: "easy", label: "Easy", fill: SERIES[2] },
            { key: "medium", label: "Medium", fill: SERIES[1] },
            { key: "hard", label: "Hard", fill: SERIES[0] },
          ]
        : [{ key: "value", label, fill: SERIES[0] }]}
      details={(t) => (
        <>
          <strong>{t.topic}</strong>
          <div>Questions: {num(t.questions)} ({num(t.active)} attempted)</div>
          <div>Attempts: {num(t.attempts)}</div>
          <div>Attempts per question: {num(t.att_per_q)}</div>
          <div>Unused: {pct(t.dead_pct / 100)}</div>
          <div>Avg health: {t.avg_health ?? "—"}</div>
          <div>Easy / medium / hard: {t.difficulty.easy} / {t.difficulty.medium} / {t.difficulty.hard}</div>
          <div>{ACTION_LABEL[t.action]}</div>
        </>
      )}
    />
  );
}

function Companies({ type, from, to }: { type: string; from: string; to: string }) {
  const companies = useApi(() => api.contentHealthCompanies(type, { from, to }), [type, from, to], {
    key: ["content-health-companies", type, from, to],
  });
  return (
    <Async loading={companies.loading} error={companies.error} reload={companies.reload}
           data={companies.data?.companies.length ? companies.data : null}
           empty={{ title: "No company data for this type in this month" }}>
      {(c) => (
        <>
        <HBars
          label={`Top companies by ${c.value_label ?? "candidates"}`}
          rows={c.companies.map((x) => ({ name: x.company, value: x.value ?? 0 }))}
          series={[{ key: "value", label: c.value_label ?? "Candidates", fill: SERIES[0] }]}
          details={(x) => <><strong>{x.name}</strong><div>{c.value_label ?? "Candidates"}: {num(x.value)}</div></>}
        />
        <DataTable
          rows={c.companies.map((x, i) => ({ ...x, rank: i + 1 }))}
          rowKey={(x) => x.company}
          pageSize={0}
          columns={[
            { key: "rank", header: "#", numeric: true, cell: (x) => x.rank },
            { key: "company", header: "Company", cell: (x) => x.company },
            { key: "value", header: c.value_label ?? "Candidates", numeric: true, cell: (x) => num(x.value) },
          ]}
        />
        </>
      )}
    </Async>
  );
}

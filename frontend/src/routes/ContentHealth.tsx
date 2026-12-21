import { useState } from "react";
import { api } from "../api";
import { PeriodStepper, monthEnd, monthsSince } from "../components/PeriodStepper";
import { RedashSyncDialog } from "../components/RedashSyncDialog";
import {
  Async, Button, Card, DataTable, PageHeader, Stat, SyncControl, Tabs,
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
  const max = Math.max(1, top?.candidates_attempted ?? 0);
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

      <Card title="Question types by use" sub="Candidate attempts this month. Pick one to see its topics.">
        <ul className="rank-list">
          {ranked.map((t) => {
            const value = t.candidates_attempted ?? 0;
            return (
              <li key={t.problem_type}>
                <button
                  type="button"
                  className="rank-row"
                  aria-pressed={selected === t.problem_type}
                  onClick={() => onSelect(t.problem_type)}
                >
                  <span className="rank-name">{typeLabel(t.problem_type)}</span>
                  <span className="rank-track" aria-hidden="true">
                    <span className="rank-fill" style={{ width: `${(value / max) * 100}%` }} />
                  </span>
                  <span className="rank-value">{num(value)}</span>
                </button>
              </li>
            );
          })}
        </ul>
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

function Companies({ type, from, to }: { type: string; from: string; to: string }) {
  const companies = useApi(() => api.contentHealthCompanies(type, { from, to }), [type, from, to], {
    key: ["content-health-companies", type, from, to],
  });
  return (
    <Async loading={companies.loading} error={companies.error} reload={companies.reload}
           data={companies.data?.companies.length ? companies.data : null}
           empty={{ title: "No company data for this type in this month" }}>
      {(c) => (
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
      )}
    </Async>
  );
}

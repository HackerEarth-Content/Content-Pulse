import { useEffect, useRef, useState } from "react";
import { useUrlState } from "../hooks/useUrlState";
import { ApiError, api, errorMessage, newIdempotencyKey } from "../api";
import { DateField } from "../components/DateField";
import { LeaveCalendar } from "../components/LeaveCalendar";
import { SchedulePicker } from "../components/SchedulePicker";
import { StatusDialog } from "../components/StatusDialog";
import {
  Async, Banner, Button, Card, Dialog, PageHeader, SectionHeading, Stat, useToast,
} from "../components/ui";
import { Icon } from "../components/Icon";
import { dmy, duration, statusLabel, teamToday } from "../format";
import { invalidate, mutate, useApi, type State } from "../hooks/useApi";
import { useDirtyGuard } from "../hooks/usePane";
import type { CurrentUser, Entry, Item, Lookup, Page, TodayStatus } from "../types";
import "../styles/myday.css";

const PARENT_KEY_PATTERN = /^[A-Z][A-Z0-9]*-\d+$/;
const LOOKUP = { staleMs: 5 * 60_000 };
const planKey = (who: number, date: string) => ["plan", who, date] as const;
const updatesKey = (who: number, date: string) => ["updates", who, date] as const;
const leavesKey = (who: number) => ["leaves", who] as const;
const inFlight = (s: Item["jira_state"]) => s === "pending" || s === "creating";

/** One screen for the whole day: write the list in the morning, report against
 * it later, raise a ticket for anything unplanned. Every change shows on screen
 * immediately and saves in the background — nobody waits on a round trip. */
export function MyDay({
  me, today,
}: { me: CurrentUser["member"]; today: State<TodayStatus | null> }) {
  const isLead = me?.role === "admin" || me?.role === "manager";
  // ?member_id= is the source of truth, so a second Plan board link reaches
  // this kept-alive tab instead of being ignored (X8).
  const [memberParam, setMemberParam] = useUrlState<string>("member_id", "");
  const [date, setDate] = useState(teamToday());
  const who = (isLead ? Number(memberParam) || null : null) ?? me?.id ?? null;

  const members = useApi(() => api.members(), [], { key: "members", enabled: isLead, ...LOOKUP });
  const plan = useApi(
    () =>
      who
        ? api.planFor(who, date).catch((e: ApiError) => {
            if (e.code === "no_plan") return null;
            throw e;
          })
        : Promise.resolve(null),
    [who, date],
    { key: who ? planKey(who, date) : undefined }
  );

  if (!me) {
    return (
      <Banner tone="warn">
        Your account isn't linked to a team member, so there's no day to log. An
        admin can link it in Settings.
      </Banner>
    );
  }

  return (
    <>
      <PageHeader
        title="My day"
        actions={
          <span className="myday-controls">
            {isLead ? (
              <select
                className="field"
                value={who ?? ""}
                onChange={(e) => setMemberParam(e.target.value === String(me.id) ? null : e.target.value)}
                aria-label="Whose day"
              >
                {(members.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name}</option>
                ))}
              </select>
            ) : null}
            <DateField value={date} max={teamToday()} ariaLabel="Date" onChange={(iso) => iso && setDate(iso)} />
          </span>
        }
      />

      {who ? <MarkLeave memberId={who} today={today} /> : null}

      <Async loading={plan.loading} error={plan.error} reload={plan.reload} data={{ plan: plan.data }}>
        {({ plan: existing }) =>
          // A Jira-sync mirror (externally-assigned tickets parked here, never
          // filed by the person) isn't a real plan — still offer to plan.
          existing && existing.source !== "jira" ? (
            <DayInProgress plan={existing} date={date} memberId={who!} canDelete={me.role === "admin"} />
          ) : (
            <StartTheDay memberId={who!} date={date} jiraItems={existing?.items ?? []} />
          )
        }
      </Async>
    </>
  );
}

/* ── leave ───────────────────────────────────────────────────────────────── */

function MarkLeave({ memberId, today }: { memberId: number; today: State<TodayStatus | null> }) {
  const toast = useToast();
  const key = leavesKey(memberId);
  const leaves = useApi(() => api.myLeaves(memberId), [memberId], { key });
  const [open, setOpen] = useState(false);
  const dates = leaves.data?.dates ?? [];
  const nextHoliday = today.data?.next_holiday;
  const onLeaveToday = today.data?.on_leave_today ?? [];

  function unmark(iso: string) {
    const prev = mutate<{ dates: string[] }>(key, (l) => l && { ...l, dates: l.dates.filter((d) => d !== iso) });
    api.unmarkLeave(iso, memberId).then(
      () => invalidate("today"),
      (e) => {
        mutate(key, prev);
        toast.error(`Couldn't remove leave on ${dmy(iso)}: ${errorMessage(e)}`, { retry: () => unmark(iso) });
      }
    );
  }

  return (
    <Card
      className="leave-card"
      title="On leave"
      sub={
        dates.length
          ? `Not working on ${dates.length} upcoming day${dates.length > 1 ? "s" : ""}. You're named in the roll call, never tagged.`
          : "Mark any upcoming day off. You're named in the roll call, never tagged."
      }
      action={
        <Button size="sm" icon={dates.length ? "edit" : "plus"} onClick={() => setOpen(true)}>
          {dates.length ? "Edit leave" : "Mark leave"}
        </Button>
      }
    >
      {nextHoliday || dates.length || onLeaveToday.length ? (
        <div className="leave-chips">
          {nextHoliday ? (
            <span className="holiday-badge">
              <Icon name="calendar" size={14} />
              Next holiday: {nextHoliday.name} <span className="mono">{dmy(nextHoliday.date)}</span>
            </span>
          ) : null}
          {dates.map((iso) => (
            <span className="leave-chip" key={iso}>
              <Icon name="calendar" size={14} />
              {dmy(iso)}
              <button type="button" aria-label={`Remove leave on ${dmy(iso)}`} onClick={() => unmark(iso)}>
                <Icon name="close" size={14} />
              </button>
            </span>
          ))}
          {onLeaveToday.length ? (
            <span className="muted">On leave today: {onLeaveToday.map((m) => m.member).join(", ")}</span>
          ) : null}
        </div>
      ) : null}

      {open ? <LeaveCalendarDialog memberId={memberId} saved={dates} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}

/** Picks stay pending until Save. Save closes at once and writes in the
 * background, one call after another so a partial failure is known exactly. */
function LeaveCalendarDialog({
  memberId, saved, onClose,
}: { memberId: number; saved: string[]; onClose: () => void }) {
  const toast = useToast();
  const [pending, setPending] = useState(saved);
  const dirty = pending.length !== saved.length || pending.some((d) => !saved.includes(d));

  async function save() {
    const key = leavesKey(memberId);
    const added = pending.filter((d) => !saved.includes(d));
    const removed = saved.filter((d) => !pending.includes(d));
    const prev = mutate<{ dates: string[] }>(key, (l) => ({ ...(l ?? { dates: [] }), dates: pending }));
    onClose();
    try {
      if (added.length) await api.markLeave(added, memberId);
      for (const d of removed) await api.unmarkLeave(d, memberId);
      toast.success("Leave saved");
    } catch (e) {
      mutate(key, prev);
      toast.error(`Couldn't save leave: ${errorMessage(e)}`);
    } finally {
      // The server prunes and sorts; take its copy whichever way it went.
      invalidate(key);
      invalidate("today");
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dirty={dirty}
      title="Mark leave"
      footer={
        <>
          <span className="topbar-spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!dirty} onClick={save}>Save leave</Button>
        </>
      }
    >
      <LeaveCalendar
        selected={pending}
        onToggle={(iso) =>
          setPending((ds) => (ds.includes(iso) ? ds.filter((d) => d !== iso) : [...ds, iso].sort()))
        }
      />
    </Dialog>
  );
}

/* ── morning: write the list ─────────────────────────────────────────────── */

interface Draft {
  pipeline: string;
  task_type_id: string;
  question_type_ids: number[];
  customer: string;
  count: string;
  due_at: string;
  notes: string;
  parent_issue_key: string;
  create_jira: boolean;
}

const blank = (): Draft => ({
  pipeline: "content_task",
  task_type_id: "", question_type_ids: [], customer: "", count: "",
  due_at: teamToday(), notes: "", parent_issue_key: "",
  // On by default: most planned work becomes a Jira ticket.
  create_jira: true,
});

const draftTouched = (r: Draft) =>
  Boolean(r.notes.trim() || r.customer.trim() || r.count || r.question_type_ids.length || r.parent_issue_key.trim());
const draftReady = (r: Draft) =>
  Boolean(r.task_type_id && r.due_at && r.notes.trim()) &&
  (r.pipeline !== "content_request" || PARENT_KEY_PATTERN.test(r.parent_issue_key.trim()));
const draftBody = (r: Draft) => ({
  task_type_id: Number(r.task_type_id),
  pipeline: r.pipeline,
  question_type_ids: r.question_type_ids,
  customer: r.customer.trim() || null,
  count: r.count ? Number(r.count) : null,
  due_at: r.due_at || null,
  notes: r.notes.trim() || null,
  parent_issue_key: r.pipeline === "content_request" ? r.parent_issue_key.trim() : null,
  create_jira: r.create_jira,
});

/** Closed it looks like a normal `.field`; open it's a checkbox list, because
 * a native `<select multiple>` needs an undiscoverable Ctrl/Cmd-click. */
function QuestionTypePicker({
  options, selected, onChange,
}: { options: Lookup[]; selected: number[]; onChange: (ids: number[]) => void }) {
  const label = options.filter((t) => selected.includes(t.id)).map((t) => t.name).join(", ");
  return (
    <details className="qtype-select">
      <summary className="field">{label || "—"}</summary>
      <div className="qtype-menu">
        {options.map((t) => (
          <label key={t.id} className="check">
            <input
              type="checkbox"
              checked={selected.includes(t.id)}
              onChange={() =>
                onChange(selected.includes(t.id) ? selected.filter((id) => id !== t.id) : [...selected, t.id])}
            />
            <span>{t.name}</span>
          </label>
        ))}
      </div>
    </details>
  );
}

function useLookups() {
  return {
    workTypes: useApi(() => api.workTypes(), [], { key: "work-types", ...LOOKUP }),
    taskTypes: useApi(() => api.taskTypes(), [], { key: "task-types", ...LOOKUP }),
    questionTypes: useApi(() => api.questionTypes(), [], { key: "question-types", ...LOOKUP }),
  };
}

/** The fields one task needs, shared by the morning plan and "New ticket". */
function TaskFields({ row, onPatch }: { row: Draft; onPatch: (key: keyof Draft, value: Draft[keyof Draft]) => void }) {
  const { workTypes, taskTypes, questionTypes } = useLookups();
  const missingType = draftTouched(row) && !row.task_type_id;
  const parentBad = row.pipeline === "content_request" && row.parent_issue_key.trim() !== "" &&
    !PARENT_KEY_PATTERN.test(row.parent_issue_key.trim());
  return (
    <div className="task-row plan-line">
      <label>
        <span className="label">Work type *</span>
        <select className="field" value={row.pipeline} onChange={(e) => onPatch("pipeline", e.target.value)}>
          {(workTypes.data ?? []).map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
        </select>
      </label>
      <label>
        <span className="label">Task type *</span>
        <select
          className={`field${missingType ? " is-invalid" : ""}`}
          value={row.task_type_id}
          aria-invalid={missingType || undefined}
          onChange={(e) => onPatch("task_type_id", e.target.value)}
        >
          <option value="">Pick a task type…</option>
          {(taskTypes.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {missingType ? <span className="field-error">Pick a task type, or this row won't be saved.</span> : null}
      </label>
      <div>
        <span className="label">Question type</span>
        <QuestionTypePicker options={questionTypes.data ?? []} selected={row.question_type_ids}
                            onChange={(ids) => onPatch("question_type_ids", ids)} />
      </div>
      <label>
        <span className="label">Customer</span>
        <input className="field" value={row.customer} placeholder="e.g. Entri"
               onChange={(e) => onPatch("customer", e.target.value)} />
      </label>
      <label>
        <span className="label">Count</span>
        <input className="field" type="number" min={1} value={row.count}
               onChange={(e) => onPatch("count", e.target.value)} />
      </label>
      <div>
        <span className="label">Due date *</span>
        <DateField value={row.due_at} ariaLabel="Due date" onChange={(iso) => onPatch("due_at", iso)} />
      </div>
      {row.pipeline === "content_request" ? (
        <label>
          <span className="label">Parent ticket *</span>
          <input className={`field${parentBad ? " is-invalid" : ""}`} value={row.parent_issue_key}
                 placeholder="e.g. TCE-1234" onChange={(e) => onPatch("parent_issue_key", e.target.value)} />
          {parentBad ? <span className="field-error">Use a ticket key like TCE-1234.</span> : null}
        </label>
      ) : null}
      <label className="task-row-wide">
        <span className="label">Summary *</span>
        <textarea className="field" rows={2} value={row.notes} onChange={(e) => onPatch("notes", e.target.value)} />
      </label>
      <label className="check task-row-wide">
        <input type="checkbox" checked={row.create_jira} onChange={(e) => onPatch("create_jira", e.target.checked)} />
        <span>Raise a Jira ticket for this</span>
      </label>
    </div>
  );
}

function StartTheDay({ memberId, date, jiraItems }: { memberId: number; date: string; jiraItems: Item[] }) {
  const [rows, setRows] = useState<Draft[]>([blank()]);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [postAt, setPostAt] = useState("");
  // One key per attempt to file this plan: a retry after a lost response
  // returns the plan already saved instead of filing it twice.
  const idem = useRef(newIdempotencyKey());

  const started = rows.filter((r) => r.task_type_id || draftTouched(r));
  useDirtyGuard(started.length > 0 && !saving);
  const blocking = started.filter((r) => !draftReady(r));
  const ready = started.filter(draftReady);
  const nothingToSave = ready.length === 0 && jiraItems.length === 0;
  const canSave = !saving && !nothingToSave && blocking.length === 0;

  const patch = (i: number) => (key: keyof Draft, value: Draft[keyof Draft]) =>
    setRows((rs) => rs.map((r, j) => (i === j ? { ...r, [key]: value } : r)));

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const entry = await api.createPlan(
        { member_id: memberId, entry_date: date, post_at: postAt || null, items: ready.map(draftBody) },
        idem.current
      );
      // The response *is* the plan: cache it and the page swaps to "How
      // today's going" with no second request.
      mutate(planKey(memberId, date), entry);
      invalidate("today");
    } catch (e) {
      setError(e as ApiError);
      setSaving(false);
    }
  }

  return (
    <>
      <p className="insight">
        <strong>Nothing planned for {dmy(date)} yet.</strong> List what you're picking up. You'll
        report against it here later, and can raise tickets for anything unplanned too.
      </p>

      {jiraItems.length > 0 ? (
        <Card
          className="myday-jira"
          title={`Already assigned via Jira: ${jiraItems.length} ticket${jiraItems.length > 1 ? "s" : ""}`}
          sub="Counted whether or not you add anything else below."
        >
          <ul className="plain-list">
            {jiraItems.map((it) => (
              <li key={it.id}>
                <span className={`pill pill-${it.status}`}>{statusLabel(it.status)}</span>{" "}
                {it.task_type}{it.customer ? ` for ${it.customer}` : ""}{" "}
                <span className="mono muted">{it.jira_issue_key}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {error ? <Banner tone="error">{error.message}</Banner> : null}

      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
        {rows.map((row, i) => (
          <div className="plan-row" key={i}>
            <TaskFields row={row} onPatch={patch(i)} />
            {rows.length > 1 ? (
              <Button variant="quiet" icon="trash" aria-label={`Remove task ${i + 1}`}
                      onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} />
            ) : null}
          </div>
        ))}

        <SchedulePicker value={postAt} onChange={setPostAt} />

        <div className="btn-row">
          <Button icon="plus" onClick={() => setRows((r) => [...r, blank()])}>Add another task</Button>
          <span className="topbar-spacer" />
          <span className="muted">
            {blocking.length
              ? `${blocking.length} task${blocking.length > 1 ? "s need" : " needs"} a task type, due date and summary`
              : `${ready.length} ready`}
          </span>
          <Button variant="primary" type="submit" loading={saving} disabled={!canSave}>
            {ready.length ? "Start the day" : "Confirm today's plan"}
          </Button>
        </div>
      </form>
    </>
  );
}

/* ── later: report against it ────────────────────────────────────────────── */

type UpdatesPage = Page<Entry>;

/** Replace one item (or remove it, with `next === null`) wherever it lives. */
function patchCachedItem(who: number, date: string, id: number, next: Item | null) {
  const fix = (items: Item[]) =>
    next === null ? items.filter((i) => i.id !== id) : items.map((i) => (i.id === id ? next : i));
  mutate<Entry | null>(planKey(who, date), (p) => p && { ...p, items: fix(p.items) });
  mutate<UpdatesPage>(updatesKey(who, date), (u) =>
    u && { ...u, items: u.items.map((e) => ({ ...e, items: fix(e.items) })) });
}

function DayInProgress({
  plan, date, memberId, canDelete,
}: { plan: Entry; date: string; memberId: number; canDelete: boolean }) {
  const [moving, setMoving] = useState<Item | null>(null);
  const [ticketing, setTicketing] = useState(false);

  // Unplanned work lands on its own "update" entries, which the plan never includes.
  const updates = useApi(
    () => api.entries({ member_id: memberId, from: date, to: date, kind: "update" }),
    [memberId, date],
    { key: updatesKey(memberId, date) }
  );
  const updateEntries = updates.data?.items ?? [];
  const extras = updateEntries.flatMap((e) => e.items).filter((it) => it.plan_item_id === null);
  const allItems = [...plan.items, ...extras];
  const done = allItems.filter((i) => i.status === "closed").length;

  useJiraPoll(memberId, date, [plan, ...updateEntries]);

  return (
    <>
      <div className="stat-row">
        <Stat label="Planned" value={plan.items.length} />
        <Stat label="Done" value={`${done} of ${allItems.length}`} />
        <Stat label="Effort so far" value={duration(allItems.reduce((s, i) => s + (i.effort_minutes ?? 0), 0))} />
      </div>

      <SectionHeading
        title="How today's going"
        action={<Button icon="plus" onClick={() => setTicketing(true)}>New ticket</Button>}
      />

      {/* Read-only rows. Every edit goes through the status dialog, the one
          place that knows the workflow rules. */}
      <div className="table-scroll day-table">
        <table>
          <thead>
            <tr>
              <th>Status</th>
              <th>Task</th>
              <th>Stream</th>
              <th>Customer</th>
              <th className="num">Effort</th>
              <th>Due</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {allItems.map((item) => (
              <TicketRow key={item.id} item={item} memberId={memberId} date={date}
                         onMove={() => setMoving(item)} />
            ))}
          </tbody>
        </table>
      </div>

      {moving ? (
        <StatusDialog
          item={moving}
          canDelete={canDelete}
          onClose={() => setMoving(null)}
          onChange={(next, settled) => {
            patchCachedItem(memberId, date, moving.id, next);
            if (settled) invalidate("today");
          }}
        />
      ) : null}

      {ticketing ? <NewTicketDialog memberId={memberId} date={date} onClose={() => setTicketing(false)} /> : null}
    </>
  );
}

/** While any ticket is being created or moved in Jira, ask the server every
 * 3s and patch the rows in place. One timer for the whole day: it stops once
 * nothing is in flight and is cancelled on unmount. */
function useJiraPoll(who: number, date: string, entries: Entry[]) {
  const waitKey = entries
    .filter((e) => e.id > 0 && e.items.some((i) => inFlight(i.jira_state)))
    .map((e) => e.id)
    .join(",");
  useEffect(() => {
    if (!waitKey) return;
    let cancelled = false;
    const id = setInterval(async () => {
      for (const entryId of waitKey.split(",").map(Number)) {
        try {
          const state = await api.jiraState(entryId);
          if (cancelled) return;
          const byId = new Map(state.items.map((s) => [s.id, s]));
          const fix = (items: Item[]) =>
            items.map((i) => {
              const s = byId.get(i.id);
              return s
                ? { ...i, jira_state: s.jira_state, jira_issue_key: s.jira_issue_key,
                    jira_issue_url: s.jira_issue_url, jira_error: s.jira_error ?? null }
                : i;
            });
          mutate<Entry | null>(planKey(who, date), (p) => (p && p.id === entryId ? { ...p, items: fix(p.items) } : p));
          mutate<UpdatesPage>(updatesKey(who, date), (u) =>
            u && { ...u, items: u.items.map((e) => (e.id === entryId ? { ...e, items: fix(e.items) } : e)) });
        } catch {
          // A missed poll is a blip; the next tick tries again.
        }
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [who, date, waitKey]);
}

function JiraChip({ item, memberId, date }: { item: Item; memberId: number; date: string }) {
  const toast = useToast();

  async function retry() {
    patchCachedItem(memberId, date, item.id, { ...item, jira_state: "pending", jira_error: null });
    try {
      const r = await api.retryItemJira(item.id);
      if (!r.queued) {
        patchCachedItem(memberId, date, item.id, item);
        toast.error(r.reason ?? "Nothing to retry.");
      }
    } catch (e) {
      patchCachedItem(memberId, date, item.id, item);
      toast.error(`Couldn't retry: ${errorMessage(e)}`);
    }
  }

  if (item.jira_issue_key && item.jira_missing) {
    return <span className="pill pill-blocked" title="This ticket was deleted in Jira">Removed in Jira</span>;
  }
  if (inFlight(item.jira_state)) {
    return <span className="pill pill-muted">{item.jira_issue_key ? "Syncing…" : "Creating ticket…"}</span>;
  }
  if (item.jira_state === "deferred") {
    return <span className="pill pill-muted" title="Jira writes are paused; it'll be sent when they resume">Waiting for Jira</span>;
  }
  return (
    <>
      {item.jira_issue_key ? (
        item.jira_issue_url
          ? <a className="tag" href={item.jira_issue_url} target="_blank" rel="noreferrer">{item.jira_issue_key}</a>
          : <span className="tag">{item.jira_issue_key}</span>
      ) : null}
      {item.jira_state === "failed" || (item.jira_issue_key && item.jira_error) ? (
        <span className="jira-failed">
          <span className="pill pill-blocked" title={item.jira_error ?? undefined}>
            {item.jira_issue_key ? "Jira sync failed" : "Ticket not created"}
          </span>
          <button type="button" className="link-button" onClick={retry}>Retry</button>
        </span>
      ) : null}
    </>
  );
}

function TicketRow({
  item, memberId, date, onMove,
}: { item: Item; memberId: number; date: string; onMove: () => void }) {
  // A negative id is a ticket shown before the server has answered.
  const saving = item.id < 0;
  return (
    <tr className={saving ? "is-saving" : undefined}>
      <td>
        <button className={`pill pill-${item.status} pill-button`} onClick={onMove} disabled={saving}
                title="Move status">
          {statusLabel(item.status)}
        </button>
      </td>
      <td className="text">
        <span className="day-task">{item.task_type}</span>{" "}
        <JiraChip item={item} memberId={memberId} date={date} />
        {item.parent_issue_key ? (
          item.parent_issue_url
            ? <a className="tag" href={item.parent_issue_url} target="_blank" rel="noreferrer"
                 title="Parent ticket">{item.parent_issue_key}</a>
            : <span className="tag" title="Parent ticket">{item.parent_issue_key}</span>
        ) : null}
      </td>
      <td className="muted">{item.work_type}</td>
      <td>{item.customer ?? <span className="muted">—</span>}</td>
      <td className="num">{duration(item.effort_minutes)}</td>
      <td className="mono muted">{dmy(item.due_at)}</td>
      <td className="text">{item.notes ?? <span className="muted">—</span>}</td>
    </tr>
  );
}

let tempId = -1;

/** Raise an unplanned ticket. Create closes at once and the row appears
 * straight away as "Creating ticket…"; the server's copy replaces it, or it is
 * taken out again with a Retry toast. */
function NewTicketDialog({ memberId, date, onClose }: { memberId: number; date: string; onClose: () => void }) {
  const toast = useToast();
  const { workTypes, taskTypes } = useLookups();
  const [row, setRow] = useState<Draft>(blank());
  const [postAt, setPostAt] = useState("");
  const idem = useRef(newIdempotencyKey());
  const ready = draftReady(row);

  function create() {
    const body = {
      member_id: memberId,
      entry_date: date,
      post_at: postAt || null,
      plan_lines: [],
      extra_items: [{ ...draftBody(row), effort_minutes: null }],
    };
    const key = updatesKey(memberId, date);
    const tempEntryId = tempId--;
    const temp: Entry = {
      id: tempEntryId, entry_date: date, kind: "update", status: "open", member_id: memberId, member: "",
      raw_text: null, source: "web", updated_at: new Date().toISOString(),
      items: [{
        id: tempId--, plan_item_id: null, task_type_id: Number(row.task_type_id),
        task_type: taskTypes.data?.find((t) => t.id === Number(row.task_type_id))?.name ?? "",
        title: row.notes.trim(), pipeline: row.pipeline,
        work_type: workTypes.data?.find((w) => w.key === row.pipeline)?.label ?? "",
        question_types: [], customer: row.customer.trim() || null, count: row.count ? Number(row.count) : null,
        notes: row.notes.trim(), due_at: row.due_at, effort_minutes: null, status: "open",
        jira_issue_key: null, jira_issue_url: null, jira_state: row.create_jira ? "pending" : "none",
        jira_error: null, jira_missing: false, parent_issue_key: null, parent_issue_url: null,
      }],
    };
    const idemKey = idem.current;
    const send = () => {
      mutate<UpdatesPage>(key, (u) => ({
        ...(u ?? { total: 0, page: 1, page_size: 50, items: [] }),
        items: [...(u?.items ?? []), temp],
      }));
      api.createUpdate(body, idemKey).then(
        (entry) => {
          mutate<UpdatesPage>(key, (u) => u && { ...u, items: u.items.map((e) => (e.id === tempEntryId ? entry : e)) });
          invalidate("today");
        },
        (e) => {
          mutate<UpdatesPage>(key, (u) => u && { ...u, items: u.items.filter((x) => x.id !== tempEntryId) });
          toast.error(`Couldn't create the ticket: ${errorMessage(e)}`, { retry: send });
        }
      );
    };
    send();
    onClose();
  }

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      dirty={draftTouched(row)}
      title="New ticket"
      footer={
        <>
          <span className="topbar-spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="new-ticket-form" disabled={!ready}>Create ticket</Button>
        </>
      }
    >
      <form id="new-ticket-form" className="stack" onSubmit={(e) => { e.preventDefault(); if (ready) create(); }}>
        <TaskFields row={row} onPatch={(k, v) => setRow((r) => ({ ...r, [k]: v }))} />
        <SchedulePicker value={postAt} onChange={setPostAt} />
      </form>
    </Dialog>
  );
}

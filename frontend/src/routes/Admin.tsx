import { useState, type ReactNode } from "react";
import "../styles/tools.css";
import { ApiError, api, errorMessage } from "../api";
import { Async, Banner, Button, Card, Dialog, PageHeader, Tabs, useConfirm, useToast } from "../components/ui";
import { useUrlState } from "../hooks/useUrlState";
import { DateField } from "../components/DateField";
import { dmy, relativeTime, teamToday } from "../format";
import { invalidate, useApi } from "../hooks/useApi";
import type { Lookup, Skill, SyncStatus } from "../types";
import { Icon } from "../components/Icon";

type LookupKind = "task-types" | "question-types";

/** The values currently in use. They come from Jira — the backfill creates any
 * it meets — so there is nothing to add here by hand. Retiring one takes it off
 * this list and out of the forms; the tickets already using it are untouched. */
function LookupList({ kind, title, sub }: { kind: LookupKind; title: string; sub: string }) {
  const active = useApi(() => api.lookups(kind, false), [kind]);
  // Only to say how many are hidden — retired values are never listed.
  const all = useApi(() => api.lookups(kind, true), [kind]);
  const list = active;
  const retired = (all.data?.length ?? 0) - (active.data?.length ?? 0);
  const [error, setError] = useState<ApiError | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    }
  }

  const retire = (row: Lookup) =>
    run(() => api.patchLookup(kind, row.id, { is_active: !row.is_active }));

  return (
    <Card title={title} sub={sub}>
      {error ? <Banner tone="error">{error.message}</Banner> : null}

      <Async loading={list.loading} error={list.error} data={list.data}
             empty={{ title: "None in use yet" }}>
        {(rows) => (
          <div className="admin-list-scroll">
            {rows.map((row) => (
              <div className="admin-row" key={row.id}>
                <span>{row.name}</span>
                <span />
                <button className="section-action" onClick={() => retire(row)}
                        title="Take this off the list and out of the forms">
                  Retire
                </button>
              </div>
            ))}
          </div>
        )}
      </Async>
      <p className="hint">
        {list.data?.length ?? 0} in use, synced from Jira as the backfill meets them.
        {retired > 0
          ? ` ${retired} retired and hidden — their tickets still read correctly.`
          : ""}
      </p>
    </Card>
  );
}

const ROLES = ["content", "ae", "manager", "admin"];

// Slack's own format for a member id — never a username or display name,
// both of which look plausible and silently never ping anyone.
const SLACK_ID_RE = /^[UW][A-Z0-9]{6,}$/;

function invalidSlackId(value: string): ApiError | null {
  return value && !SLACK_ID_RE.test(value)
    ? new ApiError(0, "invalid_slack_id",
        "That doesn't look like a Slack member id. It should look like U0123ABCD — " +
          "copy it from their Slack profile's \"Copy member ID\", not their name.")
    : null;
}

function MemberEditor() {
  const list = useApi(() => api.members({ is_active: undefined }), []);
  const [error, setError] = useState<ApiError | null>(null);
  const [draft, setDraft] = useState<
    Record<number, { email: string; role: string; slack_user_id: string }>
  >({});
  const [adding, setAdding] = useState({
    display_name: "", email: "", role: "content", slack_user_id: "",
  });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, confirmEl] = useConfirm();

  async function add() {
    setError(null);
    const slackId = adding.slack_user_id.trim();
    const invalid = invalidSlackId(slackId);
    if (invalid) return setError(invalid);
    setBusy(true);
    try {
      await api.createMember({
        display_name: adding.display_name.trim(),
        email: adding.email.trim() || null,
        role: adding.role,
        slack_user_id: slackId || null,
      });
      setAdding({ display_name: "", email: "", role: "content", slack_user_id: "" });
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  async function remove(m: { id: number; display_name: string }) {
    const ok = await confirm({
      title: `Remove ${m.display_name}?`,
      message: "If they never logged any work they're deleted outright. If they did, their history is kept and their access is revoked instead.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setNote(null);
    try {
      const result = await api.removeMember(m.id);
      setNote(result.detail);
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    }
  }

  async function setActive(id: number, is_active: boolean) {
    setError(null);
    try {
      await api.patchMember(id, { is_active });
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    }
  }

  async function save(id: number, existingSlackId: string | null) {
    setError(null);
    const slackId = (draft[id]?.slack_user_id ?? existingSlackId ?? "").trim();
    const invalid = invalidSlackId(slackId);
    if (invalid) return setError(invalid);
    try {
      await api.patchMember(id, {
        email: draft[id]?.email?.trim() || null,
        slack_user_id: slackId || null,
        ...(draft[id]?.role ? { role: draft[id].role } : {}),
      });
      setDraft((d) => {
        const { [id]: _, ...rest } = d;
        return rest;
      });
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    }
  }

  return (
    <Card title="Members" sub="An email links a person to their Google account at sign-in.">
      {confirmEl}
      {error ? <Banner tone="error">{error.message}</Banner> : null}
      {note ? <Banner tone="info">{note}</Banner> : null}

      <div className="filter-bar">
        <input
          className="field"
          placeholder="Full name"
          aria-label="Full name"
          value={adding.display_name}
          onChange={(e) => setAdding((a) => ({ ...a, display_name: e.target.value }))}
        />
        <input
          className="field"
          type="email"
          placeholder="name@hackerearth.com"
          aria-label="Email"
          value={adding.email}
          onChange={(e) => setAdding((a) => ({ ...a, email: e.target.value }))}
          onKeyDown={(e) => e.key === "Enter" && adding.display_name.trim() && add()}
        />
        <input
          className="field"
          placeholder="Slack ID (U0123ABCD)"
          aria-label="Slack ID"
          pattern={SLACK_ID_RE.source}
          title="A Slack member id, e.g. U0123ABCD — not a username or display name"
          value={adding.slack_user_id}
          onChange={(e) => setAdding((a) => ({ ...a, slack_user_id: e.target.value }))}
          onKeyDown={(e) => e.key === "Enter" && adding.display_name.trim() && add()}
        />
        <select
          className="field"
          value={adding.role}
          onChange={(e) => setAdding((a) => ({ ...a, role: e.target.value }))}
          aria-label="Role"
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button
          className="btn btn-primary"
          disabled={busy || !adding.display_name.trim()}
          onClick={add}
        >
          {busy ? "Adding…" : "Add member"}
        </button>
      </div>
      <p className="hint" style={{ marginTop: -4, marginBottom: 12 }}>
        Give them an email and they can sign in with Google straight away — no
        restart, no deploy. A Slack ID lets the plan/update roll call @-mention them —
        copy it from their Slack profile's "Copy member ID", never their name or username.
      </p>

      <Async loading={list.loading} error={list.error} data={list.data}>
        {(rows) => (
          <div className="table-scroll" style={{ border: 0, boxShadow: "none" }}>
            <table>
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Email</th>
                  <th>Slack ID</th>
                  <th>Role</th>
                  <th>Access</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const edited = draft[m.id];
                  return (
                    <tr key={m.id}>
                      <td className="strong">{m.display_name}</td>
                      <td>
                        <input
                          className="field"
                          type="email"
                          placeholder="name@hackerearth.com"
                          aria-label={`Email for ${m.display_name}`}
                          value={edited?.email ?? m.email ?? ""}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              [m.id]: {
                                role: d[m.id]?.role ?? m.role,
                                slack_user_id: d[m.id]?.slack_user_id ?? m.slack_user_id ?? "",
                                email: e.target.value,
                              },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="field"
                          placeholder="U0123ABCD"
                          aria-label={`Slack ID for ${m.display_name}`}
                          pattern={SLACK_ID_RE.source}
                          title="A Slack member id, e.g. U0123ABCD — not a username or display name"
                          value={edited?.slack_user_id ?? m.slack_user_id ?? ""}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              [m.id]: {
                                role: d[m.id]?.role ?? m.role,
                                email: d[m.id]?.email ?? m.email ?? "",
                                slack_user_id: e.target.value,
                              },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <select
                          className="field"
                          aria-label={`Role for ${m.display_name}`}
                          value={edited?.role ?? m.role}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              [m.id]: {
                                email: d[m.id]?.email ?? m.email ?? "",
                                slack_user_id: d[m.id]?.slack_user_id ?? m.slack_user_id ?? "",
                                role: e.target.value,
                              },
                            }))
                          }
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <button
                          className={`pill ${m.is_active ? "pill-closed" : "pill-muted"} pill-button`}
                          onClick={() => setActive(m.id, !m.is_active)}
                          title={
                            m.is_active
                              ? "Revoke access — keeps all their history"
                              : "Restore access"
                          }
                        >
                          {m.is_active ? "Active" : "Inactive"}
                        </button>
                      </td>
                      <td>
                        <button
                          className="section-action"
                          disabled={!edited}
                          onClick={() => save(m.id, m.slack_user_id)}
                        >
                          Save
                        </button>
                      </td>
                      <td>
                        <button className="btn btn-danger btn-sm" onClick={() => remove(m)}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Async>
    </Card>
  );
}

const SKILL_CATEGORIES: { key: string; label: string }[] = [
  { key: "tech", label: "Tech" },
  { key: "ai", label: "AI" },
  { key: "nontech", label: "Non-tech" },
];
const SKILL_CATEGORY_LABEL = Object.fromEntries(SKILL_CATEGORIES.map((c) => [c.key, c.label]));

function SkillEditor() {
  const list = useApi(() => api.skills(), []);
  const [error, setError] = useState<ApiError | null>(null);
  const [adding, setAdding] = useState({ name: "", category: "tech" });
  const [busy, setBusy] = useState(false);

  async function add() {
    setError(null);
    const name = adding.name.trim();
    if (list.data?.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      setError({ message: `"${name}" already exists.` } as ApiError);
      return;
    }
    setBusy(true);
    try {
      await api.createSkill({
        name: adding.name.trim(),
        category: adding.category,
        sub_domain: null,
      });
      setAdding({ name: "", category: "tech" });
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  const retire = (row: Skill) =>
    api.patchSkill(row.id, { is_active: false }).then(() => list.reload());

  return (
    <Card title="Skills" sub="the catalogue people self-rate against on the Skill Graph">
      {error ? <Banner tone="error">{error.message}</Banner> : null}

      <div className="filter-bar">
        <input
          className="field"
          placeholder="Skill name"
          aria-label="Skill name"
          value={adding.name}
          onChange={(e) => setAdding((a) => ({ ...a, name: e.target.value }))}
          onKeyDown={(e) => e.key === "Enter" && adding.name.trim() && add()}
        />
        <select
          className="field"
          value={adding.category}
          onChange={(e) => setAdding((a) => ({ ...a, category: e.target.value }))}
          aria-label="Category"
        >
          {SKILL_CATEGORIES.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </select>
        <button className="btn btn-primary" disabled={busy || !adding.name.trim()} onClick={add}>
          {busy ? "Adding…" : "Add skill"}
        </button>
      </div>

      <Async loading={list.loading} error={list.error} data={list.data}
             empty={{ title: "No skills yet" }}>
        {(rows) => (
          <div className="admin-list-scroll">
            {rows.map((row) => (
              <div className="admin-row" key={row.id}>
                <span>{row.name}</span>
                <span className="muted">{SKILL_CATEGORY_LABEL[row.category] ?? row.category}{row.sub_domain ? ` · ${row.sub_domain}` : ""}</span>
                <button className="section-action" onClick={() => retire(row)}
                        title="Take this off the list — existing ratings on it are kept">
                  Retire
                </button>
              </div>
            ))}
          </div>
        )}
      </Async>
    </Card>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function SkillWindow() {
  const win = useApi(() => api.skillWindow(), []);
  const list = useApi(() => api.members({ is_active: undefined }), []);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggleDay(day: number) {
    if (!win.data) return;
    const days = win.data.open_weekdays.includes(day)
      ? win.data.open_weekdays.filter((d) => d !== day)
      : [...win.data.open_weekdays, day];
    setError(null);
    setBusy(true);
    try {
      await api.setSkillWindow({ open_weekdays: days });
      win.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  async function toggleExcluded(memberId: number) {
    if (!win.data) return;
    const excluded = win.data.excluded_member_ids.includes(memberId)
      ? win.data.excluded_member_ids.filter((id) => id !== memberId)
      : [...win.data.excluded_member_ids, memberId];
    setError(null);
    setBusy(true);
    try {
      await api.setSkillWindow({ excluded_member_ids: excluded });
      win.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Skill Graph entry window"
          sub="which days people can enter their own scores, and who sits out of the exercise">
      {error ? <Banner tone="error">{error.message}</Banner> : null}

      <Async loading={win.loading} error={win.error} data={win.data}>
        {(w) => (
          <>
            <div className="skill-legend" style={{ marginBottom: 14 }}>
              {WEEKDAYS.map((label, day) => (
                <button
                  key={day}
                  className={`pill pill-button ${w.open_weekdays.includes(day) ? "pill-active" : "pill-inactive"}`}
                  disabled={busy}
                  aria-pressed={w.open_weekdays.includes(day)}
                  onClick={() => toggleDay(day)}
                  title={w.open_weekdays.includes(day) ? "Open — click to close" : "Closed — click to open"}
                >
                  {label}
                </button>
              ))}
            </div>

            <p className="hint" style={{ marginBottom: 10 }}>
              Excluded from the exercise — they won't be asked to rate themselves and won't
              appear in the Skill Graph views:
            </p>
            <Async loading={list.loading} error={list.error} data={list.data}>
              {(members) => (
                <div className="skill-legend">
                  {members.map((m) => (
                    <button
                      key={m.id}
                      className={`pill pill-button ${w.excluded_member_ids.includes(m.id) ? "pill-inactive" : "pill-active"}`}
                      disabled={busy}
                      aria-pressed={!w.excluded_member_ids.includes(m.id)}
                      onClick={() => toggleExcluded(m.id)}
                      title={w.excluded_member_ids.includes(m.id) ? "Excluded — click to include" : "Included — click to exclude"}
                    >
                      {m.display_name}
                    </button>
                  ))}
                </div>
              )}
            </Async>
          </>
        )}
      </Async>
    </Card>
  );
}

/** Company-wide days off — set once here, everyone sees it. Distinct from a
 * person's own leave: this cancels the day's plan/update nag for the whole
 * team and stops the Slack roll call from posting at all, not just from
 * pinging one person. */
function HolidayEditor() {
  const list = useApi(() => api.holidays(), []);
  const [error, setError] = useState<ApiError | null>(null);
  const [name, setName] = useState("");
  const [date, setDate] = useState(teamToday());
  const [busy, setBusy] = useState(false);

  async function add() {
    setError(null);
    setBusy(true);
    try {
      await api.addHoliday(date, name.trim());
      setName("");
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  async function remove(on: string) {
    setError(null);
    try {
      await api.removeHoliday(on);
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    }
  }

  return (
    <Card
      title="Company holidays"
      sub="no plan/update nag for anyone that day, and Slack doesn't post at all"
    >
      {error ? <Banner tone="error">{error.message}</Banner> : null}

      <div className="filter-bar">
        <input
          className="field"
          placeholder="e.g. Diwali"
          aria-label="Holiday name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && name.trim() && add()}
        />
        <DateField value={date} min={teamToday()} ariaLabel="Holiday date" onChange={setDate} />
        <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={add}>
          {busy ? "Adding…" : "+ Add holiday"}
        </button>
      </div>

      <Async loading={list.loading} error={list.error} data={list.data}
             empty={{ title: "No upcoming holidays marked" }}>
        {(rows) => (
          <div className="admin-list-scroll">
            {rows.map((h) => (
              <div className="admin-row" key={h.date}>
                <span className="holiday-badge">
                  <span className="holiday-badge-icon"><Icon name="calendar" /></span>
                  {h.name}
                </span>
                <span className="mono muted">{dmy(h.date)}</span>
                <button className="section-action" onClick={() => remove(h.date)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </Async>
    </Card>
  );
}

/** Day of the week in the team's timezone, 0 = Sunday. */
const teamWeekday = () => new Date(`${teamToday()}T00:00:00Z`).getUTCDay();

/** A manual escape hatch for "Monday was a holiday, the team's still
 * offline": opens the Mon/Fri weekly-plan window on any other day,
 * self-expiring at midnight so it never bleeds into an unrelated day. */
function WeeklyPlanOverrideCard() {
  const override = useApi(() => api.weeklyPlanOverride(), [], { key: "weekly-plan-override" });
  const toast = useToast();
  const [confirm, confirmEl] = useConfirm();
  const [busy, setBusy] = useState<"monday" | "friday" | "close" | "">("");

  const day = teamWeekday();
  const naturallyOpen = day === 1 ? "monday" : day === 5 ? "friday" : null;

  async function run(phase: "monday" | "friday" | "close") {
    if (phase !== "close") {
      const ok = await confirm({
        title: phase === "monday" ? "Open Monday plan filing now?" : "Open Friday achievements now?",
        message: "This opens it for the whole team, ahead of its normal day. It closes on its own at midnight.",
        confirmLabel: "Open it",
      });
      if (!ok) return;
    }
    setBusy(phase);
    try {
      if (phase === "close") await api.closeWeeklyPlanOverride();
      else await api.openWeeklyPlanOverride(phase);
      override.reload();
      invalidate("weekly-plan-window");
      toast.success(phase === "close" ? "Override closed" : "Window opened for the team");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <Card
      title="Weekly plan override"
      sub="Open the Monday or Friday window early, for example when Monday was a holiday."
    >
      {confirmEl}
      <Async loading={override.loading} error={override.error} reload={override.reload} data={override.data}>
        {(state) =>
          state.phase ? (
            <div className="admin-row">
              <span>
                <strong>{state.phase === "monday" ? "Monday plan filing" : "Friday achievements"}</strong>{" "}
                is open early{state.opened_by ? `, opened by ${state.opened_by}` : ""}.
              </span>
              <span className="muted">Closes automatically at midnight.</span>
              <Button size="sm" loading={busy === "close"} onClick={() => run("close")}>Close now</Button>
            </div>
          ) : (
            <div className="btn-row">
              <Button disabled={!!busy || naturallyOpen === "monday"} loading={busy === "monday"}
                      title={naturallyOpen === "monday" ? "It's already Monday" : undefined}
                      onClick={() => run("monday")}>
                Open Monday plan now
              </Button>
              <Button disabled={!!busy || naturallyOpen === "friday"} loading={busy === "friday"}
                      title={naturallyOpen === "friday" ? "It's already Friday" : undefined}
                      onClick={() => run("friday")}>
                Open Friday achievements now
              </Button>
            </div>
          )
        }
      </Async>
    </Card>
  );
}

/* ── integrations ─────────────────────────────────────────────────────────── */

const SOURCES: { key: string; name: string; what: string }[] = [
  { key: "jira_backfill", name: "Jira", what: "Tickets filed from plans and updates, and work assigned in Jira." },
  { key: "content_requests", name: "Content requests", what: "The TCE content request queue." },
  { key: "content_issues", name: "Content issues", what: "Issues reported against questions." },
  { key: "redash", name: "Redash", what: "Candidate usage behind Content health." },
];

/** Flatten a Slack dry-run result into the lines that would be posted. */
function previewLines(result: Record<string, unknown>): string[] {
  const block = (b: Record<string, unknown>) => [String(b.parent ?? ""), ...((b.replies as string[]) ?? [])];
  if (Array.isArray(result.entries)) return (result.entries as Record<string, unknown>[]).flatMap(block);
  if ("parent" in result) return block(result);
  return [String(result.detail ?? "Nothing to post.")];
}

function SourceCard({
  row, name, what, children, synced = true,
}: { row?: SyncStatus; name: string; what: string; children?: ReactNode; synced?: boolean }) {
  const status = row?.last_status ?? null;
  const tone = status === "ok" ? "pill-closed" : status === "running" ? "pill-in_progress"
    : status === "error" || status === "auth_failed" ? "pill-blocked" : "pill-muted";
  const label = status === "ok" ? "Working" : status === "running" ? "Syncing"
    : status === "auth_failed" ? "Sign-in failed" : status === "error" ? "Failing" : "Not synced yet";
  return (
    <Card
      className="integration-card"
      title={name}
      sub={what}
      action={synced ? <span className={`pill ${tone}`}>{label}</span> : null}
    >
      {synced ? (
        <p className="muted integration-when">
          {row?.last_synced_at ? `Last synced ${relativeTime(row.last_synced_at)}` : "Never synced"}
        </p>
      ) : null}
      {row?.last_error && status !== "ok" ? <Banner tone="error">{row.last_error}</Banner> : null}
      {children ? <div className="btn-row">{children}</div> : null}
    </Card>
  );
}

function Integrations() {
  const sync = useApi(() => api.syncStatus(), [], { key: "sync-status" });
  const toast = useToast();
  const [confirm, confirmEl] = useConfirm();
  const [busy, setBusy] = useState("");
  const [preview, setPreview] = useState<{ title: string; lines: string[] } | null>(null);

  async function act<T>(label: string, fn: () => Promise<T>, done: (r: T) => void) {
    setBusy(label);
    try {
      done(await fn());
      sync.reload();
    } catch (e) {
      toast.error(errorMessage(e), { retry: () => void act(label, fn, done) });
    } finally {
      setBusy("");
    }
  }

  async function rollCall(phase: "morning" | "evening") {
    const ok = await confirm({
      title: `Post the ${phase === "morning" ? "plan" : "update"} roll call now?`,
      message: "It goes to the team channel straight away instead of at its scheduled time (11:05 / 19:35).",
      confirmLabel: "Post to Slack",
    });
    if (!ok) return;
    await act(phase, () => api.slackRollCall(phase), (r) =>
      r.posted === false ? toast.error(`Not posted: ${String(r.reason ?? "unknown reason")}`) : toast.success("Roll call posted"));
  }

  const rows = new Map((sync.data ?? []).map((r) => [r.key, r]));
  const others = (sync.data ?? []).filter((r) => !SOURCES.some((s) => s.key === r.key));

  return (
    <>
      {confirmEl}
      {sync.error ? <Banner tone="error" action={<Button size="sm" onClick={sync.reload}>Retry</Button>}>{sync.error.message}</Banner> : null}
      <div className="integration-grid">
        {SOURCES.map((s) => (
          <SourceCard key={s.key} row={rows.get(s.key)} name={s.name} what={s.what}>
            {s.key === "jira_backfill" ? (
              <>
                <Button size="sm" loading={busy === "jira-health"} disabled={!!busy}
                        onClick={() => act("jira-health", () => api.jiraHealth(), (r) =>
                          r.ok ? toast.success(`Jira credentials work${r.account ? ` (signed in as ${r.account})` : ""}`)
                               : toast.error(`Jira credentials failed: ${r.error ?? "check the token and base URL"}`))}>
                  Check credentials
                </Button>
                <Button size="sm" loading={busy === "retry"} disabled={!!busy}
                        onClick={() => act("retry", () => api.retryPendingJira(), (r) =>
                          toast.success(r.retried ? `Retried ${r.retried} stuck ticket${r.retried > 1 ? "s" : ""}` : "Nothing was stuck"))}>
                  Retry stuck tickets
                </Button>
              </>
            ) : s.key === "content_requests" ? (
              <Button size="sm" loading={busy === "cr"} disabled={!!busy}
                      onClick={() => act("cr", () => api.syncContentRequests(), (r) =>
                        r.started === false ? toast.error(r.reason === "running" ? "A sync is already running." : "Synced moments ago; try again shortly.")
                                            : toast.success("Content requests sync started"))}>
                Sync now
              </Button>
            ) : null}
          </SourceCard>
        ))}

        <SourceCard name="Slack" what="Daily digests and the 11:05 / 19:35 roll calls." synced={false}>
          {(["plan", "update"] as const).map((kind) => (
            <Button key={kind} size="sm" loading={busy === kind} disabled={!!busy}
                    onClick={() => act(kind, () => api.slackDigest(kind, true), (r) =>
                      setPreview({ title: `Today's ${kind} digest (preview)`, lines: previewLines(r) }))}>
              Preview {kind} digest
            </Button>
          ))}
          <Button size="sm" loading={busy === "morning"} disabled={!!busy} onClick={() => rollCall("morning")}>
            Post plan roll call
          </Button>
          <Button size="sm" loading={busy === "evening"} disabled={!!busy} onClick={() => rollCall("evening")}>
            Post update roll call
          </Button>
        </SourceCard>

        {others.map((r) => <SourceCard key={r.key} row={r} name={r.key} what="Background sync." />)}
      </div>

      {preview ? (
        <Dialog open wide title={preview.title} onClose={() => setPreview(null)}
                footer={<><span className="topbar-spacer" /><Button onClick={() => setPreview(null)}>Close</Button></>}>
          <p className="hint">Nothing was sent. This is what would be posted.</p>
          <pre className="slack-preview">{preview.lines.filter(Boolean).join("\n\n")}</pre>
        </Dialog>
      ) : null}
    </>
  );
}

type Section = "people" | "calendar" | "taxonomy" | "integrations";

export function Admin() {
  const [section] = useUrlState<Section>("section", "people");
  return (
    <>
      <PageHeader title="Settings" lead="People, the team calendar, what the forms offer, and connected tools." />
      <Tabs
        label="Settings sections"
        param="section"
        items={[
          { value: "people", label: "People" },
          { value: "calendar", label: "Calendar" },
          { value: "taxonomy", label: "Taxonomy" },
          { value: "integrations", label: "Integrations" },
        ]}
      />
      <div className="settings-panel stack">
        {section === "calendar" ? (
          <>
            <HolidayEditor />
            <WeeklyPlanOverrideCard />
            <SkillWindow />
          </>
        ) : section === "taxonomy" ? (
          <>
            <div className="grid cols-2">
              <LookupList kind="task-types" title="Work types" sub="Synced from Jira. Offered on the plan and update forms." />
              <LookupList kind="question-types" title="Question types" sub="Synced from Jira. An optional tag on each ticket." />
            </div>
            <SkillEditor />
          </>
        ) : section === "integrations" ? (
          <Integrations />
        ) : (
          <MemberEditor />
        )}
      </div>
    </>
  );
}

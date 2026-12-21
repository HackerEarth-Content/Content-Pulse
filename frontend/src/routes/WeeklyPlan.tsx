import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../api";
import { RichText } from "../components/RichText";
import { Banner, Button, PageHeader, Segmented, Skeleton, useToast } from "../components/ui";
import { PeriodStepper } from "../components/PeriodStepper";
import "../styles/analytics.css";
import { isBlankHtml } from "../richtext";
import { dmy } from "../format";
import { mutate, useApi } from "../hooks/useApi";
import { useUrlState } from "../hooks/useUrlState";
import type { CurrentUser, WeeklyPlanItem, WeeklyPlanStatus } from "../types";

const STATUS_LABEL: Record<WeeklyPlanStatus, string> = {
  yet_to_start: "Yet to start",
  in_progress: "In progress",
  blocked: "Blocked",
  completed: "Completed",
};
// Ticket pill colours already exist for the same meanings.
const PILL_KEY: Record<WeeklyPlanStatus, string> = {
  yet_to_start: "open", in_progress: "in_progress", blocked: "blocked", completed: "closed",
};
// `yet_to_start` is a creation-only default — never a settable target again.
const SETTABLE: WeeklyPlanStatus[] = ["in_progress", "blocked", "completed"];
const UNDO_MS = 6000;

const initial = (name: string) => (name.slice(0, 1) || "?").toUpperCase();
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const WEEKS_BACK = 26;

/** Mondays from `monday` back WEEKS_BACK weeks, newest first, built in UTC so
 * no timezone can shift the day. */
function recentMondays(monday: string): string[] {
  const [y, m, d] = monday.split("-").map(Number);
  return Array.from({ length: WEEKS_BACK }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d - 7 * i)).toISOString().slice(0, 10));
}

const weekLabel = (w: string, i: number) =>
  i === 0 ? "This week" : i === 1 ? "Last week" : `Week of ${dmy(w)}`;

type Key = readonly (string | number | null)[];

/** Filed Monday, reported Friday. Every edit lands on screen at once and
 * saves in the background; a failure puts it back and says why. */
export function WeeklyPlan({ me }: { me: CurrentUser["member"] }) {
  const isLead = me?.role === "admin" || me?.role === "manager";
  const isAdmin = me?.role === "admin";
  const win = useApi(() => api.weeklyPlanWindow(), [], { key: "weekly-plan-window", staleMs: 60_000 });
  const members = useApi(() => api.members(), [], { key: "members", enabled: isLead, staleMs: 5 * 60_000 });

  const thisWeek = win.data?.week_start ?? "";
  const [weekParam, setWeekParam] = useUrlState<string>("week", "");
  const [memberParam, setMemberParam] = useUrlState<string>("member", "");
  const weeks = thisWeek ? recentMondays(thisWeek) : [];
  const week = (weeks.includes(weekParam) && weekParam) || thisWeek;
  const viewingAll = isLead && memberParam === "all";
  const who = viewingAll ? null : (isLead && Number(memberParam)) || me?.id || null;
  const isThisWeek = week === thisWeek;
  const viewingSelf = !viewingAll && who === me?.id && isThisWeek;

  const key: Key = ["weekly-plan", week, viewingAll ? "all" : who];
  const items = useApi(
    () => api.weeklyPlan(week, viewingAll || !isLead ? undefined : who ?? undefined),
    [week, viewingAll, who, isLead],
    { key, enabled: Boolean(week) && (viewingAll || who !== null), keepPreviousData: true }
  );

  if (!me) {
    return <Banner tone="warn">Your account isn't linked to a team member, so there's no weekly plan to file.</Banner>;
  }

  const canAdd = viewingSelf && Boolean(win.data?.can_add);
  const canReview = viewingSelf && Boolean(win.data?.can_review);
  const lead = !viewingSelf
    ? isAdmin
      ? "Viewing another week or person. As an admin you can change any item's status."
      : !isThisWeek
        ? "A past week. Read only."
        : viewingAll ? "The whole team's week. Read only." : "Someone else's week. Read only."
    : canAdd
      ? "Add what you're picking up this week. Status can change any day; achievements open on Friday."
      : canReview
        ? "It's Friday: record what came of each item."
        : "New items open on Monday and Friday. Status can change any day.";

  return (
    <>
      <PageHeader title="Weekly plan" lead={lead} />
      {week ? (
        <PeriodStepper
          noun="week"
          value={week}
          display={weekLabel(week, weeks.indexOf(week))}
          options={weeks.map((w, i) => ({ value: w, label: weekLabel(w, i) }))}
          onChange={(w) => setWeekParam(w === thisWeek ? null : w)}
        >
          {isLead ? (
              <select
                className="field"
                value={viewingAll ? "all" : who ?? ""}
                onChange={(e) => setMemberParam(e.target.value === String(me.id) ? null : e.target.value)}
                aria-label="Whose plan"
              >
                <option value="all">Everyone</option>
                {(members.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name}</option>
                ))}
              </select>
          ) : null}
        </PeriodStepper>
      ) : null}

      {win.error ? <Banner tone="error">{win.error.message}</Banner> : null}
      {items.loading || !week ? (
        <Skeleton />
      ) : items.error ? (
        <Banner tone="error" action={<Button size="sm" onClick={items.reload}>Try again</Button>}>
          {items.error.message}
        </Banner>
      ) : (
        <div className="wp-list">
          {(items.data ?? []).map((item) => (
            <PlanItem key={item.id} item={item} cacheKey={key} editable={viewingSelf}
                      canSetStatus={viewingSelf || isAdmin}
                      canReword={canAdd} canReview={canReview} />
          ))}
          {(items.data ?? []).length === 0 && !canAdd ? (
            <p className="muted">Nothing planned for this week.</p>
          ) : null}
          {canAdd ? <AddItem week={week} cacheKey={key} meId={me.id} meName={me.display_name} /> : null}
        </div>
      )}
    </>
  );
}

let tempId = -1;

/** Always-visible input: Enter adds the item instantly and keeps focus for
 * the next one. */
function AddItem({ week, cacheKey, meId, meName }: { week: string; cacheKey: Key; meId: number; meName: string }) {
  const toast = useToast();
  const [text, setText] = useState("");

  function add() {
    const action = text.trim();
    if (!action) return;
    const html = escapeHtml(action);
    const temp: WeeklyPlanItem = {
      id: tempId--, member_id: meId, member: meName, week_start: week, action: html,
      achievement: null, status: "yet_to_start", updated_at: new Date().toISOString(),
    };
    const send = () => {
      mutate<WeeklyPlanItem[]>(cacheKey, (xs) => [...(xs ?? []), temp]);
      api.createWeeklyPlanItem(week, html).then(
        (saved) => mutate<WeeklyPlanItem[]>(cacheKey, (xs) => (xs ?? []).map((x) => (x.id === temp.id ? saved : x))),
        (e) => {
          mutate<WeeklyPlanItem[]>(cacheKey, (xs) => (xs ?? []).filter((x) => x.id !== temp.id));
          toast.error(`Couldn't add "${action}": ${errorMessage(e)}`, { retry: send });
        }
      );
    };
    send();
    setText("");
  }

  return (
    <form className="wp-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
      <input
        className="field"
        aria-label="New item"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="What are you picking up this week? Press Enter to add"
        autoComplete="off"
      />
      <Button variant="primary" type="submit" disabled={!text.trim()}>Add item</Button>
    </form>
  );
}

function PlanItem({
  item, cacheKey, editable, canSetStatus, canReword, canReview,
}: { item: WeeklyPlanItem; cacheKey: Key; editable: boolean; canSetStatus: boolean; canReword: boolean; canReview: boolean }) {
  const toast = useToast();
  const saving = item.id < 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.action);
  const [achievement, setAchievement] = useState(item.achievement ?? "");
  // Follow the server's copy unless the person is mid-edit.
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setAchievement(item.achievement ?? "");
  }, [item.achievement]);

  const replace = (next: WeeklyPlanItem | null) =>
    mutate<WeeklyPlanItem[]>(cacheKey, (xs) =>
      next === null ? (xs ?? []).filter((x) => x.id !== item.id) : (xs ?? []).map((x) => (x.id === item.id ? next : x)));

  /** Optimistic PATCH: show `optimistic` now, the server's row when it
   * answers, the original back (with a Retry) if it fails. */
  function patch(body: { status?: string; achievement?: string; action?: string }, optimistic: WeeklyPlanItem, what: string) {
    replace(optimistic);
    api.patchWeeklyPlanItem(item.id, body).then(replace, (e) => {
      replace(item);
      toast.error(`Couldn't save ${what}: ${errorMessage(e)}`, { retry: () => patch(body, optimistic, what) });
    });
  }

  function remove() {
    // Gone from the screen now; the DELETE goes out once the undo window has
    // passed, so Undo needs no second request.
    replace(null);
    let undone = false;
    const timer = setTimeout(() => {
      if (undone) return;
      api.deleteWeeklyPlanItem(item.id).catch((e) => {
        mutate<WeeklyPlanItem[]>(cacheKey, (xs) => [...(xs ?? []), item].sort((a, b) => a.id - b.id));
        toast.error(`Couldn't delete: ${errorMessage(e)}`);
      });
    }, UNDO_MS);
    toast.show({
      tone: "success",
      message: "Item deleted",
      duration: UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          undone = true;
          clearTimeout(timer);
          mutate<WeeklyPlanItem[]>(cacheKey, (xs) => [...(xs ?? []), item].sort((a, b) => a.id - b.id));
        },
      },
    });
  }

  function saveAction() {
    setEditing(false);
    if (isBlankHtml(draft) || draft === item.action) return setDraft(item.action);
    patch({ action: draft }, { ...item, action: draft }, "the item");
  }

  function saveAchievement(e: React.FocusEvent) {
    // Focus moving inside the editor (e.g. its toolbar) isn't leaving it.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    focused.current = false;
    if (achievement === (item.achievement ?? "")) return;
    patch({ achievement }, { ...item, achievement: isBlankHtml(achievement) ? null : achievement }, "the achievement");
  }

  const statusChoices = item.status === "yet_to_start" ? (["yet_to_start", ...SETTABLE] as WeeklyPlanStatus[]) : SETTABLE;

  return (
    <article className={`card wp-item${saving ? " is-saving" : ""}`}>
      <header className="wp-item-head">
        <span className="wp-person">
          <span className="wp-avatar" aria-hidden="true">{initial(item.member)}</span>
          {item.member}
        </span>
        {canSetStatus && !saving ? (
          <Segmented
            label="Status"
            items={statusChoices.map((s) => ({ value: s, label: STATUS_LABEL[s], disabled: s === "yet_to_start" }))}
            value={item.status}
            onChange={(s) => s !== item.status && patch({ status: s }, { ...item, status: s }, "the status")}
          />
        ) : (
          <span className={`pill pill-${PILL_KEY[item.status]}`}>{STATUS_LABEL[item.status]}</span>
        )}
      </header>

      <div className="wp-item-body">
        {editing ? (
          <div className="stack">
            <RichText value={draft} onChange={setDraft} />
            <div className="btn-row">
              <Button size="sm" onClick={() => { setDraft(item.action); setEditing(false); }}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={saveAction} disabled={isBlankHtml(draft)}>Save item</Button>
            </div>
          </div>
        ) : (
          <RichText value={item.action} readOnly />
        )}
        {editable && canReword && !editing && !saving ? (
          <div className="wp-item-actions">
            <Button size="sm" variant="quiet" icon="edit" onClick={() => { setDraft(item.action); setEditing(true); }}>Edit</Button>
            <Button size="sm" variant="quiet" icon="trash" onClick={remove}>Delete</Button>
          </div>
        ) : null}
      </div>

      <div className="wp-achievement">
        <span className="label">Achievement</span>
        {editable && canReview && !saving ? (
          // Saves when focus leaves the editor; no separate Save button.
          <div onFocus={() => { focused.current = true; }} onBlur={saveAchievement}>
            <RichText value={achievement} onChange={setAchievement} placeholder="What came of it? Saves when you click away." />
          </div>
        ) : item.achievement ? (
          <RichText value={item.achievement} readOnly />
        ) : (
          <span className="muted">{editable ? "Opens on Friday." : "Not reported yet."}</span>
        )}
      </div>
    </article>
  );
}

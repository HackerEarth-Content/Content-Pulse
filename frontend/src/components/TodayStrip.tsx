import { Link, useLocation } from "react-router-dom";
import { dayMon } from "../format";
import { Icon } from "./Icon";
import type { State } from "../hooks/useApi";
import type { CurrentUser, TodayStatus } from "../types";

/** Today's plan/update state, on every page.
 *
 * The two "+ Plan / + Update" buttons used to sit in the header saying nothing.
 * This says whether *you* have filed yet, and how many of your own tickets
 * are planned/updated today — with the action attached to the sentence
 * rather than floating beside it.
 */
export function TodayStrip({
  me, today,
}: { me: CurrentUser["member"]; today: State<TodayStatus | null> }) {
  // Already on the page the CTA would send you to — the link is redundant there.
  const onMyDay = useLocation().pathname === "/my-day";

  if (today.loading || !today.data) return null;
  const t = today.data;

  // Computed server-side. Inferring it from absence in `no_plan_yet` silently
  // read admins as "already planned", because they weren't in the list at all.
  const iPlanned = t.you.planned;
  const iUpdated = t.you.updated;

  // On leave: nothing is due, so no nag and no call to action (T6).
  const onLeave = !!t.you.on_leave;
  const call = !me || onLeave
    ? null
    : !iPlanned
      ? { to: "/my-day", label: "Plan your day", tone: "primary" as const }
      : !iUpdated
        ? { to: "/my-day", label: "Log today's progress", tone: "primary" as const }
        : { to: "/my-day", label: "Open my day", tone: "secondary" as const };

  const state = !me || onLeave ? "none" : iUpdated ? "done" : iPlanned ? "planned" : "todo";

  // A holiday overrides the whole strip — nobody's plan is due, so the usual
  // nag and CTA would just be noise.
  const holiday = t.you.holiday ?? t.holiday;
  const todayIso = t.team_today ?? t.date;
  if (holiday) {
    return (
      <section className="today-strip today-strip--holiday" aria-label="Today">
        <span className="today-dot today-dot--holiday" />
        <span className="today-mine">
          <Icon name="sparkle" /> <strong>{holiday}</strong>: no plan needed today.
        </span>
        {t.next_holiday && t.next_holiday.date !== todayIso ? (
          <NextHoliday holiday={t.next_holiday} />
        ) : null}
      </section>
    );
  }

  return (
    <section className="today-strip" aria-label="Today">
      <span className={`today-dot today-dot--${state}`} />

      <span className="today-mine">
        {!me ? (
          <>Not linked to a team member. You can read, but not log work.</>
        ) : onLeave ? (
          <>
            <strong>On leave today.</strong> Nothing is due.
          </>
        ) : iUpdated ? (
          <>
            <strong>You're done for today.</strong> Plan filed and updated.
          </>
        ) : iPlanned ? (
          <>
            <strong>Your plan is in.</strong> No update logged yet.
          </>
        ) : (
          <>
            <strong>Today's plan isn't in.</strong> Due by 11:59am.
          </>
        )}
      </span>

      <span className="today-team">
        {me ? (
          <>
            <span className="today-stat" title="Your tickets today">
              <b className="mono">{t.you.planned_count}</b>
              <span> tickets planned</span>
            </span>
            <span className="today-stat" title="Your tickets updated today">
              <b className="mono">{t.you.updated_count}</b>
              <span> updated</span>
            </span>
          </>
        ) : null}
      </span>

      {t.next_holiday ? <NextHoliday holiday={t.next_holiday} /> : null}

      {call && !onMyDay ? (
        <Link className={`btn btn-${call.tone} btn-sm today-cta`} to={call.to}>
          {call.label}
        </Link>
      ) : null}
    </section>
  );
}

/** Visible on every page, same as the rest of the strip — a holiday coming
 * up is exactly the kind of thing nobody should have to open Admin to see. */
function NextHoliday({ holiday }: { holiday: { date: string; name: string } }) {
  return (
    <span className="today-holiday" title={`Next holiday: ${holiday.name}`}>
      <span className="today-holiday-icon"><Icon name="calendar" /></span>
      <span>{holiday.name}</span>
      <span className="mono">{dayMon(holiday.date)}</span>
    </span>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { changeCalendarAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { addDays, calendarDay } from "@/lib/calendar/dates";
import { CALENDAR_YEARS, schoolDay } from "@/lib/calendar/school-dates";
import { publicSchoolEvents } from "@/lib/calendar/school-feed";
import { loadCalendarEventEdits, loadSchoolCalendar, schoolEventKey, type CalendarPcEvent } from "@/lib/calendar/store";
import { requireAdminPage } from "@/lib/page";
import { sydneyDateKey } from "@/lib/public-paths";

export const metadata: Metadata = { title: "Manage calendar" };

const dateLabel = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function PcEventForm({ year, event }: { year: number; event?: CalendarPcEvent }) {
  return (
    <form action={changeCalendarAction} className="form calendar-admin-form" aria-label={event ? `Edit ${event.title}` : "Add P&C event"}>
      <input type="hidden" name="year" value={year} />
      {event && <input type="hidden" name="id" value={event.id} />}
      <label className="field">Event name<input name="title" maxLength={180} required defaultValue={event?.title} /></label>
      <label className="field">Date<input name="day" type="date" required defaultValue={event?.day} /></label>
      <label className="field">Start time (optional)<input name="startTime" type="time" defaultValue={event?.startTime ?? ""} /></label>
      <div className="actions-row">
        <button className="btn btn-small" name="intent" value="save-pc">{event ? "Save event" : "Add event"}</button>
        {event && <button className="btn btn-danger btn-small" name="intent" value="remove-pc">Remove event</button>}
      </div>
    </form>
  );
}

export default async function AdminCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, { db, now, viewer }] = await Promise.all([searchParams, requireAdminPage("/admin/calendar")]);
  if (!viewer.isAdmin) return <AdminShell current="/admin/calendar" isAdmin={false} title="Manage calendar">{null}</AdminShell>;

  const currentYear = Number(sydneyDateKey(now).slice(0, 4));
  const requestedYear = typeof params.year === "string" ? Number(params.year) : currentYear;
  const year = CALENDAR_YEARS.find(item => item === requestedYear) ?? CALENDAR_YEARS[CALENDAR_YEARS.length - 1]!;
  const [calendar, edits, { events, fallback }] = await Promise.all([loadSchoolCalendar(db), loadCalendarEventEdits(db, year), publicSchoolEvents()]);
  const terms = calendar.terms.filter(term => term[2].startsWith(`${year}-`));
  const imported = events.filter(event => event.kind === "pc" && event.day.startsWith(`${year}-`))
    .sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
  const feedPupilFree = new Set(events.filter(event => event.kind === "pupil-free").map(event => event.day));
  const pupilFreeDays: { day: string; shown: boolean; edited: boolean }[] = [];
  for (let day = `${year}-01-01`; day < `${year + 1}-01-01`; day = addDays(day, 1)) {
    const shown = schoolDay(day, calendar, feedPupilFree.has(day)).pupilFree;
    const edited = calendar.pupilFreeOverrides[day] !== undefined;
    if (shown || edited) pupilFreeDays.push({ day, shown, edited });
  }

  return (
    <AdminShell current="/admin/calendar" isAdmin title="Manage calendar" flash={flashFrom(params)}>
      <nav aria-label="Calendar year" className="actions-row">
        {CALENDAR_YEARS.map(option => <Link key={option} className="btn btn-secondary btn-small" aria-current={year === option ? "page" : undefined}
          href={`/admin/calendar?year=${option}`}>{option}</Link>)}
        <Link href={`/calendar?month=${year}-01`} prefetch={false}>View public calendar</Link>
      </nav>

      <section className="box" aria-labelledby="pc-events-title">
        <h2 id="pc-events-title">P&amp;C events</h2>
        <PcEventForm year={year} />
        {edits.local.length > 0 && <h3>Events added here</h3>}
        {edits.local.map(event => <PcEventForm key={event.id} year={year} event={event} />)}
        <h3>Events from School Bytes</h3>
        <p className="hint">Hide an imported event to remove it from this directory’s calendar. Restore it here when needed.</p>
        {fallback && <p className="hint">The school feed is unavailable. Showing its saved dates.</p>}
        {imported.length === 0 && <p>No imported P&amp;C events for {year}.</p>}
        <ul className="calendar-admin-list">
          {imported.map(event => {
            const key = schoolEventKey(event);
            const hidden = edits.hidden.has(key);
            return <li key={key}>
              <span><time dateTime={event.day}>{dateLabel.format(calendarDay(event.day))}</time> · {event.title}</span>
              <form action={changeCalendarAction} className="inline-form">
                <input type="hidden" name="year" value={year} />
                <input type="hidden" name="day" value={event.day} />
                <input type="hidden" name="title" value={event.title} />
                <button className="btn btn-secondary btn-small" name="intent" value={hidden ? "restore-imported" : "hide-imported"}>
                  {hidden ? "Restore event" : "Hide event"}
                </button>
              </form>
            </li>;
          })}
        </ul>
      </section>

      <section className="box" aria-labelledby="term-dates-title">
        <h2 id="term-dates-title">Term dates</h2>
        <p className="hint">The staff start sets Week 1. The first and last student days set the holiday schedule’s boundaries.</p>
        {terms.map(([number, staffStart, studentStart, studentEnd]) => (
          <form action={changeCalendarAction} className="form calendar-admin-form" key={number} aria-label={`Term ${number} dates`}>
            <h3>Term {number}</h3>
            <input type="hidden" name="year" value={year} />
            <input type="hidden" name="term" value={number} />
            <label className="field">Staff start<input type="date" name="staffStart" defaultValue={staffStart} required /></label>
            <label className="field">First day for students<input type="date" name="studentStart" defaultValue={studentStart} required /></label>
            <label className="field">Last day for students<input type="date" name="studentEnd" defaultValue={studentEnd} required /></label>
            {number === 1 && <label className="check calendar-admin-confirm"><input type="checkbox" name="confirmActive" />
              <span>Confirm a change to an active Term 1 start. This date also sets the listing year.</span>
            </label>}
            <button className="btn btn-secondary btn-small" name="intent" value="save-term">Save Term {number}</button>
          </form>
        ))}
      </section>

      <section className="box" aria-labelledby="pupil-free-title">
        <h2 id="pupil-free-title">Pupil-free days</h2>
        <form action={changeCalendarAction} className="form calendar-admin-form" aria-label="Add pupil-free day">
          <input type="hidden" name="year" value={year} />
          <label className="field">Date<input name="day" type="date" min={`${year}-01-01`} max={`${year}-12-31`} required /></label>
          <button className="btn btn-small" name="intent" value="add-pupil-free">Add pupil-free day</button>
        </form>
        <ul className="calendar-admin-list">
          {pupilFreeDays.map(({ day, shown, edited }) => (
            <li key={day}>
              <span><time dateTime={day}>{dateLabel.format(calendarDay(day))}</time> · {shown ? "Pupil-free" : "Removed"}</span>
              <form action={changeCalendarAction} className="actions-row">
                <input type="hidden" name="year" value={year} />
                <input type="hidden" name="day" value={day} />
                {shown && <button className="btn btn-secondary btn-small" name="intent" value="remove-pupil-free">Remove day</button>}
                {edited && <button className="btn btn-secondary btn-small" name="intent" value="reset-pupil-free">Reset to source dates</button>}
              </form>
            </li>
          ))}
        </ul>
      </section>
    </AdminShell>
  );
}

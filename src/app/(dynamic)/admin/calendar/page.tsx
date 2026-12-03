import Link from "next/link";
import { changeCalendarAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { loadCampScheduleListings } from "@/lib/calendar/camp-store";
import { addDays, calendarDay } from "@/lib/calendar/dates";
import { CALENDAR_YEARS, schoolDay } from "@/lib/calendar/school-dates";
import { publicSchoolEvents } from "@/lib/calendar/school-feed";
import { loadCalendarEventEdits, loadSchoolCalendar, schoolEventKey, type CalendarPcEvent } from "@/lib/calendar/store";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";
import { sydneyDateKey } from "@/lib/public-paths";
import { CampScheduleEditor } from "./camp-schedule-editor";

export async function generateMetadata() {
  return adminPageMetadata("Manage calendar");
}

const dateLabel = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function PcEventForm({ year, event }: { year: number; event?: CalendarPcEvent }) {
  return (
    <form
      key={`${year}-${event?.id ?? "new"}`}
      action={changeCalendarAction}
      className="form calendar-admin-form"
      aria-label={event ? `Edit ${event.title}` : "Add P&C event"}
    >
      <input type="hidden" name="year" value={year} />
      {event && <input type="hidden" name="id" value={event.id} />}
      <label className="field calendar-field-grow">
        <span>Event name</span>
        <input type="text" name="title" maxLength={180} required defaultValue={event?.title} placeholder="e.g. P&C meeting" />
      </label>
      <label className="field">
        <span>Date</span>
        <input name="day" type="date" required defaultValue={event?.day} />
      </label>
      <label className="field">
        <span>Start time (optional)</span>
        <input name="startTime" type="time" defaultValue={event?.startTime ?? ""} />
      </label>
      <div className="actions-row calendar-form-actions">
        <button className="btn btn-small" name="intent" value="save-pc">
          {event ? "Save event" : "Add event"}
        </button>
        {event && (
          <button className="btn btn-danger-outline btn-small" name="intent" value="remove-pc">
            Remove event
          </button>
        )}
      </div>
    </form>
  );
}

export default async function AdminCalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, { db, now, viewer, pendingCount }] = await Promise.all([
    searchParams,
    requireAdminPage("/admin/calendar"),
  ]);
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/calendar" isAdmin={false} title="Manage calendar">
        {null}
      </AdminShell>
    );
  }

  const currentYear = Number(sydneyDateKey(now).slice(0, 4));
  const requestedYear = typeof params.year === "string" ? Number(params.year) : currentYear;
  const year = CALENDAR_YEARS.find((item) => item === requestedYear) ?? CALENDAR_YEARS[CALENDAR_YEARS.length - 1]!;
  const [calendar, edits, { events, fallback }, campChoices] = await Promise.all([
    loadSchoolCalendar(db),
    loadCalendarEventEdits(db, year),
    publicSchoolEvents(),
    loadCampScheduleListings(db),
  ]);
  const terms = calendar.terms.filter((term) => term[2].startsWith(`${year}-`));
  const imported = events
    .filter((event) => event.kind === "pc" && event.day.startsWith(`${year}-`))
    .sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
  const feedPupilFree = new Set(events.filter((event) => event.kind === "pupil-free").map((event) => event.day));
  const pupilFreeDays: { day: string; shown: boolean; edited: boolean }[] = [];
  for (let day = `${year}-01-01`; day < `${year + 1}-01-01`; day = addDays(day, 1)) {
    const shown = schoolDay(day, calendar, feedPupilFree.has(day)).pupilFree;
    const edited = calendar.pupilFreeOverrides[day] !== undefined;
    if (shown || edited) pupilFreeDays.push({ day, shown, edited });
  }

  return (
    <AdminShell
      current="/admin/calendar"
      isAdmin
      title="Manage calendar"
      lede="Edit P&C events, NSW term dates, pupil-free days and holiday camp schedules."
      pendingCount={pendingCount}
      headerActions={
        <div className="admin-calendar-controls">
          <nav aria-label="Calendar year" className="admin-segmented">
            {CALENDAR_YEARS.map((option) => (
              <Link
                key={option}
                className="admin-segmented-item"
                aria-current={year === option ? "page" : undefined}
                href={`/admin/calendar?year=${option}`}
              >
                {option}
              </Link>
            ))}
          </nav>
          <Link className="btn btn-secondary btn-small" href={`/calendar?month=${year}-01`} prefetch={false}>
            View public calendar <span aria-hidden="true">↗</span>
          </Link>
        </div>
      }
      flash={flashFrom(params)}
    >
      <div className="stack admin-sections">
        <CampScheduleEditor year={year} choices={campChoices} listingId={typeof params.camp === "string" ? params.camp : undefined} />

        <section className="box stack" aria-labelledby="pc-events-title">
          <div>
            <h2 id="pc-events-title">P&amp;C events ({year})</h2>
            <p className="hint">Add P&amp;C meetings, working bees, or fundraisers, or hide imported School Bytes items.</p>
          </div>

          <div className="admin-subcard">
            <h3>Add a P&amp;C event</h3>
            <PcEventForm year={year} />
          </div>

          {edits.local.length > 0 && (
            <div className="stack">
              <h3>Events added here</h3>
              {edits.local.map((event) => (
                <div key={`${year}-${event.id}`} className="admin-subcard">
                  <PcEventForm year={year} event={event} />
                </div>
              ))}
            </div>
          )}

          <div>
            <h3>Events from School Bytes</h3>
            <p className="hint">Hide an imported event to remove it from this directory&rsquo;s calendar. Restore it here when needed.</p>
            {fallback && <p className="flash flash-info" style={{ marginTop: 8 }}>The school feed is unavailable. Showing its saved dates.</p>}
            {imported.length === 0 ? (
              <p className="muted" style={{ marginTop: 8 }}>No imported P&amp;C events for {year}.</p>
            ) : (
              <ul className="calendar-admin-list">
                {imported.map((event) => {
                  const key = schoolEventKey(event);
                  const hidden = edits.hidden.has(key);
                  return (
                    <li key={`${year}-${key}`} className={hidden ? "is-muted-row" : undefined}>
                      <div className="calendar-admin-item-text">
                        <time className="admin-date-pill" dateTime={event.day}>
                          {dateLabel.format(calendarDay(event.day))}
                        </time>
                        <span className="calendar-admin-item-title">{event.title}</span>
                        {hidden && <span className="badge badge-hidden">Hidden</span>}
                      </div>
                      <form action={changeCalendarAction} className="inline-form">
                        <input type="hidden" name="year" value={year} />
                        <input type="hidden" name="day" value={event.day} />
                        <input type="hidden" name="title" value={event.title} />
                        <button className="btn btn-secondary btn-small" name="intent" value={hidden ? "restore-imported" : "hide-imported"}>
                          {hidden ? "Restore event" : "Hide event"}
                        </button>
                      </form>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section className="box stack" aria-labelledby="term-dates-title">
          <div>
            <h2 id="term-dates-title">Term dates ({year})</h2>
            <p className="hint">The staff start sets Week 1. The first and last student days set the holiday schedule&rsquo;s boundaries.</p>
          </div>
          <div className="admin-terms-grid">
            {terms.map(([number, staffStart, studentStart, studentEnd]) => (
              <form
                action={changeCalendarAction}
                className="form admin-term-card"
                key={`${year}-term-${number}`}
                aria-label={`Term ${number} dates`}
              >
                <div className="admin-term-head">
                  <h3>Term {number}</h3>
                </div>
                <input type="hidden" name="year" value={year} />
                <input type="hidden" name="term" value={number} />
                <div className="admin-term-fields">
                  <label className="field">
                    <span>Staff start</span>
                    <input type="date" name="staffStart" defaultValue={staffStart} required />
                  </label>
                  <label className="field">
                    <span>First day for students</span>
                    <input type="date" name="studentStart" defaultValue={studentStart} required />
                  </label>
                  <label className="field">
                    <span>Last day for students</span>
                    <input type="date" name="studentEnd" defaultValue={studentEnd} required />
                  </label>
                </div>
                {number === 1 && (
                  <label className="check calendar-admin-confirm">
                    <input type="checkbox" name="confirmActive" />
                    <span>Confirm a change to an active Term 1 start. This date also sets the listing year.</span>
                  </label>
                )}
                <div className="admin-term-actions">
                  <button className="btn btn-secondary btn-small" name="intent" value="save-term">
                    Save Term {number}
                  </button>
                </div>
              </form>
            ))}
          </div>
        </section>

        <section className="box stack" aria-labelledby="pupil-free-title">
          <div>
            <h2 id="pupil-free-title">Pupil-free days ({year})</h2>
            <p className="hint">Add extra school development days or remove dates from the imported calendar.</p>
          </div>
          <form
            key={`${year}-add-pupil-free`}
            action={changeCalendarAction}
            className="form calendar-admin-form admin-subcard"
            aria-label="Add pupil-free day"
          >
            <input type="hidden" name="year" value={year} />
            <label className="field">
              <span>Date</span>
              <input name="day" type="date" min={`${year}-01-01`} max={`${year}-12-31`} required />
            </label>
            <div className="calendar-form-actions">
              <button className="btn btn-small" name="intent" value="add-pupil-free">
                Add pupil-free day
              </button>
            </div>
          </form>
          <ul className="calendar-admin-list">
            {pupilFreeDays.map(({ day, shown, edited }) => (
              <li key={`${year}-${day}`} className={!shown ? "is-muted-row" : undefined}>
                <div className="calendar-admin-item-text">
                  <time className="admin-date-pill" dateTime={day}>
                    {dateLabel.format(calendarDay(day))}
                  </time>
                  <span className={`badge ${shown ? "badge-pending" : "badge-hidden"}`}>
                    {shown ? "Pupil-free" : "Removed"}
                  </span>
                  {edited && <span className="small muted">Edited</span>}
                </div>
                <form action={changeCalendarAction} className="actions-row">
                  <input type="hidden" name="year" value={year} />
                  <input type="hidden" name="day" value={day} />
                  {shown && (
                    <button className="btn btn-secondary btn-small" name="intent" value="remove-pupil-free">
                      Remove day
                    </button>
                  )}
                  {edited && (
                    <button className="btn btn-secondary btn-small" name="intent" value="reset-pupil-free">
                      Reset to source dates
                    </button>
                  )}
                </form>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AdminShell>
  );
}

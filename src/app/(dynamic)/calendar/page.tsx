import type { Metadata } from "next";
import Link from "next/link";
import { DirectoryIcon } from "@/components/directory-icon";
import { DirectoryToolbar } from "@/components/directory-toolbar";
import { calendarDay, dateSpan, FIRST_CALENDAR_MONTH, LAST_CALENDAR_MONTH, monthLabel, selectedMonth, shiftMonth, weekdayLabel } from "@/lib/calendar/dates";
import { buildCalendarMonth, calendarFilter, calendarFilters, type CalendarFilter } from "@/lib/calendar/month";
import { NSW_PUBLIC_HOLIDAYS, NSW_SCHOOL_DATES } from "@/lib/calendar/school-dates";
import { publicSchoolEvents, SCHOOL_EVENTS_PAGE } from "@/lib/calendar/school-feed";
import { applyCalendarEventEdits, loadCalendarEventEdits, loadSchoolCalendar } from "@/lib/calendar/store";
import { searchPublicListings } from "@/lib/listings/public";
import { requestContext } from "@/lib/page";
import { sydneyDateKey } from "@/lib/public-paths";

export const metadata: Metadata = { title: "School and activities calendar" };

const filterLabels: Record<CalendarFilter, string> = { all: "School & P&C", school: "School dates", pc: "P&C events" };

function calendarHref(month: string, filter: CalendarFilter, includeActivities: boolean) {
  const params = new URLSearchParams({ month });
  if (filter !== "all") params.set("show", filter);
  if (includeActivities) params.set("activities", "1");
  return `/calendar?${params}`;
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, { db, now, viewer }] = await Promise.all([searchParams, requestContext()]);
  const today = sydneyDateKey(now);
  const thisMonth = selectedMonth(undefined, today);
  const month = selectedMonth(params.month, today);
  const filter = calendarFilter(params.show);
  const includeActivities = params.activities === "1" || (params.activities === undefined && params.show === "activities");
  const [listings, { events, fallback }, calendar, edits] = await Promise.all([
    includeActivities ? searchPublicListings(db, {}, now) : [],
    publicSchoolEvents(),
    loadSchoolCalendar(db),
    loadCalendarEventEdits(db, Number(month.slice(0, 4))),
  ]);
  const { weeks, withoutDates } = buildCalendarMonth(month, listings, applyCalendarEventEdits(events, edits), filter, includeActivities, calendar);
  const monthName = monthLabel.format(calendarDay(`${month}-01`));
  const hasEvents = weeks.some(week => week.days.some(day => day.events.length || day.holiday));

  return (
    <>
      <DirectoryToolbar page="calendar" signedIn={Boolean(viewer)} returnTo={calendarHref(month, filter, includeActivities)} />
      <div className="page calendar-page">
        <h1>School and activities calendar</h1>
        <div className="calendar-controls">
          <h2>{monthName}</h2>
          <nav aria-label="Calendar months" className="calendar-month-nav">
            {month > FIRST_CALENDAR_MONTH && <Link className="btn btn-secondary" href={calendarHref(shiftMonth(month, -1), filter, includeActivities)} prefetch={false} aria-label="Previous month">Previous</Link>}
            {month !== thisMonth && <Link className="btn btn-secondary" href={calendarHref(thisMonth, filter, includeActivities)} prefetch={false}>This month</Link>}
            {month < LAST_CALENDAR_MONTH && <Link className="btn btn-secondary" href={calendarHref(shiftMonth(month, 1), filter, includeActivities)} prefetch={false} aria-label="Next month">Next</Link>}
          </nav>
        </div>
        <div className="calendar-filters">
          <nav aria-label="Calendar event types">
            {calendarFilters.map(option => (
              <Link key={option} href={calendarHref(month, option, includeActivities)} prefetch={false} aria-current={filter === option ? "page" : undefined}>
                {filterLabels[option]}
              </Link>
            ))}
          </nav>
          <form action="/calendar" method="get">
            <input type="hidden" name="month" value={month} />
            {filter !== "all" && <input type="hidden" name="show" value={filter} />}
            <button className="btn btn-secondary calendar-activity-toggle" type="submit" name="activities" value={includeActivities ? "0" : "1"} aria-pressed={includeActivities}>
              Listing activities <span aria-hidden="true">{includeActivities ? "On" : "Off"}</span>
            </button>
          </form>
        </div>
        {includeActivities && (
          <p className="calendar-note">Usual sessions come from each listing’s weekly schedule. Check with the provider for individual camp dates and availability.</p>
        )}
        {fallback && (filter === "all" || filter === "pc") && (
          <p className="calendar-note">P&C dates last checked on 29 November 2026. <a href={SCHOOL_EVENTS_PAGE}>Check the school calendar for changes</a>.</p>
        )}
        {!hasEvents && <p>No {includeActivities || filter === "all" ? "dated events" : filterLabels[filter].toLowerCase()} this month.</p>}

        <div className="calendar-weeks">
          {weeks.map(({ monday, label, days }) => (
            <section className="calendar-week" key={monday} aria-labelledby={`week-${monday}`}>
              <h3 id={`week-${monday}`}>
                {label && <strong>{label}</strong>}
                <span>{dateSpan(days[0]!.date, days[days.length - 1]!.date)}</span>
              </h3>
              <ol className="calendar-days">
                {days.map(day => (
                  <li key={day.date} className="calendar-day" style={{ gridColumn: day.weekday }}
                    data-empty={!day.events.length && !day.holiday && day.date !== today ? "true" : undefined}
                    data-holiday={day.holiday ? "true" : undefined}>
                    <time dateTime={day.date} className="calendar-date" aria-current={day.date === today ? "date" : undefined}>
                      {weekdayLabel.format(calendarDay(day.date))} <b>{Number(day.date.slice(-2))}</b>
                    </time>
                    {day.holiday && <p className="calendar-holiday">{day.holiday}</p>}
                    {day.events.length > 0 && (
                      <ul className="calendar-events">
                        {day.events.map(({ kind, title, detail, href }, index) => (
                          <li key={`${kind}:${title}:${index}`} className={`calendar-event calendar-event-${kind}`}>
                          {href ? <Link href={href} prefetch={false}>{title}</Link> : <strong className="calendar-event-name">{title}</strong>}
                            {(detail || kind === "pc") && <small>{detail ?? "P&C event"}</small>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>

        {includeActivities && withoutDates.length > 0 && (
          <details className="calendar-undated">
            <summary><DirectoryIcon name="calendar" /> Listings without dates this month ({withoutDates.length})</summary>
            <ul>{withoutDates.map(listing => <li key={listing.id}><Link href={`/listings/${listing.id}`} prefetch={false}>{listing.name}</Link></li>)}</ul>
          </details>
        )}
        <p className="calendar-note calendar-sources">
          <a href={NSW_SCHOOL_DATES}>NSW Eastern Division school dates</a>
          <a href={NSW_PUBLIC_HOLIDAYS}>NSW public holidays</a>
          <a href={SCHOOL_EVENTS_PAGE}>Greenwich school calendar</a>
        </p>
      </div>
    </>
  );
}

import Link from "next/link";
import { useState } from "react";
import { DirectoryIcon } from "@/components/directory-icon";
import { calendarDay, formatDateRange, weekday, weekdayDateSpan, weekdayLabel } from "@/lib/calendar/dates";
import { buildHolidaySchedule } from "@/lib/calendar/holiday-schedule";
import { currentOrNextSchoolBreak, NSW_DEVELOPMENT_DAYS, NSW_PUBLIC_HOLIDAYS, NSW_SCHOOL_DATES, type SchoolCalendar } from "@/lib/calendar/school-dates";
import type { BrowseFilters } from "@/lib/listings/browse-params";
import type { PublicListing } from "@/lib/listings/public";
import { sydneyDateKey } from "@/lib/public-paths";

const breakLabel = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function HolidaySchedule({ listings, filters, now, back, calendar }: {
  listings: PublicListing[];
  filters: BrowseFilters;
  now: Date;
  back: string;
  calendar: SchoolCalendar;
}) {
  const [hoveredListing, setHoveredListing] = useState<string | null>(null);
  const [focusedListing, setFocusedListing] = useState<string | null>(null);
  const highlightedListing = hoveredListing ?? focusedListing;
  const today = sydneyDateKey(now);
  const schoolBreak = currentOrNextSchoolBreak(today, calendar);
  if (!schoolBreak) return <p className="holiday-break-note">See <a href={NSW_SCHOOL_DATES}>NSW school dates</a> for the next break.</p>;

  const { weeks, undated } = buildHolidaySchedule(schoolBreak, listings, filters, calendar);
  const detailHref = (id: string) => `/listings/${id}?from=${encodeURIComponent(back)}`;
  const dateRange = formatDateRange(breakLabel, calendarDay(schoolBreak.start), calendarDay(schoolBreak.end));
  const weekendFilter = (filters.weekday ?? 0) > 5;
  const startsOnWeekend = weekday(schoolBreak.start) > 5;

  return (
    <section className="holiday-break" aria-labelledby="holiday-break-title">
      <header className="holiday-break-head">
        <div>
          <h2 id="holiday-break-title">{schoolBreak.name}</h2>
          <p><span className="holiday-break-label">Student break</span> {dateRange}</p>
        </div>
        <span>{today < schoolBreak.start ? "Next break" : "Current break"}</span>
      </header>
      <p className="holiday-break-note">Check with the provider for individual dates and availability.</p>
      {schoolBreak.previousTerm && (
        <p className="holiday-term-boundary">
          <strong>Last day of Term {schoolBreak.previousTerm.number} for students</strong>
          <time dateTime={schoolBreak.previousTerm.date}>{breakLabel.format(calendarDay(schoolBreak.previousTerm.date))}</time>
        </p>
      )}
      <div className="holiday-weeks">
        {weeks.map((week, index) => {
          const weekdays = week.dates.filter(({ date }) => weekday(date) <= 5);
          const rows = week.entries.map(event => {
            const startColumn = weekday(event.start);
            const endColumn = Math.min(weekday(event.end), 5) + 1;
            const listOnly = !event.summaryOnly && (startColumn > 5 || (weekendFilter && event.source.kind === "activity"));
            return { event, startColumn, endColumn, listOnly };
          });
          const chartHasEntries = rows.some(row => !row.listOnly);
          const weekTitle = startsOnWeekend && index === 0 ? "Opening weekend" : `Week ${index + (startsOnWeekend ? 0 : 1)}`;
          return (
            <section className="holiday-week" key={week.monday} aria-labelledby={`holiday-week-${week.monday}`}
              data-weekend={(weekdays.length === 0 && !chartHasEntries) || undefined}>
              <div className="holiday-week-head holiday-columns">
                <h3 id={`holiday-week-${week.monday}`}>
                  <span>{weekTitle}</span>
                  <span className="holiday-week-dates holiday-list-only">{weekdayDateSpan(week.first, week.last)}</span>
                  {weekdays.length > 0 && (
                    <span className="holiday-week-dates holiday-chart-only">{weekdayDateSpan(weekdays[0]!.date, weekdays.at(-1)!.date)}</span>
                  )}
                </h3>
                <div className="holiday-track holiday-day-headers">
                  {week.dates.map(({ date, pupilFree, publicHoliday }) => (
                    <span key={date} className="holiday-tick" style={{ gridColumn: weekday(date) }}
                      data-weekend={weekday(date) > 5 || undefined} data-day-marker={Boolean(pupilFree || publicHoliday) || undefined}
                      data-today={date === today || undefined}>
                      <time dateTime={date}>{weekdayLabel.format(calendarDay(date))} <b>{Number(date.slice(-2))}</b></time>
                      {pupilFree && (
                        <a className="holiday-day-icon holiday-pupil-free" href={NSW_DEVELOPMENT_DAYS} aria-label="Pupil-free day" title="Pupil-free day">
                          <DirectoryIcon name="calendar" />
                        </a>
                      )}
                      {publicHoliday && (
                        <a className="holiday-day-icon holiday-public-holiday" href={NSW_PUBLIC_HOLIDAYS} aria-label={publicHoliday} title={publicHoliday}>
                          <DirectoryIcon name="star" />
                        </a>
                      )}
                    </span>
                  ))}
                </div>
              </div>
              {rows.length === 0 ? <p className="holiday-break-note">No matching events this week.</p> : (
                <>
                  {!chartHasEntries && <p className="holiday-break-note holiday-chart-only">No matching weekday events this week.</p>}
                  <ul className="holiday-events">
                    {rows.map(({ event, startColumn, endColumn, listOnly }) => (
                      <li className={`holiday-entry holiday-columns${listOnly ? " holiday-list-only" : ""}`} key={event.key}
                        data-provider-highlighted={event.source.listingId === highlightedListing || undefined}
                        onPointerEnter={pointer => {
                          if (pointer.pointerType !== "touch") setHoveredListing(event.source.listingId);
                        }}
                        onPointerLeave={() => setHoveredListing(null)}>
                        <div className="holiday-entry-text" data-summary-only={event.summaryOnly || undefined}>
                          {!event.summaryOnly && <span className="holiday-entry-date">{weekdayDateSpan(event.start, event.end)}</span>}
                          <div>
                            <Link href={event.source.kind === "activity" ? detailHref(event.source.listingId) : event.source.href} prefetch={false}
                              onFocus={focus => {
                                if (focus.currentTarget.matches(":focus-visible")) setFocusedListing(event.source.listingId);
                              }}
                              onBlur={() => setFocusedListing(null)}>{event.title}</Link>
                            <small>{event.detail}</small>
                          </div>
                        </div>
                        {!listOnly && !event.summaryOnly && (
                          <div className="holiday-track" aria-hidden="true">
                            <span className="holiday-range" style={{ gridColumn: `${startColumn} / ${endColumn}` }} />
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          );
        })}
      </div>
      {schoolBreak.nextTerm ? (
        <p className="holiday-term-boundary">
          <strong>First day of Term {schoolBreak.nextTerm.number} for students</strong>
          <time dateTime={schoolBreak.nextTerm.date}>{breakLabel.format(calendarDay(schoolBreak.nextTerm.date))}</time>
        </p>
      ) : (
        <p className="holiday-term-boundary"><a href={NSW_SCHOOL_DATES}>Check the next term’s student start date</a></p>
      )}
      {undated.length > 0 && (
        <details className="holiday-undated calendar-undated">
          <summary>Listings with dates to confirm ({undated.length})</summary>
          <ul>{undated.map(listing => <li key={listing.id}><Link href={detailHref(listing.id)} prefetch={false}>{listing.name}</Link></li>)}</ul>
        </details>
      )}
    </section>
  );
}

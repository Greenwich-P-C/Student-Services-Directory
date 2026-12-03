import type { CampRange, CampSchedule } from "@/lib/listings/sample-camp-dates";
import { addDays, dateSpan } from "./dates";

/** Clip dated entries to the view and leave explicitly closed days out of their spans. */
export function campCalendarEntries(schedule: CampSchedule, first: string, last: string) {
  const closed = schedule.ranges.filter(range => range.kind === "closed");
  return schedule.ranges.flatMap((range, index) => {
    const start = range.start < first ? first : range.start;
    const end = range.end > last ? last : range.end;
    if (start > end) return [];
    const spans = [{ start, end }];
    if (range.kind === "dates") {
      for (const closure of closed) {
        for (let i = spans.length - 1; i >= 0; i--) {
          const span = spans[i]!;
          if (closure.end < span.start || closure.start > span.end) continue;
          spans.splice(i, 1, ...[
            ...(span.start < closure.start ? [{ start: span.start, end: addDays(closure.start, -1) }] : []),
            ...(closure.end < span.end ? [{ start: addDays(closure.end, 1), end: span.end }] : []),
          ]);
        }
      }
    }
    return spans.map(span => ({ ...span, range, key: `camp:${index}:${span.start}` }));
  });
}

export function campCalendarDetail(schedule: CampSchedule, range: CampRange, format = dateSpan): string {
  const span = format(range.start, range.end);
  if (range.kind === "closed") return [`Closed ${span}`, range.venue, range.detail].filter(Boolean).join(" · ");
  if (range.kind === "window") return [`Published window ${span}`, range.venue, range.detail || "Check individual dates with the provider."].filter(Boolean).join(" · ");
  const label = schedule.kind === "care" ? `Vacation care ${span}` : `Published camp dates ${span}`;
  return [label, range.venue, range.detail, schedule.hours].filter(Boolean).join(" · ");
}

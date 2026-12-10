"use client";

import { useState } from "react";
import type { CampRange } from "@/lib/listings/sample-camp-dates";

function RangeFields({ range, index, newEntry = 1 }: { range?: CampRange; index: number; newEntry?: number }) {
  return (
    <fieldset className="stack admin-subcard">
      <legend>{range ? `Entry ${index + 1}` : newEntry === 1 ? "Add an entry" : `New entry ${newEntry}`}</legend>
      <input type="hidden" name="newRange" value={range ? "0" : "1"} />
      <div className="calendar-admin-form">
        <label className="field">
          <span>Type</span>
          <select name="rangeKind" defaultValue={range?.kind ?? "dates"}>
            <option value="dates">Published dates</option>
            <option value="window">Published window with individual days unknown</option>
            <option value="closed">Closed</option>
          </select>
        </label>
        <label className="field">
          <span>First day</span>
          <input type="date" name="start" defaultValue={range?.start} />
        </label>
        <label className="field">
          <span>Last day (optional for one day)</span>
          <input type="date" name="end" defaultValue={range && range.end !== range.start ? range.end : undefined} />
        </label>
      </div>
      <div className="calendar-admin-form">
        <label className="field calendar-field-grow">
          <span>Venue (optional)</span>
          <input name="venue" maxLength={120} defaultValue={range?.venue} />
        </label>
        <label className="field calendar-field-grow">
          <span>Activity or note (optional)</span>
          <input name="detail" maxLength={180} defaultValue={range?.detail} />
        </label>
      </div>
      {range && (
        <label className="check">
          <input type="checkbox" name="removeRange" value={index} />
          <span>Remove this entry when saved</span>
        </label>
      )}
    </fieldset>
  );
}

export function CampScheduleRanges({ ranges, max }: { ranges: readonly CampRange[]; max: number }) {
  const [newCount, setNewCount] = useState(ranges.length < max ? 1 : 0);
  const fieldCount = ranges.length + newCount;

  return (
    <>
      {ranges.map((range, index) => <RangeFields key={index} range={range} index={index} />)}
      {Array.from({ length: newCount }, (_, index) => {
        const entry = ranges.length + index;
        return <RangeFields key={entry} index={entry} newEntry={index + 1} />;
      })}
      {fieldCount < max && (
        <div className="actions-row">
          <button className="btn btn-secondary btn-small" type="button" onClick={() => setNewCount(count => count + 1)}>
            Add another entry
          </button>
        </div>
      )}
    </>
  );
}

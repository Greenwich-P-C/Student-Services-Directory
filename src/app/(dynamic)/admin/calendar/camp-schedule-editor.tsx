import { changeCampScheduleAction } from "@/app/actions/admin";
import { MAX_CAMP_RANGES, type loadCampScheduleListings } from "@/lib/calendar/camp-store";
import type { CampRange } from "@/lib/listings/sample-camp-dates";

type Choice = Awaited<ReturnType<typeof loadCampScheduleListings>>[number];

function RangeFields({ range, index }: { range?: CampRange; index: number }) {
  return (
    <fieldset className="stack admin-subcard">
      <legend>{range ? `Entry ${index + 1}` : "Add an entry"}</legend>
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

export function CampScheduleEditor({ year, choices, listingId }: {
  year: number;
  choices: Choice[];
  listingId: string | undefined;
}) {
  const listing = choices.find(choice => choice.id === listingId);
  const schedule = listing?.schedule;
  const ranges = schedule?.ranges ?? [];

  return (
    <section className="box stack" aria-labelledby="camp-schedule-title">
      <div>
        <h2 id="camp-schedule-title">Holiday camps and vacation care</h2>
        <p className="hint">Update the listing, holiday timetable and monthly calendar in one place.</p>
      </div>
      {choices.length === 0 ? <p>No approved holiday listings to edit.</p> : (
        <form action="/admin/calendar" method="get" className="form calendar-admin-form" aria-label="Choose a holiday listing">
          <input type="hidden" name="year" value={year} />
          <label className="field calendar-field-grow">
            <span>Listing</span>
            <select name="camp" defaultValue={listing?.id ?? ""} required>
              <option value="">Choose a listing</option>
              {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
            </select>
          </label>
          <div className="calendar-form-actions">
            <button className="btn btn-secondary btn-small">Edit schedule</button>
          </div>
        </form>
      )}
      {listing && (
        <form key={`${listing.id}:${listing.version}`} action={changeCampScheduleAction} className="form stack" aria-label={`Edit holiday schedule for ${listing.name}`}>
          <input type="hidden" name="listingId" value={listing.id} />
          <input type="hidden" name="version" value={listing.version} />
          <input type="hidden" name="year" value={year} />
          <h3>{listing.name}</h3>
          <div className="calendar-admin-form">
            <label className="field">
              <span>Program</span>
              <select name="kind" defaultValue={schedule?.kind ?? "camp"}>
                <option value="camp">Holiday camp</option>
                <option value="care">Vacation care</option>
              </select>
            </label>
            <label className="field calendar-field-grow">
              <span>Provider schedule or booking link (optional)</span>
              <input name="href" type="url" maxLength={2048} defaultValue={schedule?.href} />
            </label>
            <label className="field">
              <span>Link label (optional)</span>
              <input name="linkLabel" maxLength={80} defaultValue={schedule?.linkLabel} />
            </label>
            <label className="field">
              <span>Published hours (optional)</span>
              <input name="hours" maxLength={80} defaultValue={schedule?.hours} placeholder="e.g. 7am–6pm" />
            </label>
          </div>
          <p className="hint">Use Published dates if every day in the range is scheduled. Use Published window when individual days are unknown. Add a Closed entry to record a known closure.</p>
          {ranges.map((range, index) => <RangeFields key={index} range={range} index={index} />)}
          {ranges.length < MAX_CAMP_RANGES && <RangeFields index={ranges.length} />}
          <div className="actions-row"><button className="btn btn-small">Save holiday schedule</button></div>
        </form>
      )}
    </section>
  );
}

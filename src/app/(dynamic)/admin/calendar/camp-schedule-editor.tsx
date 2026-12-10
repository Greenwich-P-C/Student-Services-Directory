import { changeCampScheduleAction } from "@/app/actions/admin";
import { CampScheduleForm } from "@/components/admin-camp-schedule-editor";
import type { loadCampScheduleListings } from "@/lib/calendar/camp-store";

type Choice = Awaited<ReturnType<typeof loadCampScheduleListings>>[number];

export function CampScheduleEditor({ year, choices, listingId }: {
  year: number;
  choices: Choice[];
  listingId: string | undefined;
}) {
  const listing = choices.find(choice => choice.id === listingId);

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
        <div className="stack">
          <h3>{listing.name}</h3>
          <CampScheduleForm listing={listing} action={changeCampScheduleAction.bind(null, { year })} />
        </div>
      )}
    </section>
  );
}

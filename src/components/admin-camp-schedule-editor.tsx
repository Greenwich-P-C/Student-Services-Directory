import { MAX_CAMP_RANGES, type EditableCampSchedule } from "@/lib/calendar/camp-store";
import { CampScheduleRanges } from "@/components/admin-camp-schedule-ranges";

type Choice = EditableCampSchedule & { id: string; name: string };

export function CampScheduleForm({ listing, action }: { listing: Choice; action: (form: FormData) => Promise<void> }) {
  const { schedule } = listing;

  return (
    <form key={`${listing.id}:${listing.version}`} action={action} className="form stack" aria-label={`Edit holiday schedule for ${listing.name}`}>
      <input type="hidden" name="listingId" value={listing.id} />
      <input type="hidden" name="version" value={listing.version} />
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
      <CampScheduleRanges ranges={schedule?.ranges ?? []} max={MAX_CAMP_RANGES} />
      <div className="actions-row"><button className="btn btn-small">Save holiday schedule</button></div>
    </form>
  );
}

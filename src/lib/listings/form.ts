/**
 * Turn the listing editor's FormData into the shape listingInputSchema
 * expects. Session rows are named session-<n>-<field>; fully blank rows are
 * ignored so the form can offer spare rows without JavaScript.
 */
export const SESSION_FIELDS = ["weekday", "startTime", "endTime", "location", "period", "transport", "transportNotes"] as const;

function str(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v.trim() : "";
}

function optionalInt(value: string): number | null {
  if (value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

export function listingFormToInput(form: FormData): Record<string, unknown> {
  const sessions: Record<string, unknown>[] = [];
  const rows = Number(str(form, "sessionRows")) || 0;
  for (let i = 0; i < Math.min(rows, 30); i++) {
    const row = Object.fromEntries(SESSION_FIELDS.map((f) => [f, str(form, `session-${i}-${f}`)]));
    // A row with no location and no day/time is a spare row left empty.
    if (!row.location && !row.weekday && !row.startTime && !row.endTime) continue;
    sessions.push({
      weekday: optionalInt(row.weekday as string),
      startTime: row.startTime || null,
      endTime: row.endTime || null,
      location: row.location,
      period: row.period || undefined,
      transport: row.transport || "none",
      transportNotes: row.transportNotes || null,
    });
  }
  return {
    name: str(form, "name"),
    categoryId: optionalInt(str(form, "categoryId")) ?? undefined,
    description: str(form, "description"),
    area: str(form, "area"),
    contactEmail: str(form, "contactEmail") || null,
    contactPhone: str(form, "contactPhone") || null,
    website: str(form, "website") || null,
    logoId: str(form, "logoId") || null,
    logoMediaId: str(form, "logoMediaId") || null,
    bannerMediaId: str(form, "bannerMediaId") || null,
    tileMediaId: str(form, "tileMediaId") || null,
    abn: str(form, "abn") || null,
    notForProfit: form.get("notForProfit") === "on",
    tier: str(form, "tier") || undefined,
    yearMin: optionalInt(str(form, "yearMin")) ?? undefined,
    yearMax: optionalInt(str(form, "yearMax")) ?? undefined,
    wwccConditionAccepted: form.get("wwccConditionAccepted") === "on",
    byAppointment: form.get("byAppointment") === "on",
    registration: str(form, "listingType") === "seasonal-sport" ? {
      opensOn: str(form, "registrationOpensOn") || null,
      closesOn: str(form, "registrationClosesOn") || null,
      url: str(form, "registrationUrl"),
    } : null,
    sessions,
  };
}

/** Every plain field as a string, to refill the form after a validation error. */
export function formValues(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string" && !key.startsWith("$ACTION")) out[key] = value;
  }
  return out;
}

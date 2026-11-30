// The seed stores these descriptions in the required location field. Keep
// recognising them for existing prototype rows as well as fresh seeds.
export const UNSTATED_SAMPLE_VENUE = "Venue not printed on the flyer";
export const CHOIR_SAMPLE_VENUES =
  "Beecroft, Castle Hill, Chatswood, Haberfield, Kellyville, North Parramatta, North Ryde, St Ives and Waverley";

export function isMappableVenue(location: string): boolean {
  return location !== CHOIR_SAMPLE_VENUES &&
    !/^(?:multiple\b|various\b|online\b|demo (?:venue|studio)$|(?:(?:venue|location|address) )?(?:tbc|tba)\.?$)/i.test(location);
}

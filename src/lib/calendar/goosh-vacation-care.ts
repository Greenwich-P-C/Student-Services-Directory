export const GOOSH_VACATION_CARE = "https://greenwichoshc.com.au/";

export function isGooshVacationCare(website: string | null): boolean {
  return website !== null && /^https?:\/\/(?:www\.)?greenwichoshc\.com\.au(?:[/?#]|$)/i.test(website);
}

// GOOSH's January 2027 program. The introductory line says 2026, but the
// program title and the Monday 11 January to Tuesday 2 February dates agree.
// A null activity is a confirmed closure, not an available care day.
export const gooshVacationCare = [
  ["2027-01-11", "Wheels Day"],
  ["2027-01-12", "Feature Creatures Reptiles"],
  ["2027-01-13", "Laser Tag"],
  ["2027-01-14", "Become a Scientist"],
  ["2027-01-15", "Science of Drumming"],
  ["2027-01-18", "Stufflers & Board Games"],
  ["2027-01-19", "Gem Mining"],
  ["2027-01-20", "Wheelchair Sports"],
  ["2027-01-21", "9D Cinema"],
  ["2027-01-22", "Waterslide Madness"],
  ["2027-01-25", "Art Lab"],
  ["2027-01-26", null],
  ["2027-01-27", "Roller Races"],
  ["2027-01-28", "Explosions & Playdough"],
  ["2027-01-29", "Pizza & Cupcakes"],
  ["2027-02-01", "Gaming Trailer"],
  ["2027-02-02", "Remote Control Cars"],
] as const;

export interface SampleArtwork {
  banner: string;
  /** The same banner slug has a 4:3 crop under /listing-artwork/tiles/. */
  tile?: true;
  mark: string;
  colour: string;
  /** Local placeholder mark under /listing-logos/ (prototype seed only). */
  logo?: string;
  /** Background colour behind the logo tile for contrast. */
  logoBg?: string;
}

// Match the newsletter seed by owner and name so existing prototype rows get
// the same placeholder artwork without applying it to a new provider.
// Real provider DB uploads (`listing.logoId`) always take precedence in ListingCard.
const samples = new Map<string, SampleArtwork>([
  [
    "kids-multisport/Kids! Multi-Sport Academy",
    { banner: "multisport", tile: true, mark: "K!", colour: "#2b2f3a", logo: "kids-multisport.webp", logoBg: "#2b2f3a" },
  ],
  [
    "keyboard-lessons/Keyboard Lessons (learnmusicatschool.com.au)",
    { banner: "keyboard", mark: "KL", colour: "#18355e", logo: "keyboard-lessons.webp", logoBg: "#ffffff" },
  ],
  [
    "sports-camps/Australian Sports Camps (ASC)",
    { banner: "sports-camp", tile: true, mark: "ASC", colour: "#1565c0", logo: "asc.webp", logoBg: "#ffffff" },
  ],
  [
    "galuwa/Galuwa Recreation Centre",
    { banner: "galuwa", mark: "G", colour: "#134e7a", logo: "galuwa.webp", logoBg: "#ffffff" },
  ],
  [
    "bricks4kidz/Bricks 4 Kidz",
    { banner: "bricks", mark: "B4K", colour: "#0b4e8f", logo: "bricks4kidz.webp", logoBg: "#ffffff" },
  ],
  [
    "girls-choir/Australian Girls Choir",
    { banner: "choir", mark: "AGC", colour: "#8f1d62", logo: "agc.webp", logoBg: "#ffffff" },
  ],
  [
    "lane-cove-theatre/Lane Cove Theatre Company",
    { banner: "theatre", tile: true, mark: "LC", colour: "#301656", logo: "lane-cove-theatre.webp", logoBg: "#301656" },
  ],
  [
    "norths-basketball/Norths Basketball",
    { banner: "basketball", mark: "NB", colour: "#161618", logo: "norths-basketball.webp", logoBg: "#161618" },
  ],
  [
    "scouts/Greenwich/Wollstonecraft Scout Group",
    { banner: "scouts", tile: true, mark: "GW", colour: "#1f5140", logo: "scouts.webp", logoBg: "#ffffff" },
  ],
  [
    "st-giles/St Giles Friday Kids",
    { banner: "friday-kids", tile: true, mark: "SG", colour: "#0d2b5c", logo: "st-giles.webp", logoBg: "#ffffff" },
  ],
  [
    "st-michaels/St Michael's Parish Lane Cove: Catholic Scripture (SRE)",
    { banner: "scripture", tile: true, mark: "SM", colour: "#8c421c", logo: "st-michaels.webp", logoBg: "#ffffff" },
  ],
  [
    "state-soccer/State Soccer Holiday Camps",
    { banner: "soccer", tile: true, mark: "SS", colour: "#0a2d75", logo: "state-soccer.webp", logoBg: "#0a2d75" },
  ],
  [
    "jba-north-sydney/Junior Basketball Academy (The Y)",
    { banner: "jba-basketball", tile: true, mark: "JBA", colour: "#e2580e", logo: "jba-north-sydney.webp", logoBg: "#e2580e" },
  ],
]);

export function sampleArtwork(owner: string, listingName: string): SampleArtwork | undefined {
  const suffix = "@owners.example.test";
  if (!owner.endsWith(suffix)) return undefined;
  return samples.get(`${owner.slice(0, -suffix.length)}/${listingName}`);
}

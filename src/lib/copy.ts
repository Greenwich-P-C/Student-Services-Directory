/** Fixed wording the product rules require. Keep these exact. */

export const FEATURED_LABEL = "Featured";
export const BY_APPOINTMENT_LABEL = "By appointment";

export function formatAbn(abn: string): string {
  return abn.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4");
}
export const OCG_PARENT_GUIDANCE_URL =
  "https://ocg.nsw.gov.au/parents-and-carers/what-parents-need-know-about-working-children-check";

export const FOOTER_DISCLAIMER =
  "The P&C does not endorse or verify any provider listed here. Providers run their own services, including any walking bus or pickup. Check a provider's Working With Children Check yourself.";

export const WWCC_CONDITION_TEXT =
  "Everyone who works with children in this service holds a Working With Children Check clearance where the law requires one.";

export const YEARS_NOT_STATED_LABEL = "Year levels not stated";

/** "Years K–6", "Year 3", or "Year levels not stated" (0 = Kindergarten). */
export function yearsLabel(min: number | null, max: number | null): string {
  if (min === null || max === null) return YEARS_NOT_STATED_LABEL;
  const name = (y: number) => (y === 0 ? "K" : String(y));
  return min === max ? `Year ${name(min)}` : `Years ${name(min)}–${name(max)}`;
}

/** "Liked by 1 parent", otherwise "Liked by N parents" (owner decision, 2026-11-20). */
export function likedByLabel(count: number): string {
  return `Liked by ${count} ${count === 1 ? "parent" : "parents"}`;
}

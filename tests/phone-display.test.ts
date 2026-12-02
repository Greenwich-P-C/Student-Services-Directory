import { describe, expect, it } from "vitest";
import { displayPhone, normalizePhone } from "@/lib/phone";

/** Numbers use ACMA's fictional ranges only (0491 570 mobiles, 5550 0100 landlines). */
describe("displayPhone", () => {
  it("formats an Australian mobile as +61 4XX XXX XXX", () => {
    expect(displayPhone("+61491570006")).toBe("+61 491 570 006");
    expect(displayPhone("+61491570313")).toBe("+61 491 570 313");
  });

  it.each([
    ["2", "+61 2 5550 0100"],
    ["3", "+61 3 5550 0100"],
    ["7", "+61 7 5550 0100"],
    ["8", "+61 8 5550 0100"],
  ])("formats an Australian landline in area code %s as +61 X XXXX XXXX", (area, expected) => {
    expect(displayPhone(`+61${area}55500100`)).toBe(expected);
  });

  it("returns anything else as stored", () => {
    for (const stored of [
      "+61155500100", // area code 1 is not a geographic landline
      "+61555500100", // area code 5 is not in the list
      "+6125550010", // one digit short of a landline
      "+612555001000", // one digit too long for a landline
      "+611800160401", // 1800 freecall number (ACMA fiction)
      "+447700900123", // not Australian
    ]) {
      expect(displayPhone(stored), stored).toBe(stored);
    }
  });

  it("formats a landline typed nationally, once normalised", () => {
    const stored = normalizePhone("(02) 5550 0100");
    expect(stored && displayPhone(stored)).toBe("+61 2 5550 0100");
  });
});

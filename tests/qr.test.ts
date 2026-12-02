import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { whatsAppLink } from "@/lib/auth/whatsapp";
import { QR_QUIET_ZONE, qrPath } from "@/lib/qr";

describe("QR code", () => {
  it("draws every dark module of the wa.me link and nothing in the four-module quiet zone", () => {
    const link = whatsAppLink("K7P-4QX", { WHATSAPP_BUSINESS_NUMBER: "+61491570313" })!;
    const { size, d } = qrPath(link);
    const { data } = encode(link, { ecc: "M", border: QR_QUIET_ZONE });
    expect(QR_QUIET_ZONE).toBe(4);
    expect(size).toBe(data.length);
    const squares = [...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    expect(squares).toHaveLength(data.flat().filter(Boolean).length);
    for (const { x, y } of squares) {
      expect(data[y]![x]).toBe(true);
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(Math.max(x, y)).toBeLessThan(size - QR_QUIET_ZONE);
    }
    // The same link always gives the same picture.
    expect(qrPath(link)).toEqual({ size, d });
  });
});

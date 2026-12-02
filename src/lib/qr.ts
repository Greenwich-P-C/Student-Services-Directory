import { encode } from "uqr";

/**
 * A QR code as one SVG path, drawn on the server. The QR code holds a
 * parent's sign-in code, so it is never sent to an outside QR image service.
 */
export interface QrPath {
  /** Width and height in modules, border included. */
  size: number;
  /** One 1×1 square per dark module. */
  d: string;
}

/** Blank modules around the code, as the QR standard requires. */
export const QR_QUIET_ZONE = 4;

export function qrPath(text: string): QrPath {
  // Medium error correction survives a phone camera at an angle or a smudged
  // screen. The QR standard asks for a quiet zone of four modules on every side.
  const { size, data } = encode(text, { ecc: "M", border: QR_QUIET_ZONE });
  let d = "";
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return { size, d };
}

import { qrPath } from "@/lib/qr";

/**
 * The wa.me link as a QR code, for parents signing in on a computer: their
 * phone's camera opens WhatsApp with the message typed in. CSS hides it on
 * phones and touch-only devices, which open WhatsApp from the button instead.
 */
export function WhatsAppQr({ link }: { link: string }) {
  const { size, d } = qrPath(link);
  return (
    <figure className="wa-qr" data-testid="whatsapp-qr">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={184}
        height={184}
        role="img"
        aria-label="QR code that opens WhatsApp with your sign-in message"
        shapeRendering="crispEdges"
      >
        {/* Always dark on white, whatever the page theme, so cameras can read it. */}
        <rect width={size} height={size} fill="#ffffff" />
        <path d={d} fill="#000000" />
      </svg>
      <figcaption>
        On a computer? Scan this with your phone&rsquo;s camera. WhatsApp opens with the message ready, then tap Send.
      </figcaption>
    </figure>
  );
}

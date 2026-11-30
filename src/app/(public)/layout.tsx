import { SiteFooter, SiteHeader } from "@/components/chrome";
import { analyticsMeasurementId } from "@/lib/config";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  const analyticsEnabled = Boolean(analyticsMeasurementId());
  return (
    <>
      <SiteHeader viewer={null} />
      <main id="main">{children}</main>
      <SiteFooter analyticsEnabled={analyticsEnabled} />
    </>
  );
}

import { SiteFooter, SiteHeader } from "@/components/chrome";
import { analyticsMeasurementId } from "@/lib/config";
import { requestContext } from "@/lib/page";

export default async function DynamicLayout({ children }: { children: React.ReactNode }) {
  const { viewer } = await requestContext();
  const analyticsEnabled = Boolean(analyticsMeasurementId());
  return (
    <>
      <SiteHeader viewer={viewer} />
      <main id="main">{children}</main>
      <SiteFooter analyticsEnabled={analyticsEnabled} />
    </>
  );
}

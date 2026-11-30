import type { Metadata, Viewport } from "next";
import { Barlow_Condensed, Fraunces, Plus_Jakarta_Sans } from "next/font/google";
import { Suspense } from "react";
import "./globals.css";
import { UsageAnalytics } from "@/components/usage-analytics";
import { analyticsMeasurementId, safeAppBaseUrl } from "@/lib/config";
import { directoryName } from "@/lib/seo";

const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-serif",
  display: "swap",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const barlow = Barlow_Condensed({
  subsets: ["latin"],
  weight: "700",
  variable: "--font-display",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(safeAppBaseUrl()),
    title: { default: directoryName, template: `%s | ${directoryName}` },
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#16448c" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const measurementId = analyticsMeasurementId();
  const origin = new URL(safeAppBaseUrl()).origin;
  return (
    <html lang="en-AU" className={`${fraunces.variable} ${jakarta.variable} ${barlow.variable}`}>
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <div className="app">
          {children}
          {measurementId && (
            <Suspense fallback={null}>
              <UsageAnalytics measurementId={measurementId} origin={origin} />
            </Suspense>
          )}
        </div>
      </body>
    </html>
  );
}

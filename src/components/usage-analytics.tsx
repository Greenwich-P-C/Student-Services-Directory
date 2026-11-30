"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { publishedListingId } from "@/lib/public-paths";

type AnalyticsWindow = Window & {
  dataLayer?: IArguments[];
  gtag?: (...args: unknown[]) => void;
  __ssdGtagScriptLoaded?: boolean;
  __ssdCancelGtagLoad?: () => void;
};

function originOf(referrer: string) {
  try {
    const url = new URL(referrer);
    return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}/` : "";
  } catch {
    return "";
  }
}

type PageContext = { page_location: string; page_referrer: string; page_title: string };

function isDisabled(analytics: AnalyticsWindow, id: string): boolean {
  return Boolean(Reflect.get(analytics, `ga-disable-${id}`));
}

function injectTagScript(id: string) {
  const analytics = window as AnalyticsWindow;
  if (analytics.__ssdGtagScriptLoaded || isDisabled(analytics, id)) return;
  analytics.__ssdGtagScriptLoaded = true;
  analytics.__ssdCancelGtagLoad = undefined;
  const script = document.createElement("script");
  script.async = true;
  script.referrerPolicy = "origin";
  script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
  script.onerror = () => {
    analytics.__ssdGtagScriptLoaded = false;
    script.remove();
  };
  document.head.append(script);
}

function scheduleTagScript(id: string): () => void {
  const analytics = window as AnalyticsWindow;
  if (analytics.__ssdGtagScriptLoaded) return () => {};
  analytics.__ssdCancelGtagLoad?.();

  let idleId: number | undefined;
  let timerId: number | undefined;
  let active = true;

  const flush = () => {
    if (!active) return;
    cancel();
    injectTagScript(id);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") flush();
  };

  const scheduleIdle = () => {
    if (!active) return;
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (typeof idle === "function") {
      idleId = idle(flush, { timeout: 2500 });
    } else {
      timerId = window.setTimeout(flush, 1500);
    }
  };

  const cancel = () => {
    if (!active) return;
    active = false;
    window.removeEventListener("load", scheduleIdle);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (idleId !== undefined) {
      const cancelIdle = (window as Window & { cancelIdleCallback?: (handle: number) => void }).cancelIdleCallback;
      cancelIdle?.(idleId);
      idleId = undefined;
    }
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      timerId = undefined;
    }
    if (analytics.__ssdCancelGtagLoad === cancel) analytics.__ssdCancelGtagLoad = undefined;
  };

  analytics.__ssdCancelGtagLoad = cancel;

  if (document.readyState === "complete") {
    scheduleIdle();
  } else {
    window.addEventListener("load", scheduleIdle, { once: true });
  }
  window.addEventListener("pagehide", flush, { once: true });
  document.addEventListener("visibilitychange", onVisibilityChange);

  return cancel;
}

function ensureTagQueued(id: string, page: PageContext) {
  const analytics = window as AnalyticsWindow;
  if (!analytics.gtag) {
    analytics.dataLayer ??= [];
    analytics.gtag = function () {
      // eslint-disable-next-line prefer-rest-params -- Google's tag expects an arguments object in dataLayer.
      analytics.dataLayer?.push(arguments);
    };
    // The Google tag can initialise its own destination before processing the
    // destination config. Set safe defaults first so that initialisation cannot
    // send an automatic page view containing the browser's full URL.
    analytics.gtag("set", { ...page, send_page_view: false });
    analytics.gtag("js", new Date());
    analytics.gtag("consent", "default", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    analytics.gtag("config", id, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: "none",
      cookie_expires: 90 * 24 * 60 * 60,
      ...page,
    });
  }
  if (!analytics.__ssdGtagScriptLoaded && !analytics.__ssdCancelGtagLoad) {
    scheduleTagScript(id);
  }
}

export function UsageAnalytics({ measurementId, origin }: { measurementId: string; origin: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const previousPage = useRef<string | null>(null);
  const previousFilters = useRef("");

  useEffect(() => {
    const listingId = publishedListingId(pathname);
    const listing = listingId && document.querySelector("[data-analytics-public-listing]");
    const browse = pathname === "/" && document.querySelector<HTMLElement>("[data-analytics-filters]");
    const enabled = window.location.origin === origin && Boolean(browse || listing);
    const analytics = window as AnalyticsWindow;
    Object.assign(analytics, { [`ga-disable-${measurementId}`]: !enabled });

    if (!enabled) {
      // Cancel any pending deferred gtag.js injection before it can fire on an account page.
      analytics.__ssdCancelGtagLoad?.();
      previousPage.current = "";
      return;
    }

    const pageLocation = `${origin}${pathname}`;
    const page = {
      page_location: pageLocation,
      page_referrer: previousPage.current === "" ? `${origin}/` : previousPage.current ?? originOf(document.referrer),
      page_title: listing ? "Listing details" : "Browse activities",
    };
    ensureTagQueued(measurementId, page);
    const gtag = analytics.gtag!;
    if (previousPage.current !== pageLocation) {
      gtag("set", page);
      gtag("event", "page_view", {
        ...page,
        ...(listing ? { listing_id: listingId } : {}),
      });
      previousPage.current = pageLocation;
    }

    const recordBrowseFilters = () => {
      const currentBrowse = document.querySelector<HTMLElement>("[data-analytics-filters]");
      if (!currentBrowse) return;
      const filters = currentBrowse.dataset.analyticsFilters ?? "";
      if (filters !== previousFilters.current) {
        const count = currentBrowse.dataset.analyticsFilterCount?.trim();
        const filterCount = Number(count);
        if (count && Number.isInteger(filterCount) && filterCount >= 0) {
          gtag("event", "browse_filters", { filter_count: filterCount });
        }
      }
      previousFilters.current = filters;
    };

    if (browse) {
      recordBrowseFilters();
    }

    function trackProviderClick(event: MouseEvent) {
      if (event.type === "auxclick" && event.button !== 1) return;
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const providerLink = event.target.closest<HTMLAnchorElement>("a[data-analytics-provider]");
      const providerId = providerLink?.dataset.analyticsProvider?.trim();
      if (providerId) gtag("event", "provider_website_click", { listing_id: providerId });
    }

    window.addEventListener("ssd:browse-filters", recordBrowseFilters);
    document.addEventListener("click", trackProviderClick);
    document.addEventListener("auxclick", trackProviderClick);
    return () => {
      window.removeEventListener("ssd:browse-filters", recordBrowseFilters);
      document.removeEventListener("click", trackProviderClick);
      document.removeEventListener("auxclick", trackProviderClick);
    };
  }, [measurementId, origin, pathname, search]);

  return null;
}

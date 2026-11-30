import { sydneyDateKey } from "@/lib/public-paths";

export interface RegistrationWindow {
  opensOn: string | null;
  closesOn: string | null;
  url: string;
}

export interface RegistrationColumns {
  registration_opens_on: string | null;
  registration_closes_on: string | null;
  registration_url: string | null;
}

export function readRegistration(row: RegistrationColumns): RegistrationWindow | null {
  const { registration_opens_on: opensOn, registration_closes_on: closesOn, registration_url: url } = row;
  return url ? { opensOn, closesOn, url } : null;
}

export function registrationStatus(registration: RegistrationWindow, now: Date): "upcoming" | "open" | "closed" | "unknown" {
  const today = sydneyDateKey(now);
  if (registration.opensOn && today < registration.opensOn) return "upcoming";
  if (registration.closesOn && today > registration.closesOn) return "closed";
  return registration.opensOn && registration.closesOn ? "open" : "unknown";
}

const dateLabel = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "Australia/Sydney" });

export function formatRegistrationDate(date: string): string {
  return dateLabel.format(new Date(`${date}T00:00:00Z`));
}

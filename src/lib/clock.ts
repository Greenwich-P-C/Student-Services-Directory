import type { HeaderGetter } from "@/lib/config";

/**
 * End-to-end tests and local visual evaluations need to pin the clock (for
 * example across midnight on 31 December, Sydney time). That hook exists only
 * when E2E_TEST_HOOKS=1, and never on Vercel, so a deployed site always uses
 * real wall-clock time.
 */
export const TEST_NOW_HEADER = "x-test-now";

export function testHooksEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.E2E_TEST_HOOKS === "1" && !env.VERCEL;
}

/** The time a request is handled at. Explicit header overrides E2E_TEST_NOW. */
export function requestNow(headers: HeaderGetter, env: Record<string, string | undefined> = process.env): Date {
  if (testHooksEnabled(env)) {
    const raw = headers.get(TEST_NOW_HEADER) ?? env.E2E_TEST_NOW;
    if (raw) {
      const at = new Date(raw);
      if (!Number.isNaN(at.getTime())) return at;
    }
  }
  return new Date();
}

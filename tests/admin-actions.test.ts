import { beforeEach, describe, expect, it, vi } from "vitest";
import { allowlistCount, allowlistFingerprint, replaceAllowlist } from "@/lib/admin/allowlist";
import { hashPhone } from "@/lib/phone";
import { setupTestDb } from "./helpers/db";

// Server actions run inside a Next.js request. Stand in for the parts of it
// they touch: the admin session check returns this file's database, and a
// redirect throws its target so the test can read the flash message.
const session = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@/lib/page", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/page")>()),
  requireAdminAction: async () => ({ db: session.db }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { importAllowlistAction } = await import("@/app/actions/admin");

const db = setupTestDb();

// ACMA's fictional mobiles only.
const KEPT = "+61491570156";
const NEW_ONE = "+61491570157";
const NEW_TWO = "+61491570158";

/** The confirm form carries the preview's hex hashes, never the numbers. */
function confirmForm(phones: string[], baselineFingerprint?: string): FormData {
  const form = new FormData();
  form.set("phoneHashes", JSON.stringify(phones.map((p) => hashPhone(p).toString("hex"))));
  if (baselineFingerprint !== undefined) form.set("baselineFingerprint", baselineFingerprint);
  return form;
}

async function flash(form: FormData): Promise<URLSearchParams> {
  const error = await importAllowlistAction(form).then(
    () => new Error("expected a redirect"),
    (e: unknown) => e as Error,
  );
  const match = /^REDIRECT (\S+)$/.exec(error.message);
  if (!match) throw error;
  return new URL(match[1]!, "http://admin.test").searchParams;
}

describe("parent list confirm action", () => {
  beforeEach(async () => {
    session.db = db.pool;
    await replaceAllowlist(db.pool, [KEPT]);
  });

  it("refuses a confirm without its preview fingerprint and leaves the list alone", async () => {
    const before = await allowlistFingerprint(db.pool);
    for (const missing of [undefined, "", "not-a-fingerprint"]) {
      const result = await flash(confirmForm([NEW_ONE], missing));
      expect(result.get("error")).toMatch(/Run Preview again/);
      expect(result.get("ok")).toBeNull();
      // Same members, not just the same count.
      expect(await allowlistFingerprint(db.pool)).toBe(before);
    }
  });

  it("replaces the list when the fingerprint matches the current list", async () => {
    const fingerprint = await allowlistFingerprint(db.pool);
    const result = await flash(confirmForm([NEW_ONE, NEW_TWO], fingerprint));
    expect(result.get("ok")).toMatch(/Replaced the parent list: 2 parents/);
    expect(await allowlistCount(db.pool)).toBe(2);
  });
});

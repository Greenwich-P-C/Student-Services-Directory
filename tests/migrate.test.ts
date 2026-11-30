import { describe, expect, it } from "vitest";
import { migrationUrl } from "@/lib/db/migrate";

describe("migration connection", () => {
  it("prefers the direct (unpooled) Neon URL", () => {
    expect(
      migrationUrl({
        DATABASE_URL: "postgres://u@ep-x-pooler.example.neon.tech/db",
        DATABASE_URL_UNPOOLED: "postgres://u@ep-x.example.neon.tech/db",
      }),
    ).toBe("postgres://u@ep-x.example.neon.tech/db");
  });

  it("refuses a pooled host, since the migration lock needs a session", () => {
    expect(() => migrationUrl({ DATABASE_URL: "postgres://u@ep-x-pooler.example.neon.tech/db" })).toThrow(
      /direct connection/,
    );
  });

  it("uses DATABASE_URL for local Postgres and needs one of them", () => {
    expect(migrationUrl({ DATABASE_URL: "postgres://postgres@127.0.0.1:54329/ssd_dev" })).toBe(
      "postgres://postgres@127.0.0.1:54329/ssd_dev",
    );
    expect(() => migrationUrl({})).toThrow(/DATABASE_URL/);
  });
});

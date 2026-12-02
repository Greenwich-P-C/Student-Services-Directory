import path from "node:path";
import { defineConfig } from "@playwright/test";
import { E2E_DATABASE_URL, E2E_STATE_DIR, NOW, PORT_DEFAULT } from "./e2e/env";
import { DEV_EMAIL_HASH_KEY } from "./src/lib/email-hash";

const indexed = process.env.E2E_INDEXED === "1";

const serverEnv = {
  DATABASE_URL: E2E_DATABASE_URL,
  // `next start` runs as production, so it needs the key the fixtures and
  // specs hash with: an exported EMAIL_HASH_KEY, else the development key.
  EMAIL_HASH_KEY: process.env.EMAIL_HASH_KEY?.trim() || DEV_EMAIL_HASH_KEY,
  E2E_TEST_HOOKS: "1",
  // A mobile number ACMA reserves for fiction, so the waiting page shows its
  // WhatsApp button and desktop QR code.
  WHATSAPP_BUSINESS_NUMBER: "+61491570313",
  NEXT_TELEMETRY_DISABLED: "1",
  STRIPE_LINK_STANDARD: "https://buy.stripe.com/test_e2e_standard",
  STRIPE_LINK_PREMIUM: "https://buy.stripe.com/test_e2e_premium",
  APP_BASE_URL: indexed ? "https://greenwichpnc.org.au" : `http://127.0.0.1:${PORT_DEFAULT}`,
  VERCEL_ENV: "production",
  GOOGLE_ANALYTICS_ID: "G-EXAMPLE01",
  GOOGLE_SITE_VERIFICATION: "test-search-console-verification",
};

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.spec\.ts/,
  // Use the production canonical URL only for the local crawler test.
  grep: indexed ? /@indexing/ : undefined,
  // Specs share one database; run them in order.
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: [["list"]],
  outputDir: path.join(E2E_STATE_DIR, "results"),
  use: {
    baseURL: `http://127.0.0.1:${PORT_DEFAULT}`,
    extraHTTPHeaders: { "x-test-now": NOW },
    trace: "retain-on-failure",
    launchOptions: { args: ["--host-resolver-rules=MAP www.googletagmanager.com ~NOTFOUND"] },
  },
  projects: [
    { name: "phone", use: { browserName: "chromium", viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: "desktop", use: { browserName: "chromium", viewport: { width: 1280, height: 800 } } },
  ],
  webServer: [
    {
      command: `node_modules/.bin/next start -p ${PORT_DEFAULT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${PORT_DEFAULT}/`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: serverEnv,
    },
  ],
});

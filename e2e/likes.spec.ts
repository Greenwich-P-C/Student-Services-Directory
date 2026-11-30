import { expect, test } from "@playwright/test";
import { hashEmail } from "../src/lib/email-hash";
import { capture, db, listingIdByName, signInAs, who } from "./helpers";

test("an allowlisted parent likes and unlikes; the count follows", async ({ page, context }, testInfo) => {
  await signInAs(context, `parent-${who(testInfo)}@example.test`);
  const id = await listingIdByName("Likeable Netball");
  await page.goto(`/listings/${id}`);
  const before = Number((await page.getByTestId("like-count").innerText()).match(/\d+/)![0]);

  await page.getByRole("button", { name: "Like Likeable Netball" }).click();
  await expect(page.getByTestId("like-count")).toHaveText(`Liked by ${before + 1} ${before + 1 === 1 ? "parent" : "parents"}, including you`);
  await expect(page.getByRole("button", { name: /Liked\. Unlike/ })).toHaveAttribute("aria-pressed", "true");
  await capture(page, testInfo, "10-liked", "Signed-in parent: liked state with 'including you'");

  await page.getByRole("button", { name: /Liked\. Unlike/ }).click();
  await expect(page.getByTestId("like-count")).toHaveText(`Liked by ${before} ${before === 1 ? "parent" : "parents"}`);
});

test("an allowlisted parent can like and unlike directly from the browse directory", async ({ page, context }, testInfo) => {
  await signInAs(context, `parent-${who(testInfo)}@example.test`);
  const id = await listingIdByName("Likeable Netball");
  await page.goto("/");
  const card = page.locator(`#listing-${id}`);
  const count = card.getByTestId("like-count");
  const before = Number((await count.innerText()).match(/\d+/)![0]);

  await card.getByRole("button", { name: "Like Likeable Netball" }).click();
  await expect(count).toHaveText(`Liked by ${before + 1} ${before + 1 === 1 ? "parent" : "parents"}, including you`);
  await expect(card.getByRole("button", { name: /Liked\. Unlike/ })).toHaveAttribute("aria-pressed", "true");

  await card.getByRole("button", { name: /Liked\. Unlike/ }).click();
  await expect(count).toHaveText(`Liked by ${before} ${before === 1 ? "parent" : "parents"}`);
});

test("removing an email from the parent list drops its like from the count", async ({ page, context }, testInfo) => {
  const email = `leaver-${who(testInfo)}@example.test`;
  await signInAs(context, email);
  const id = await listingIdByName("Thursday Bus Club");
  await page.goto(`/listings/${id}`);
  await expect(page.getByTestId("like-count")).toHaveText("Liked by 2 parents");
  await page.getByRole("button", { name: "Like Thursday Bus Club" }).click();
  await expect(page.getByTestId("like-count")).toHaveText("Liked by 3 parents, including you");

  const emailHash = hashEmail(email);
  await db().query("DELETE FROM allowlist_emails WHERE email_hash = $1", [emailHash]);
  try {
    await page.reload();
    // The like row is kept but no longer counts.
    await expect(page.getByTestId("like-count")).toHaveText("Liked by 2 parents");
  } finally {
    await db().query("INSERT INTO allowlist_emails (email_hash) VALUES ($1) ON CONFLICT DO NOTHING", [emailHash]);
    await db().query("DELETE FROM likes WHERE email_hash = $1", [emailHash]);
  }
});

test("a signed-in email that isn't on the family list sees why it can't like", async ({ page, context }, testInfo) => {
  await signInAs(context, `visitor-${who(testInfo)}@example.test`);
  await page.goto("/");
  await expect(page.getByText("Only parents on the school’s family list can like.").first()).toBeVisible();
});

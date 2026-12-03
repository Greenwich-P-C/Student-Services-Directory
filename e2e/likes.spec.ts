import { expect, test } from "@playwright/test";
import { hashPhone } from "../src/lib/phone";
import { E2E_PHONES } from "./env";
import { capture, db, listingIdByName, phones, signInAs, signInAsParent, who } from "./helpers";

test("a listed parent likes and unlikes; the count follows", async ({ page, context }, testInfo) => {
  await signInAsParent(context, phones(testInfo).parent);
  const id = await listingIdByName("Likeable Netball");
  await page.goto(`/listings/${id}`);
  const count = page.getByTestId("like-count");
  await expect(count).toHaveCount(0);

  await page.getByRole("button", { name: "Like Likeable Netball" }).click();
  await expect(count).toHaveText("Liked by 1 parent, including you");
  await expect(page.getByRole("button", { name: /Liked\. Unlike/ })).toHaveAttribute("aria-pressed", "true");
  await capture(page, testInfo, "10-liked", "Signed-in parent: liked state with 'including you'");

  await page.getByRole("button", { name: /Liked\. Unlike/ }).click();
  await expect(count).toHaveCount(0);
});

test("a listed parent can like and unlike directly from the browse directory", async ({ page, context }, testInfo) => {
  await signInAsParent(context, phones(testInfo).parent);
  const id = await listingIdByName("Likeable Netball");
  await page.goto("/");
  const card = page.locator(`#listing-${id}`);
  const count = card.getByTestId("like-count");
  await expect(count).toHaveCount(0);

  await card.getByRole("button", { name: "Like Likeable Netball" }).click();
  await expect(count).toHaveText("Liked by 1 parent, including you");
  await expect(card.getByRole("button", { name: /Liked\. Unlike/ })).toHaveAttribute("aria-pressed", "true");

  await card.getByRole("button", { name: /Liked\. Unlike/ }).click();
  await expect(count).toHaveCount(0);
});

test("removing a number from the parent list drops its like from the count", async ({ page, context }, testInfo) => {
  const phone = phones(testInfo).leaver;
  await signInAsParent(context, phone);
  const id = await listingIdByName("Thursday Bus Club");
  await page.goto(`/listings/${id}`);
  await expect(page.getByTestId("like-count")).toHaveText("Liked by 2 parents");
  await page.getByRole("button", { name: "Like Thursday Bus Club" }).click();
  await expect(page.getByTestId("like-count")).toHaveText("Liked by 3 parents, including you");

  const phoneHash = hashPhone(phone);
  await db().query("DELETE FROM allowlist_phones WHERE phone_hash = $1", [phoneHash]);
  try {
    await page.reload();
    // The like row is kept but no longer counts.
    await expect(page.getByTestId("like-count")).toHaveText("Liked by 2 parents");
  } finally {
    await db().query("INSERT INTO allowlist_phones (phone_hash) VALUES ($1) ON CONFLICT DO NOTHING", [phoneHash]);
    await db().query("DELETE FROM likes WHERE phone_hash = $1", [phoneHash]);
  }
});

test("a signed-in WhatsApp number removed from the parent list sees why it can't like", async ({ page, context }) => {
  await signInAsParent(context, E2E_PHONES.visitor);
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("Your WhatsApp number isn’t recognised as a current parent");
  await expect(page.getByText("Only listed parents signed in with WhatsApp can like.").first()).toBeVisible();
  await expect(page.getByText("Signed in with WhatsApp", { exact: true })).toBeVisible();

  const id = await listingIdByName("Likeable Netball");
  await page.goto(`/listings/${id}`);
  await expect(page.getByRole("status")).toContainText("Your WhatsApp number isn’t recognised as a current parent");
});

test("an email sign-in can't like: parents use WhatsApp", async ({ page, context }, testInfo) => {
  await signInAs(context, `visitor-${who(testInfo)}@example.test`);
  await page.goto("/");
  await expect(page.getByText("Your WhatsApp number isn’t recognised as a current parent")).toHaveCount(0);
  await expect(page.getByText("Only listed parents signed in with WhatsApp can like.").first()).toBeVisible();
});

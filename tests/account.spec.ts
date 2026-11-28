import { expect, test } from "@playwright/test";
import {
  addMeal,
  launchRecord,
  mealNames,
  openWithAuthenticator,
  startNewAccount,
  watchLaunch,
} from "./support/app";

// U6: accounts without Classic.

test("a brand-new visitor reaches the Daily page without a migration prompt, and stays", async ({
  page,
}) => {
  await startNewAccount(page, "Sam");
  await expect(page.getByText(/migrat/i)).toHaveCount(0);
  await expect(page.getByText("Welcome, Sam!")).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/daily$/);
  await expect(page.getByTestId("main-tabs")).toBeVisible();

  await page.goto("/");
  await expect(page).toHaveURL(/\/daily$/);
});

test("a returning launch opens straight to the Daily page, with no screen in between", async ({
  page,
}) => {
  await startNewAccount(page, "Sam");
  await addMeal(page, { food: "Kibble", category: "Dry food", caloriesPerUnit: 1 });

  await watchLaunch(page);
  await page.reload();
  await expect(mealNames(page)).toHaveText(["Kibble"]);
  await expect(page.getByText("Welcome, Sam!")).toBeVisible();
  expect(await launchRecord(page)).toEqual({
    sawLoading: false,
    sawChecking: false,
    tabsFirst: true,
  });

  // The home-screen app opens at /?source=pwa.
  await page.goto("/?source=pwa");
  await expect(page).toHaveURL(/\/daily$/);
  await expect(mealNames(page)).toHaveText(["Kibble"]);
  expect(await launchRecord(page)).toEqual({
    sawLoading: false,
    sawChecking: false,
    tabsFirst: true,
  });
});

test("a hint left in a browser with no account still gets the welcome screen, and is dropped", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("sammygram-account-ready", "1");
    }
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("sammygram-account-ready"))).toBeNull();

  await watchLaunch(page);
  await page.reload();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  expect((await launchRecord(page)).tabsFirst).toBe(false);
});

test("a passkey saved on one device restores the account and its rows on another", async ({
  browser,
}) => {
  const a = await openWithAuthenticator(browser);
  await startNewAccount(a.page, "Alex");
  await addMeal(a.page, { food: "Oatmeal", category: "Breakfast", caloriesPerUnit: 1 });

  await a.page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = a.page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Save a passkey" }).click();
  await expect(settings.getByText("Passkey saved")).toBeVisible();
  const { credentials } = await a.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: a.authenticatorId,
  });
  expect(credentials).toHaveLength(1);

  // The passkey syncs to a second device (iCloud Keychain and the like).
  const b = await openWithAuthenticator(browser);
  await b.cdp.send("WebAuthn.addCredential", {
    authenticatorId: b.authenticatorId,
    credential: credentials[0],
  });
  await b.page.goto("/");
  await b.page.getByRole("button", { name: "Sign in with your passkey" }).click();

  await expect(b.page).toHaveURL(/\/daily$/, { timeout: 30_000 });
  await expect(mealNames(b.page)).toHaveText(["Oatmeal"], { timeout: 30_000 });
  await expect(b.page.getByText("Welcome, Alex!")).toBeVisible();

  // A saved its passkey, so logging out there asks nothing.
  await a.page.keyboard.press("Escape");
  await a.page.getByTitle("Log out").filter({ visible: true }).click();
  await expect(a.page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(a.page.getByRole("alertdialog")).toHaveCount(0);
});

test("Sign in in the header opens a saved passkey's account from any page", async ({ browser }) => {
  const a = await openWithAuthenticator(browser);
  await startNewAccount(a.page, "Robin");
  await addMeal(a.page, { food: "Kibble", category: "Dry food", caloriesPerUnit: 1 });
  await a.page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = a.page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Save a passkey" }).click();
  await expect(settings.getByText("Passkey saved")).toBeVisible();
  const { credentials } = await a.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: a.authenticatorId,
  });

  const b = await openWithAuthenticator(browser);
  await b.cdp.send("WebAuthn.addCredential", {
    authenticatorId: b.authenticatorId,
    credential: credentials[0],
  });
  await b.page.goto("/about");
  await b.page
    .getByRole("button", { name: "Sign in", exact: true })
    .filter({ visible: true })
    .click();

  await expect(b.page).toHaveURL(/\/daily$/, { timeout: 30_000 });
  await expect(mealNames(b.page)).toHaveText(["Kibble"], { timeout: 30_000 });
  await expect(b.page.getByText("Welcome, Robin!")).toBeVisible();
});

test("a failed header Sign in shows why under Start, and keeps a redirect", async ({ browser }) => {
  // An authenticator with no passkey on it: the prompt can't succeed.
  const { page } = await openWithAuthenticator(browser);
  const signIn = page
    .getByRole("button", { name: "Sign in", exact: true })
    .filter({ visible: true });
  const reason = page.getByRole("alert");

  await page.goto("/?redirect=%2Fweight");
  await signIn.click();
  await expect(reason).toContainText("passkey");
  await expect(page).toHaveURL(/\/\?redirect=%2Fweight$/);

  await page.goto("/about");
  await signIn.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(reason).toContainText("passkey");

  // The error belongs to that attempt: leaving and coming back doesn't show it again.
  await page.getByRole("link", { name: "Read Sammy’s story" }).click();
  await expect(page).toHaveURL(/\/about$/);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(reason).toHaveCount(0);
});

test("saving a passkey from Settings hides the offer banner right away", async ({ browser }) => {
  const { page } = await openWithAuthenticator(browser);
  await startNewAccount(page, "Pat");
  // Behind the open Settings dialog the banner is aria-hidden, so find it by CSS.
  const offer = page.locator('section[aria-label="Save a passkey"]');
  await expect(offer).toBeVisible();

  await page.getByTitle("Application settings").filter({ visible: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(offer).toBeAttached();
  await settings.getByRole("button", { name: "Save a passkey" }).click();
  await expect(settings.getByText("Passkey saved")).toBeVisible();
  await expect(offer).toHaveCount(0);
  await expect(settings).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(offer).toHaveCount(0);
});

test("a signed-in account the server confirms has no setup status gets the name step", async ({
  page,
}) => {
  // The test harness signs this browser in as a device account with no profile row.
  await page.goto("/tests/harness/jazz.html");
  await page.waitForFunction(() => document.body.dataset.ready === "true");
  // A hint left from an earlier account here: it opens the shell, then is dropped.
  await page.evaluate(() => localStorage.setItem("sammygram-account-ready", "1"));

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with your passkey" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => localStorage.getItem("sammygram-account-ready"))).toBeNull();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("First name").fill("Lee");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/daily$/);
  await expect(page.getByText("Welcome, Lee!")).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/daily$/);
});

test("after logging out and reloading, the welcome screen shows, not the last user's data", async ({
  page,
}) => {
  await startNewAccount(page, "Robin");
  await addMeal(page, { food: "Secret snack", category: "Treats", caloriesPerUnit: 1 });

  await page.getByTitle("Log out").filter({ visible: true }).click();
  await page.getByRole("button", { name: "Log out without a passkey" }).click();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();

  // Logging out forgets that this device's account was ready: no app shell on launch.
  await watchLaunch(page);
  await page.reload();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(page.getByTestId("main-tabs")).toHaveCount(0);
  expect((await launchRecord(page)).tabsFirst).toBe(false);
  await expect(page.getByText("Secret snack")).toHaveCount(0);
  await expect(page.getByText("Welcome, Robin!")).toHaveCount(0);

  await page.goto("/daily");
  await expect(page).toHaveURL(/\/\?redirect=/);
  await expect(page.getByText("Secret snack")).toHaveCount(0);
});

test("logging out of an account with no saved passkey offers one first, and cancel keeps you in", async ({
  page,
}) => {
  await startNewAccount(page);
  await addMeal(page, { food: "Kibble", category: "Dry food", caloriesPerUnit: 1 });

  await page.getByTitle("Log out").filter({ visible: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("passkey");
  await expect(confirm.getByRole("button", { name: "Save a passkey" })).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();

  await expect(mealNames(page)).toHaveText(["Kibble"]);
  await page.reload();
  await expect(page).toHaveURL(/\/daily$/);
  await expect(mealNames(page)).toHaveText(["Kibble"]);
});

test("a redirect survives Start: a new visitor sent from /weight lands on /weight", async ({
  page,
}) => {
  await page.goto("/weight");
  await expect(page).toHaveURL(/\/\?redirect=%2Fweight$/);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("First name").fill("Kim");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/weight$/);
});

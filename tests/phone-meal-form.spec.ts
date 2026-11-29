import { expect, test, type Locator, type Page } from "@playwright/test";
import { mealNames, openAddMeal, startNewAccount } from "./support/app";

// On a phone the meal form is a screen of its own: page content that scrolls with the
// page. A sheet pinned in place gets pushed off the screen by the iPhone's keyboard.
test.use({ viewport: { width: 390, height: 844 } });

/** Choose `value` in one of the form's phone pickers, adding it if it is new. */
async function pick(page: Page, form: Locator, field: string, title: string, value: string) {
  await form.getByRole("group", { name: field }).getByRole("button").first().click();
  const picker = page.getByRole("dialog", { name: title, exact: true });
  await picker.getByRole("searchbox").fill(value);
  await picker.getByRole("searchbox").press("Enter");
  await expect(picker).toBeHidden();
}

const top = async (locator: Locator) => (await locator.boundingBox())!.y;

/** The form's text fields that sit inside something pinned to the window. */
function pinnedFields(form: Locator) {
  return form.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("input, textarea")]
      .filter((field) => {
        for (let node: HTMLElement | null = field; node; node = node.parentElement) {
          if (["fixed", "sticky"].includes(getComputedStyle(node).position)) return true;
        }
        return false;
      })
      .map((field) => field.getAttribute("aria-label") ?? field.tagName),
  );
}

async function logMeal(page: Page, food: string, grams: number) {
  const form = await openAddMeal(page);
  await pick(page, form, "Food Name", "Food", food);
  await pick(page, form, "Food Category", "Category", "Dry food");
  await form.getByLabel("Calorie density input").fill("3.5");
  await form.getByLabel("Meal weight input").fill(String(grams));
  await form.getByRole("button", { name: "Log Meal" }).first().click();
  await expect(form).toBeHidden();
}

test("the meal form is a page of its own, with nothing pinned in place", async ({ page }) => {
  await startNewAccount(page);
  const form = await openAddMeal(page);
  await expect(form).toBeVisible();

  // It stands in for the app, which is hidden, not covered.
  await expect(page.getByTestId("main-tabs")).toBeHidden();
  await expect(page.getByRole("button", { name: "Add Meal" })).toBeHidden();

  // No text field sits inside anything pinned to the window, and the page itself scrolls.
  expect(await form.locator("input, textarea").count()).toBeGreaterThan(1);
  expect(await pinnedFields(form)).toEqual([]);
  expect(await form.evaluate((root) => getComputedStyle(root).position)).toBe("static");

  // Top to bottom: the food, the weight (which has the cursor), then Log Meal, then the
  // other fields. The button is low on the part of the screen a phone's keyboard leaves
  // showing, within reach of a thumb, and the food being logged shows above it.
  await expect(form.getByLabel("Meal weight input")).toBeFocused();
  const food = await top(form.getByRole("group", { name: "Food Name" }));
  const weight = await top(form.getByLabel("Meal weight input"));
  const submit = (await form.getByRole("button", { name: "Log Meal" }).first().boundingBox())!;
  const category = await top(form.getByRole("group", { name: "Food Category" }));
  expect(food).toBeLessThan(weight);
  expect(weight).toBeLessThan(submit.y);
  expect(submit.y).toBeLessThan(category);
  expect(submit.y + submit.height).toBeLessThan(480);
  expect(submit.width).toBeGreaterThan(300);

  // One of each action, and no Clear.
  await expect(form.getByRole("button", { name: "Log Meal" })).toHaveCount(1);
  await expect(form.getByRole("button", { name: "Cancel" })).toHaveCount(1);
  await expect(form.getByRole("button", { name: /^(Clear|Reset)$/ })).toHaveCount(0);

  // Escape closes a picker opened on top of the form before it closes the form.
  await form.getByRole("group", { name: "Food Name" }).getByRole("button").first().click();
  const picker = page.getByRole("dialog", { name: "Food", exact: true });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(form).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(page.getByTestId("main-tabs")).toBeVisible();

  // Cancel brings the app back and logs nothing.
  await openAddMeal(page);
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("main-tabs")).toBeVisible();
  await expect(mealNames(page)).toHaveCount(0);
});

test("a meal can be logged and edited from the phone form, and the page keeps its place", async ({
  page,
}) => {
  await startNewAccount(page);
  await logMeal(page, "kibble", 10);
  await expect(mealNames(page)).toHaveText(["kibble"]);
  await expect(page.getByTestId("daily-total")).toHaveText("35.0");

  // Scroll down to the meal, as on a real day, and open it. A short window makes sure
  // there is somewhere to scroll to.
  await page.setViewportSize({ width: 390, height: 600 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const scrolledTo = await page.evaluate(() => window.scrollY);
  expect(scrolledTo).toBeGreaterThan(0);
  await page.getByTestId("meal-entry").getByRole("button").first().click();
  const form = page.getByRole("dialog", { name: "Edit Meal Entry" });
  await expect(form.getByLabel("Meal weight input")).toHaveValue("10");
  expect(await pinnedFields(form)).toEqual([]);
  // The form starts at its top, whatever the page behind was scrolled to.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Changing a field low in the form, then saving.
  const calories = form.getByLabel("Calorie density input");
  await calories.click();
  await calories.press("ControlOrMeta+a");
  await calories.pressSequentially("4");
  await calories.blur();
  await form.getByRole("button", { name: "Update Meal" }).last().click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("daily-total")).toHaveText("40.0");
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledTo);

  // Cancelling an edit also returns to the same place.
  await page.getByTestId("meal-entry").getByRole("button").first().click();
  await form.getByRole("button", { name: "Cancel" }).first().click();
  await expect(form).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledTo);
  await expect(page.getByTestId("daily-total")).toHaveText("40.0");
});

test("saving with a field missing brings its message into view", async ({ page }) => {
  // A short window, so the fields under the save button start off the screen.
  await page.setViewportSize({ width: 390, height: 400 });
  await startNewAccount(page);
  const form = await openAddMeal(page);
  await pick(page, form, "Food Name", "Food", "kibble");
  await form.getByLabel("Meal weight input").fill("10");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(form.getByRole("group", { name: "Food Category" })).not.toBeInViewport();

  await form.getByRole("button", { name: "Log Meal" }).click();
  await expect(form).toBeVisible();
  const message = form.locator("p.text-destructive").first();
  await expect(message).toBeInViewport();
  await expect(mealNames(page)).toHaveCount(0);
});

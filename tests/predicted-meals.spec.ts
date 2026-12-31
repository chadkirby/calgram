import { expect, test, type Locator, type Page } from "@playwright/test";
import { DateTime } from "luxon";
import {
  addMeal,
  importFile,
  mealNames,
  openAddMeal,
  openDataCard,
  startNewAccount,
} from "./support/app";

// Predicted meals: today's list shows the meals the last ten logged days say to expect.

/** A meal `daysAgo` days back at a wall-clock time, as an import-file entry. */
function historyMeal(
  daysAgo: number,
  hour: number,
  foodName: string,
  weightInGrams: number,
  caloriesPerGram: number,
) {
  const timestamp = DateTime.now()
    .minus({ days: daysAgo })
    .set({ hour, minute: 0, second: 0, millisecond: 0 });
  return {
    id: `co_z${foodName.replace(/\W/g, "")}${hour}d${daysAgo}`,
    timestamp: timestamp.toISO()!,
    foodName,
    foodCategory: foodName === "raw" ? "Raw food" : "Dry food",
    caloriesPerGram,
    weightInGrams,
    totalCalories: weightInGrams * caloriesPerGram,
  };
}

/** `days` days of the same routine: raw at 8:00, kibble at 13:00 and at 19:00. */
async function seedRoutine(page: Page, days = 10, dinnerGrams = 18) {
  const mealEntries = Array.from({ length: days }, (_, i) => i + 1).flatMap((d) => [
    historyMeal(d, 8, "raw", 10, 4.5),
    historyMeal(d, 13, "kibble", 10, 3.5),
    historyMeal(d, 19, "kibble", dinnerGrams, 3.5),
  ]);
  const settings = await openDataCard(page);
  await importFile(page, {
    version: "1.2",
    exportDate: DateTime.now().toUTC().toISO(),
    profile: {},
    mealEntries,
    weightEntries: [],
  });
  await expect(settings.getByRole("alert")).toContainText(`Imported ${mealEntries.length} meals`);
  await page.keyboard.press("Escape");
  await page.reload();
}

const predictedRows = (page: Page) => page.getByTestId("predicted-meal");
/** The predicted rows as "time food weight", top to bottom. */
async function predictedSummary(page: Page) {
  const rows = await predictedRows(page).all();
  return Promise.all(
    rows.map(async (row) => {
      const text = (await row.getByRole("button").first().innerText()).replace(/\s+/g, " ");
      const [, time, food, weight] =
        /^(\S+ [AP]M) Predicted (?:Raw|Dry) food (\w+) (\d+(?:\.\d+)?g)/.exec(text) ?? [];
      return `${time} ${food} ${weight}`;
    }),
  );
}
const foodName = (sheet: Locator) => sheet.getByRole("group", { name: "Food Name" });
/** The meal list's own empty state (the pie chart has another). */
const EMPTY_LIST = "Start logging meals to see them here";
const SKELETON = ["8:00 AM raw 10g", "1:00 PM kibble 10g", "7:00 PM kibble 18g"];

test("an empty day lists the predicted meals, and tapping one logs it", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page);

  // Predicted meals are listed in time order and count toward nothing.
  await expect(predictedRows(page)).toHaveCount(3);
  expect(await predictedSummary(page)).toEqual(SKELETON);
  await expect(mealNames(page)).toHaveCount(0);
  await expect(page.getByTestId("daily-total")).toHaveText("0.0");
  await expect(page.getByTestId("predicted-rule")).toHaveCount(0);
  await expect(page.getByText(EMPTY_LIST)).toHaveCount(0);
  await expect(page.getByText("No meals logged for this date")).toBeVisible();

  // Only today has them.
  await page.getByRole("button", { name: "Previous day" }).click();
  await expect(mealNames(page)).toHaveText(["raw", "kibble", "kibble"]);
  await expect(predictedRows(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Next day" }).click();

  // Tapping logs the meal as predicted and removes that prediction and no other, whatever
  // the time is now.
  await page.getByRole("button", { name: "Log raw, 10g, now" }).click();
  await expect(mealNames(page)).toHaveText(["raw"]);
  await expect(page.getByTestId("daily-total")).toHaveText("45.0");
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(1));

  // It holds after a reload.
  await page.reload();
  await expect(mealNames(page)).toHaveText(["raw"]);
  await expect(predictedRows(page)).toHaveCount(2);
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(1));

  // Deleting a meal that came from a prediction brings the prediction back.
  await page.getByTestId("meal-entry").getByRole("button").nth(1).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(mealNames(page)).toHaveCount(0);
  await expect(predictedRows(page)).toHaveCount(3);
  expect(await predictedSummary(page)).toEqual(SKELETON);

  // From here it is 6:30 PM, so a meal logged now sits within two hours of the 7:00 PM
  // kibble prediction. (Launching the app needs the real clock, so this comes last.)
  await page.clock.setFixedTime(
    DateTime.now().set({ hour: 18, minute: 30, second: 0, millisecond: 0 }).toJSDate(),
  );

  // A double tap on the 1:00 PM kibble logs one meal, stamped now. The second tap finds
  // the row gone, and the meal doesn't clear the 7:00 PM prediction it sits beside.
  await page.evaluate(() => {
    for (let tap = 0; tap < 2; tap++) {
      document.querySelector<HTMLButtonElement>('button[aria-label^="Log kibble"]')!.click();
    }
  });
  await expect(mealNames(page)).toHaveText(["kibble"]);
  await expect(page.getByTestId("meal-entry")).toContainText("6:30 PM");
  await expect(page.getByTestId("daily-total")).toHaveText("35.0");
  expect(await predictedSummary(page)).toEqual([SKELETON[0], SKELETON[2]]);
});

test("a prediction logs the rounded weight it shows", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page, 10, 17.6);
  await expect(predictedRows(page)).toHaveCount(3);
  expect(await predictedSummary(page)).toEqual(SKELETON);

  // The sheet opened from the row starts at the same amount.
  await page.getByRole("button", { name: "Change kibble before logging" }).last().click();
  const sheet = page.getByRole("dialog", { name: /^Log a meal for / });
  await expect(sheet.getByLabel("Meal weight input")).toHaveValue("18");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // 18 g at 3.5 kcal/g, not 17.6 g.
  await page.getByRole("button", { name: "Log kibble, 18g, now" }).click();
  await expect(mealNames(page)).toHaveText(["kibble"]);
  await expect(page.getByTestId("daily-total")).toHaveText("63.0");
  await page.getByTestId("meal-entry").getByRole("button").first().click();
  await expect(page.getByLabel("Meal weight input")).toHaveValue("18");
});

test("a prediction can be dismissed, and a meal logged by hand clears the one it matches", async ({
  page,
}) => {
  await startNewAccount(page);
  await seedRoutine(page);
  await expect(predictedRows(page)).toHaveCount(3);

  await page.getByRole("button", { name: "Dismiss predicted raw" }).click();
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(1));
  await page.reload();
  await expect(predictedRows(page)).toHaveCount(2);
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(1));
  await expect(mealNames(page)).toHaveCount(0);

  // Kibble logged at lunch time clears the lunch prediction, not the dinner one.
  await addMeal(page, { food: "kibble", grams: 12, time: "1:15 PM" });
  await expect(mealNames(page)).toHaveText(["kibble"]);
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(2));

  // Logged meals come first, then a rule, then the predictions: a meal logged for 9:00 PM
  // still sits above the 7:00 PM prediction.
  await addMeal(page, {
    food: "treat",
    category: "Treats",
    grams: 1,
    caloriesPerUnit: 2,
    time: "9:00 PM",
  });
  await expect(mealNames(page)).toHaveText(["kibble", "treat"]);
  const order = await page
    .locator(
      '[data-testid="meal-entry"], [data-testid="predicted-rule"], [data-testid="predicted-meal"]',
    )
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
  expect(order).toEqual(["meal-entry", "meal-entry", "predicted-rule", "predicted-meal"]);
});

test("the edit control opens the meal sheet filled in from the prediction", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page);
  await expect(predictedRows(page)).toHaveCount(3);

  // From here it is 6:30 PM. (Launching the app needs the real clock.)
  await page.clock.setFixedTime(
    DateTime.now().set({ hour: 18, minute: 30, second: 0, millisecond: 0 }).toJSDate(),
  );

  await page.getByRole("button", { name: "Change kibble before logging" }).last().click();
  const sheet = page.getByRole("dialog", { name: /^Log a meal for / });
  await expect(sheet.getByRole("group", { name: "Food Name" })).toContainText("kibble");
  await expect(sheet.getByRole("group", { name: "Food Category" })).toContainText("Dry food");
  await expect(sheet.getByLabel("Calorie density input")).toHaveValue("3.50");
  await expect(sheet.getByLabel("Meal weight input")).toHaveValue("18");
  // The time is now, not the predicted 7:00 PM, so only the weight needs changing.
  await expect(sheet.getByRole("group", { name: "Time" })).toContainText("18:30");
  // The dialog offers saving and closing, with no Clear or Reset.
  await expect(sheet.getByRole("button", { name: /^(Clear|Reset)$/ })).toHaveCount(0);

  // Closing without saving leaves the prediction, and Add Meal doesn't inherit its values.
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(predictedRows(page)).toHaveCount(3);
  const addSheet = await openAddMeal(page);
  await expect(addSheet.getByLabel("Meal weight input")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(addSheet).toBeHidden();

  // Saving with a new weight logs the meal now.
  await page.getByRole("button", { name: "Change kibble before logging" }).last().click();
  // The predicted weight is selected whenever the field is focused, so typing replaces
  // it, even after the field was left once untouched.
  await sheet.getByLabel("Meal weight input").click();
  await sheet.getByRole("tab", { name: "Eaten" }).click();
  await sheet.getByLabel("Meal weight input").click();
  await page.keyboard.type("20");
  await expect(sheet.getByLabel("Meal weight input")).toHaveValue("20");
  await sheet.getByRole("button", { name: "Log Meal" }).click();
  await expect(sheet).toBeHidden();
  const logged = page.getByTestId("meal-entry");
  await expect(logged).toHaveCount(1);
  await expect(logged).toContainText("6:30 PM");
  await expect(logged).toContainText("20g");
  await expect(page.getByTestId("daily-total")).toHaveText("70.0");
  expect(await predictedSummary(page)).toEqual(SKELETON.slice(0, 2));
});

test("a prediction saved from the sheet at a far-off time doesn't come back", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page);
  await expect(predictedRows(page)).toHaveCount(3);

  // The sheet opens at the current time; from here that is noon, so 21 in the hour
  // picker makes 9:00 PM. (Launching the app needs the real clock.)
  await page.clock.setFixedTime(
    DateTime.now().set({ hour: 12, minute: 0, second: 0, millisecond: 0 }).toJSDate(),
  );

  // The 1:00 PM kibble, saved as 9:00 PM: more than two hours from its own slot, and
  // within two hours of the 7:00 PM one.
  await page.getByRole("button", { name: "Change kibble before logging" }).first().click();
  const sheet = page.getByRole("dialog", { name: /^Log a meal for / });
  await sheet.getByRole("group", { name: "Time" }).getByRole("button").click();
  const popover = page.locator("[data-radix-popper-content-wrapper]").last();
  await popover
    .getByRole("listbox")
    .first()
    .getByRole("option", { name: "21", exact: true })
    .click();
  await popover.getByRole("button", { name: "Done" }).click();
  await sheet.getByRole("button", { name: "Log Meal" }).click();
  await expect(sheet).toBeHidden();

  await expect(page.getByTestId("meal-entry")).toContainText("9:00 PM");
  expect(await predictedSummary(page)).toEqual([SKELETON[0], SKELETON[2]]);
});

test("the sheet shows the weight in the profile's unit and leaves the preference alone", async ({
  page,
}) => {
  await startNewAccount(page);
  await seedRoutine(page);
  // Choosing oz for a meal makes it the profile's unit.
  await addMeal(page, {
    food: "treat",
    category: "Treats",
    grams: 1,
    caloriesPerUnit: 2,
    unit: "oz",
    time: "3:00 PM",
  });

  await page.getByRole("button", { name: "Change raw before logging" }).click();
  const sheet = page.getByRole("dialog", { name: /^Log a meal for / });
  await expect(sheet.getByRole("combobox", { name: /weight unit/i })).toContainText("oz");
  await expect(sheet.getByLabel("Meal weight input")).toHaveValue(/^0\.35/);
  await sheet.getByRole("button", { name: "Log Meal" }).click();
  await expect(sheet).toBeHidden();

  const addSheet = await openAddMeal(page);
  await expect(addSheet.getByRole("combobox", { name: /weight unit/i })).toContainText("oz");
});

test("Add Meal starts from the nearest predicted meal still showing", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page);
  await expect(predictedRows(page)).toHaveCount(3);
  // 12:30 PM: the 1:00 PM kibble is nearest. (Set after launch, which needs the real clock.)
  await page.clock.setFixedTime(
    DateTime.now().set({ hour: 12, minute: 30, second: 0, millisecond: 0 }).toJSDate(),
  );
  const close = async (sheet: Locator) => {
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  };

  // Only the food is filled in: the time is now and the weight is left to enter.
  let sheet = await openAddMeal(page);
  await expect(foodName(sheet)).toContainText("kibble");
  await expect(sheet.getByRole("group", { name: "Food Category" })).toContainText("Dry food");
  await expect(sheet.getByLabel("Calorie density input")).toHaveValue("3.50");
  await expect(sheet.getByLabel("Meal weight input")).toHaveValue("");
  await expect(sheet.getByRole("group", { name: "Time" })).toContainText("12:30");
  await close(sheet);
  await expect(predictedRows(page)).toHaveCount(3);

  // With that prediction dismissed, the 8:00 AM raw is nearer than the 7:00 PM kibble.
  await page.getByRole("button", { name: "Dismiss predicted kibble" }).first().click();
  await expect(predictedRows(page)).toHaveCount(2);
  sheet = await openAddMeal(page);
  await expect(foodName(sheet)).toContainText("raw");
  await close(sheet);

  // With raw logged, only the 7:00 PM kibble is left.
  await page.getByRole("button", { name: "Log raw, 10g, now" }).click();
  await expect(predictedRows(page)).toHaveCount(1);
  sheet = await openAddMeal(page);
  await expect(foodName(sheet)).toContainText("kibble");
  await close(sheet);
});

test("four logged days are not enough for predictions", async ({ page }) => {
  await startNewAccount(page);
  await seedRoutine(page, 4);
  await page.getByRole("button", { name: "Previous day" }).click();
  await expect(mealNames(page)).toHaveText(["raw", "kibble", "kibble"]);
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByText(EMPTY_LIST)).toBeVisible();
  await expect(predictedRows(page)).toHaveCount(0);
});

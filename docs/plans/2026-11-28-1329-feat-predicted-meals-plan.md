---
title: Predicted Meals - Plan
type: feat
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Predicted Meals - Plan

## Goal Capsule

- **Objective:** When the owner opens Sammygram on a day they forgot to log earlier meals, today already lists the meals the pet probably had, in order, with the right food and weight. Catching up takes one tap per meal.
- **Means:** A day skeleton derived from recent history on each render and shown as provisional rows on today's Daily page (KTD1, KTD2).
- **Authority:** the Product Contract wins on behavior. KTDs win on mechanism.
- **Stop conditions:**
  - Stop and ask if any step would add a table or column to `jazz/schema.ts`. The plan needs none (KTD1).
  - Stop and ask if a predicted meal would have to count toward a total, the pie chart, an export or the Trend page to make something work (R3).
- **Finishing:** an implementer (ce-work or a human) opens one PR that includes this plan file. The PR body opens with a short list of the user-visible changes. The owner reviews and merges.

---

## Product Contract

### Summary

Today's Daily page shows predicted meals mixed in with logged ones. Tapping a prediction logs it at the current time. A second control opens the meal sheet prefilled, for changing the weight or back-filling a time. A third dismisses it for the day. Predictions come from the last 10 logged days and are never stored.

### Problem Frame

Sammy's feeding routine is stable: the same foods, at about the same weights, in the same order every day. The owner's failure is forgetting to open the app at breakfast or lunch. At dinner they find an empty day and have to reconstruct it from memory, one full meal form at a time. Missed entries also leave gaps in the history that every later feature reads.

### Requirements

**Showing predictions**

- R1. Today's Daily page lists predicted meals and logged meals in one list ordered by time. A predicted row shows its food, weight, calories and time, and says in text that it is predicted.
- R2. Only today shows predictions. Every other date looks as it does now.
- R3. A predicted meal is not a meal until accepted. It is left out of the calorie total, the "Meals Logged" count, the pie chart, exports and the Trend page.
- R4. No predictions appear until the account has at least 5 logged days before today among the last 20 calendar days.

**What gets predicted**

- R5. The skeleton is built from the 10 most recent logged days before today, within the last 20 calendar days. Entries with no real time of day and entries with zero or negative weight are ignored, and a day counts as logged only if it has at least one entry left.
- R6. A food is predicted when it averages at least 0.6 servings per logged day in that window. It gets one slot per serving, rounded, with a minimum of one. Each slot carries the typical time and typical weight of that serving.

**Acting on a prediction**

- R7. Tapping a predicted row logs a meal with the predicted food and weight, stamped with the current time. The weight logged is the rounded weight the row shows, and the meal sheet opened from the row starts from it too.
- R8. An edit control on the row opens the meal sheet prefilled with the predicted food, weight, calories and time. Saving logs the meal as edited. Closing the sheet leaves the prediction in place.
- R9. A dismiss control removes the prediction for the rest of the day on that device.
- R10. A meal logged today with the same food, within 2 hours of a prediction's time, clears that prediction. One meal clears at most one prediction.
- R11. A prediction the owner accepted, by tap or by sheet, does not come back that day on that device, whatever time or food the meal was saved with. Deleting that meal on that device brings the prediction back.
- R12. Tapping a prediction twice logs one meal.
- R14. Changed after the build, replacing the single time-ordered list in R1: logged meals are listed first, then a horizontal rule, then the predicted meals still showing, each group in time order. The rule shows only when both groups have rows.
- R13. Added after the build: Add Meal starts from the food of the prediction nearest the time the sheet was opened, among those still showing. It fills the food, category and calories only; the weight stays empty and the time is now. With no prediction showing, it guesses as before. The earlier guess scored foods by how often they were logged and ignored what the day still expected, so it offered kibble at pup cup's time about one time in seven, and three such guesses were saved unnoticed in one week.

### Key Decisions

- **A whole-day skeleton.** Governs R1. (session-settled: user-directed — chosen over predicting only the next meal: the owner's failure is not opening the app at all, so the earlier meals of the day are the ones that need predicting)
- **A cutoff of 0.6 servings per day.** Governs R6. (session-settled: user-directed — chosen over 1.0: one missed or mislabeled night in the window dropped the nightly pup cup, and a replay over 90 days covered 89% of meals at 0.6 against 68% at 1.0)
- **Tap logs at the current time; the sheet is the back-fill path.** Governs R7, R8. (session-settled: user-directed — chosen over automatically using the predicted time when catching up: the owner wants one control for entering meals in order and one for setting times by hand)
- **Predictions are not meals until accepted.** Governs R3. (session-settled: user-approved — chosen over counting them provisionally in the day's total: a total should only include what was logged)
- **Today only.** Governs R2. (session-settled: user-approved — chosen over showing predictions on past days: the feature is for catching up on the current day)
- **Any change to a prediction goes through the meal sheet.** Governs R8. (session-settled: user-directed — chosen over an inline weight control on the row: the sheet is where the owner edits anything about a prediction, and its main use is setting a time when catching up)
- **The sheet opens at the predicted time.** Governs R8. Follows from the sheet's main use being a catch-up, where the predicted time is closer to the truth than now. For a weight change made at feeding time, the time picker's Now button sets the current time.
- **Five logged days before predictions start.** Governs R4. (session-settled: user-approved — chosen over predicting from any history: one logged day would predict every food from that day)

### Acceptance Examples

- AE1. Covers R7, R11. **Given** a breakfast prediction at 11:15 and the time is 18:30, **when** the owner taps it, **then** a meal is logged at 18:30, the breakfast prediction is gone, and the 18:30 dinner prediction for a different serving of the same food is still there.
- AE2. Covers R10. **Given** kibble predictions at 14:00, 18:30 and 22:00, **when** the owner logs kibble by hand at 18:10, **then** only the 18:30 prediction clears.
- AE3. Covers R10. **Given** a kibble prediction at 14:00, **when** the owner logs kibble at 16:30, **then** the prediction stays, because the meal is more than 2 hours away.
- AE4. Covers R6. **Given** a food logged once on 6 of the last 10 logged days, **then** it is predicted. On 5 of 10 it is not.
- AE5. Covers R6. **Given** kibble logged about 3.4 times a day at around 14:00, 18:30 and 22:00 with weights near 10 g, 18 g and 6 g, **then** the skeleton has three kibble slots in that order with those weights.

### Scope Boundaries

- Notifications or reminders to log a meal.
- Predictions on the Trend or Weight pages, or on any date but today.
- Settings to tune the window, the cutoff or the 2-hour rule.
- Predicting a mealtime whose food varies from day to day. Each food name is counted on its own, so a mealtime split between several foods can show a food the pet didn't get that day, or none at all. The owner dismisses the first and adds the second by hand.
- An inline weight control on the row. The replay showed three slots need a new weight about half the time, so this is the likeliest follow-up.
- Considered and not built: syncing dismissals and accepted predictions across devices. It needs a new table, and the cost of not having it is one stale row to dismiss on a second device. Revisit if the owner logs from two devices on the same day.
- Considered and not built: undo for a dismissal, or a way to show dismissed predictions. A dismissed prediction returns the next day, and Add Meal covers a mistaken dismissal.
- Considered and not built: re-rendering the page at midnight when it is left open and visible. The page already keeps showing the old date in that case, and no prediction can be acted on wrongly because predictions only render when the selected date is today.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The skeleton is derived at render time and never stored.** Accepting a prediction inserts an ordinary `mealEntries` row. There is no schema change and nothing for export or import to carry. This rules out syncing a dismissal or an accepted prediction to another device (KTD5). (session-settled: user-approved — chosen over storing provisional rows in a table: no schema change, and predictions stay out of every total by construction)
- KTD2. **A pure predictor module, separate from `FoodPredictor`.** `src/utils/DayPredictor.ts` takes meals and a "now" and returns the day's slots. It owns R5 and R6:
  - Foods group by the trimmed, lowercased name, reusing `FoodPredictor`'s normalization. A slot's display name is the most recent spelling.
  - Slot count is `Math.round(servings / loggedDays)`, minimum 1.
  - Times cluster with 1-D k-means on minutes since midnight, seeded at the quantiles so the result is deterministic. An empty cluster is dropped.
  - A slot's time is the cluster's median, rounded to 5 minutes. Its weight is the cluster's median grams, rounded to 0.1 g.
  - (session-settled: user-approved — chosen over copying the previous day and over clustering all meals by time first: copying inherits a forgotten day, and the replay showed time-first clustering covered no more meals)
- KTD3. **One clock frame for history: each timestamp's own written offset.** The day comes from `CalorieCalculator.getDateOnlyFromIso`, as the Daily page already does, and the minutes come from the same wall clock. An entry has no real time when its timestamp is date-only or exactly midnight in that frame. A slot's minutes are applied to today in the device's zone.
- KTD4. **Clearing by time is a one-to-one assignment.** Candidate pairs are a slot and a meal logged today with the same normalized food, a positive weight, a real time, and at most 120 minutes apart. Pairs are taken nearest first, and each slot and each meal is used once. On equal distance the earlier slot is taken first. Meals already tied to a slot by KTD5 are not candidates. This owns R10. (session-settled: user-approved — chosen over leaving hand-logged meals to be dismissed manually: the replay matched 89% of meals under this rule)
- KTD5. **A small device-local record of today's handled slots.** One `localStorage` entry holds today's date and a list of handled slots. Each entry has the slot's normalized food, its time, and either "dismissed" or the id of the meal it was accepted as. It is replaced when the date changes. This owns R9, R11 and R12.
  - An entry applies to the current slot of the same food nearest its time, one entry per slot. The skeleton reads only days before today, so it rarely changes during the day. When it does (an import, or a back-filled past day), an entry still lands on the slot it was made for, where a position-based key would shift to a neighbor.
  - Accepting writes the record in the same handler that inserts the row, so the row disappears at once. The shared meal list updates up to 250 ms later (`LIST_INTERVAL_MS`), and time matching alone would leave the row tappable in that gap.
  - Deleting a meal on the Daily page removes any accepted entry pointing at it.
  - Reads and writes are wrapped so a blocked or full `localStorage` degrades to time matching only, following `src/lib/launchHint.ts`.
  - Without this record, a breakfast tapped at dinner time would be stamped 18:30, fall outside the 2-hour rule, and reappear while clearing the dinner slot instead (AE1).
- KTD6. **An accepted meal takes its calories per gram, category and units from the most recent meal of that food in the whole history,** today included, so a new bag's calories carry over. The food is matched by the normalized name of KTD2, since `deriveFoodIntelligence` keys by exact spelling. `totalCalories` is computed at accept time with `CalorieCalculator.calculateMealCalories`, as the form does.
- KTD7. **Predictions wait for the full meal list.** The Daily page first reads only today's meals, then the full list. `src/lib/data.ts` exposes whether the full list has arrived, and predictions render only then. (session-settled: user-approved — chosen over adding a 10-day query for the launch: the skeleton appearing a moment after the page was judged fine)
- KTD8. **The meal sheet gets a create-mode prefill.** `MealEntryForm` takes an optional prefill that `getInitialFormData` applies as initial state.
  - The weight is shown in the profile's preferred unit, so saving doesn't change the account's unit preference through the form's existing `saveProfile` call.
  - The form's own next-food prefill (`applyPrediction`) already skips a form whose food is set.
  - The Daily page keeps the prediction sheet's state apart from Add Meal's, and clears it on every close, so Add Meal never reopens prefilled.
  - A save from this sheet records the slot as accepted (KTD5).

### High-Level Technical Design

How a slot leaves the list during the day:

```mermaid
stateDiagram-v2
  [*] --> Shown: full meal list loaded, date is today
  Shown --> Accepted: tap, or save from the sheet (KTD5)
  Shown --> Dismissed: dismiss control (KTD5)
  Shown --> Cleared: same food logged within 2 h (KTD4)
  Accepted --> Shown: that meal deleted on this device
  Cleared --> Shown: that meal deleted or moved
  Dismissed --> [*]: next day
  Accepted --> [*]: next day
  Cleared --> [*]: next day
```

Where each piece of data comes from on a render:

```mermaid
flowchart TB
  meals[(All meals, live)] --> prior[Days before today]
  meals --> today[Today's meals]
  prior --> predictor["DayPredictor: slots for the day<br/>(KTD2, KTD3)"]
  today --> match["Time matching (KTD4)"]
  local[("Device-local record<br/>(KTD5)")] --> filter
  predictor --> match --> filter[Drop accepted, dismissed and cleared slots]
  filter --> rows[Predicted rows]
  today --> list[Logged rows]
  rows --> merged[One list, ordered by time]
  list --> merged
  today --> totals["Total, count, pie<br/>(logged meals only, R3)"]
```

### Risks

- **A second device shows a stale prediction** when the meal was accepted more than 2 hours from its slot on the first device. See Scope Boundaries.
- **Rows shift when predictions arrive** a moment after the page (KTD7). A tap aimed at a logged row's edit button could land on a row that moved. Rendering predictions in the same pass as the full list keeps this to one shift at launch.
- **The window under-counts a food on days the owner forgot it.** This is the failure the feature exists to fix, and the 0.6 cutoff absorbs up to four misses in ten.

### Sources and Research

- The algorithm and cutoff come from a walk-forward replay over 480 days of real meals. At a 10-day window and a 0.6 cutoff, over the last 90 days: 7.1 predictions a day, 4.4 accepted as predicted, 1.8 needing a new weight, 0.9 dismissed, 0.8 meals added by hand, order right on 93% of days.
- In that replay the breakfast slot was right as predicted 95% of the time and dinner kibble 85%. Dinner people food needed a new weight 54% of the time, bedtime kibble 50%, and the evening chew 40%.
- `src/pages/DailyPage.tsx`: the meal list, the total, the count and the pie all read `filteredMealEntries` or `meals` for the selected date.
- `src/components/MealEntryForm.tsx`: `getInitialFormData`, `applyPrediction`, the `saveProfile` call in `onSubmit`, and how a row's fields are built before `db.insert`.
- `src/lib/data.ts`: `useMealsIncludingDay` returns today's meals first and the full list after, with nothing to tell them apart.
- `src/utils/foodIntelligence.ts`: `deriveFoodIntelligence` already finds the latest calories per gram and category per exact food name.

---

## Implementation Units

### U1. Day predictor

- **Goal:** A pure function that turns meal history into the day's slots.
- **Requirements:** R4, R5, R6. Implements KTD2 and KTD3.
- **Dependencies:** none.
- **Files:** `src/utils/DayPredictor.ts` (new), `src/utils/__tests__/DayPredictor.test.ts` (new), `src/utils/FoodPredictor.ts` (export its name normalization), `src/utils/index.ts`.
- **Approach:** Takes plain `MealRow`s and a `DateTime` for now, like `rankByRecentUse`. Returns slots sorted by time, each with its normalized food, display name, minutes since midnight, and grams. It does not look up calories or category; U2 does.
- **Execution note:** Write the tests first. The cases below are known from the replay.
- **Patterns to follow:** `src/utils/foodIntelligence.ts` for a pure, `Map`-based derivation; `src/utils/__tests__/FoodPredictor.test.ts` for building dated fixtures with Luxon.
- **Test scenarios:**
  - Covers AE5. Ten days of kibble at about 14:00, 18:30 and 22:00 with weights near 10, 18 and 6 g, plus a fourth serving at 21:00 on four days: three slots, in time order, with weights 10, 18 and 6.
  - Covers AE4. A food logged once on 6 of 10 days is predicted with one slot; on 5 of 10 it is absent.
  - A food logged 1.5 times a day gets two slots; 2.4 times a day gets two.
  - "Kibble", "kibble " and "KIBBLE" count as one food, and the slot shows the most recent spelling.
  - Today's own meals never change the result.
  - Date-only entries, entries at exactly midnight and entries with negative grams are ignored. A day holding only such entries does not count as a logged day.
  - Four logged days in the last 20 give no slots; five give slots.
  - Ten logged days that are all more than 20 calendar days old give no slots.
  - A day skipped between logged days is not counted in the average.
  - The same input in a different order gives the same slots.
  - A slot time of 11:13 comes back as 11:15, and a median of 9.25 g as 9.3 g.
  - An entry written with a `+09:00` offset contributes its own wall-clock minutes, not the device's.
- **Verification:** the unit tests pass, and the function has no import from React, Jazz or `localStorage`.

### U2. Slot state: matching, the device record and the hook

- **Goal:** Decide which slots are still showing, and give the page what it needs to accept or dismiss one.
- **Requirements:** R3, R9, R10, R11, R12. Implements KTD4, KTD5, KTD6 and KTD7.
- **Dependencies:** U1.
- **Files:** `src/lib/predictedMeals.ts` (new), `src/lib/__tests__/predictedMeals.test.ts` (new), `src/lib/data.ts`.
- **Approach:**
  1. A pure matcher takes slots and today's meals and returns the slots cleared by time (KTD4).
  2. A small store reads and writes the device record (KTD5).
  3. `src/lib/data.ts` exposes whether the full meal list has loaded (KTD7).
  4. A hook combines them: for a selected date it returns the showing slots, each completed with calories per gram, category and units (KTD6), plus accept, dismiss and "meal deleted" actions. It returns nothing unless the date is today and the full list has loaded.
  5. Accept builds the row as `MealEntryForm` does, inserts it through `withSyncErrorHandling`, and writes the record only after the insert returns a row.
- **Patterns to follow:** `src/lib/launchHint.ts` for guarded `localStorage`; `MealEntryForm`'s `onSubmit` for the row's fields and the insert.
- **Test scenarios:**
  - Covers AE2. Kibble slots at 14:00, 18:30 and 22:00 and a kibble meal at 18:10: only the 18:30 slot clears.
  - Covers AE3. A kibble slot at 14:00 and a kibble meal at 16:30: the slot stays. A meal at exactly 16:00 clears it.
  - Slots at 17:00 and 18:30 and one meal at 17:45, the same distance from both: only the 17:00 slot clears. A meal at 18:00 clears only the 18:30 slot.
  - Two meals near one slot clear one slot only.
  - A meal of a different food, a thrown-out meal (negative grams) and a date-only meal clear nothing.
  - A dismissed entry for kibble at 18:30 still hides the dinner slot after the skeleton changes to put that slot at 18:35 and adds a new kibble slot before it.
  - Covers AE1. A slot recorded as accepted with a meal at 18:30 stays hidden, and that meal does not clear the 18:30 slot of the same food.
  - Removing the accepted meal's entry from the record shows the slot again.
  - A dismissed slot stays hidden after the record is read back.
  - A record written yesterday is ignored and replaced.
  - With `localStorage` throwing on read and write, slots still clear by time and nothing throws.
  - A slot's calories per gram and category come from the food's most recent meal, including one logged today.
  - The hook returns no slots for yesterday's date, and none while only today's meals have loaded.
- **Verification:** the unit tests pass. Accept, called twice in a row for one slot, inserts one row.

### U3. Predicted rows on the Daily page

- **Goal:** Show the skeleton in the meal list and let the owner tap or dismiss a row.
- **Requirements:** R1, R2, R3, R7, R9, R12.
- **Dependencies:** U2.
- **Files:** `src/pages/DailyPage.tsx`, `src/components/PredictedMealRow.tsx` (new), `tests/predicted-meals.spec.ts` (new), `tests/support/app.ts`.
- **Approach:**
  - Merge predicted and logged rows into one list ordered by time. The list renders whenever it has a row of either kind, so an empty day shows its predictions. The "No meals logged" text shows only when there are no rows at all. The total, the count and the pie, with its own empty state, keep reading logged meals only.
  - A predicted row is visibly provisional (dashed border, muted text, the `Sparkles` icon the sheet already uses) and carries the word "Predicted".
  - The row holds three sibling buttons: the main one logs the meal now, one opens the sheet (U4), one dismisses. None is nested in another. Each has a label naming the food.
  - The row uses its own test id, never `meal-entry` or `meal-food`, and no label contains "Add Meal", so existing locators keep matching only logged meals.
  - Deleting a logged meal also calls the hook's "meal deleted" action.
- **Patterns to follow:** the logged row's layout in `src/pages/DailyPage.tsx`; `importFile` and `importedMeal` in `tests/pages.spec.ts` for seeding history.
- **Test scenarios:** (Playwright, with a fixed clock and time zone, and 10 days of history seeded through import)
  - With the clock at 18:00, today lists the seeded breakfast, lunch and dinner predictions in time order, the total reads 0.0 with 0 meals logged, and the "No meals logged" text is absent.
  - Covers AE1. Tapping the breakfast prediction adds a logged row stamped 6:00 PM, raises the total by that meal's calories, and removes that prediction and no other.
  - Tapping a prediction twice quickly leaves one logged row.
  - Dismissing a prediction removes it, and it is still gone after a reload.
  - The previous day shows no predictions.
  - Adding a meal by hand for the lunch food at the lunch time removes the lunch prediction.
  - Deleting a meal that came from a tapped prediction brings the prediction back.
  - A new account with one logged day shows no predictions.
- **Verification:** the new spec passes and the existing specs in `tests/pages.spec.ts` pass unchanged. The page reads correctly at phone width in both light and dark.

### U4. Editing a prediction in the meal sheet

- **Goal:** Open the meal sheet from a prediction with its values filled in.
- **Requirements:** R8, R11. Implements KTD8.
- **Dependencies:** U3.
- **Files:** `src/components/MealEntryForm.tsx`, `src/pages/DailyPage.tsx`, `tests/predicted-meals.spec.ts`.
- **Approach:** Add the create-mode prefill to `MealEntryForm` and a third dialog state on the Daily page for the prediction being edited. The sheet keeps the title Add Meal uses, and its hint line says the values come from a prediction.
- **Patterns to follow:** the edit-mode branch of `getInitialFormData`.
- **Test scenarios:**
  - Opening the sheet from a prediction shows its food, category, calories per gram, weight and predicted time.
  - Saving with a new weight logs the meal at the predicted time with that weight, and the prediction is gone.
  - Covers R11. Changing the time to more than 2 hours from the prediction and saving still removes the prediction.
  - Closing the sheet without saving leaves the prediction, and Add Meal then opens with no prediction's values in it.
  - With the profile set to oz and a prediction whose history is in grams, the sheet shows ounces and saving leaves the profile on oz.
  - A predicted time that is not on a quarter hour shows in the time field as given.
- **Verification:** the spec passes. Add Meal and Edit Meal behave as before.

---

## Verification Contract

| Check                          | Command                      | Applies to |
| ------------------------------ | ---------------------------- | ---------- |
| Unit tests                     | `pnpm test:run`              | U1, U2     |
| End-to-end tests               | `pnpm test:e2e`              | U3, U4     |
| Format and lint                | `pnpm format-and-lint`       | all        |
| Type check and build           | `pnpm build`                 | all        |
| Jazz generated files unchanged | `pnpm jazz:generate --check` | all (KTD1) |

Before the PR opens, load the Daily page in a phone-width browser against the dev server with real history imported, and check the skeleton against the owner's routine.

## Definition of Done

- Every requirement R1 to R12 holds, and each acceptance example has a passing test.
- Every command in the Verification Contract passes.
- `jazz/schema.ts` and the generated Jazz files are unchanged.
- User-facing text says Sammygram where it names the app.
- No code from an abandoned approach is left in the diff.
- The PR includes this plan file and opens with a short list of the user-visible changes.

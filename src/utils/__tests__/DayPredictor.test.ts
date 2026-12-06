import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { predictDay, type PredictedSlot } from "../DayPredictor";
import type { MealRow } from "../../schema";

const NOW = DateTime.fromISO("2026-11-27T18:00:00.000-08:00", { setZone: true });

/** The date `daysAgo` days before NOW, as YYYY-MM-DD. */
const day = (daysAgo: number) => NOW.minus({ days: daysAgo }).toISODate()!;

const meal = (
  foodName: string,
  timestamp: string,
  weightInGrams: number,
): Pick<MealRow, "timestamp" | "foodName" | "weightInGrams"> => ({
  timestamp,
  foodName,
  weightInGrams,
});

/** One meal on the day `daysAgo` days back, at a wall-clock time written with -08:00. */
const at = (daysAgo: number, time: string, foodName: string, grams: number) =>
  meal(foodName, `${day(daysAgo)}T${time}:00.000-08:00`, grams);

/** A weight that marks a meal as not logged that day; `logged` drops it from a fixture. */
const SKIP = Number.NaN;
const logged = (m: { weightInGrams: number }) => !Number.isNaN(m.weightInGrams);

/** The last `count` days before today. */
const lastDays = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

const summary = (slots: PredictedSlot[]) =>
  slots.map(
    (s) =>
      `${s.foodName} ${Math.floor(s.minutes / 60)}:${String(s.minutes % 60).padStart(2, "0")} ${s.weightInGrams}`,
  );

describe("predictDay", () => {
  it("splits a food served three times a day into three slots, each with its own weight", () => {
    const meals = lastDays(10)
      .flatMap((d) => [
        at(d, d % 2 ? "13:50" : "14:10", "kibble", d % 2 ? 10 : 9),
        at(d, d % 2 ? "18:25" : "18:35", "kibble", 18),
        at(d, d % 2 ? "21:55" : "22:05", "kibble", 6),
        // A fourth serving on four of the days, an hour before the bedtime one: it joins the
        // bedtime slot and pulls neither its time nor its weight far.
        at(d, "21:00", "kibble", d <= 4 ? 13 : SKIP),
      ])
      .filter(logged);

    expect(summary(predictDay(meals, NOW))).toEqual([
      // Five days of 9 and five of 10: a weight that was logged, never 9.5.
      "kibble 14:00 9",
      "kibble 18:30 18",
      "kibble 21:55 6",
    ]);
  });

  it("predicts a food logged on 6 of 10 days, and not one logged on 5", () => {
    const meals = lastDays(10)
      .flatMap((d) => [
        at(d, "09:00", "breakfast", 10),
        at(d, "21:00", "pup cup", d <= 6 ? 12 : SKIP),
        at(d, "20:00", "chew", d <= 5 ? 7 : SKIP),
      ])
      .filter(logged);

    expect(predictDay(meals, NOW).map((s) => s.foodName)).toEqual(["breakfast", "pup cup"]);
  });

  it("rounds servings per day to get the number of slots", () => {
    const meals = lastDays(10)
      .flatMap((d) => [
        // 1.5 a day: two slots.
        at(d, "08:00", "wet food", 50),
        at(d, "17:00", "wet food", d % 2 ? 50 : SKIP),
        // 2.4 a day: two slots.
        at(d, "10:00", "treat", 5),
        at(d, "15:00", "treat", 5),
        at(d, "15:20", "treat", d <= 4 ? 5 : SKIP),
      ])
      .filter(logged);

    const foods = predictDay(meals, NOW).map((s) => s.food);
    expect(foods.filter((f) => f === "wet food")).toHaveLength(2);
    expect(foods.filter((f) => f === "treat")).toHaveLength(2);
  });

  it("groups a food whatever its case or spacing, and shows the latest spelling", () => {
    const meals = lastDays(10).map((d) =>
      at(d, "09:00", d === 1 ? "Kibble" : d % 2 ? "kibble " : "KIBBLE", 10),
    );

    const slots = predictDay(meals, NOW);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ food: "kibble", foodName: "Kibble" });
  });

  it("ignores today's own meals", () => {
    const history = lastDays(10).map((d) => at(d, "09:00", "kibble", 10));
    const today = [at(0, "07:00", "kibble", 40), at(0, "12:00", "salmon", 30)];

    expect(predictDay([...history, ...today], NOW)).toEqual(predictDay(history, NOW));
  });

  it("ignores meals with no real time, and thrown-out food", () => {
    const meals = lastDays(10).flatMap((d) => [
      at(d, "09:00", "kibble", 10),
      meal("people food", day(d), 30), // date-only
      meal("old import", `${day(d)}T00:00:00.000-08:00`, 30), // exactly midnight
      at(d, "09:30", "leftovers", -20), // thrown out
    ]);

    expect(predictDay(meals, NOW).map((s) => s.foodName)).toEqual(["kibble"]);
  });

  it("doesn't count a day that holds only ignored meals", () => {
    const meals = [
      ...lastDays(4).map((d) => at(d, "09:00", "kibble", 10)),
      meal("kibble", day(5), 10),
      at(6, "09:00", "kibble", -10),
    ];

    expect(predictDay(meals, NOW)).toEqual([]);
  });

  it("needs five logged days", () => {
    const four = lastDays(4).map((d) => at(d, "09:00", "kibble", 10));
    expect(predictDay(four, NOW)).toEqual([]);

    const five = lastDays(5).map((d) => at(d, "09:00", "kibble", 10));
    expect(predictDay(five, NOW)).toHaveLength(1);
  });

  it("ignores days more than 20 calendar days back", () => {
    const old = lastDays(10).map((d) => at(d + 20, "09:00", "kibble", 10));
    expect(predictDay(old, NOW)).toEqual([]);

    // Day 20 back is still inside the window.
    const edge = [16, 17, 18, 19, 20].map((d) => at(d, "09:00", "kibble", 10));
    expect(predictDay(edge, NOW)).toHaveLength(1);
  });

  it("averages over logged days only, skipping days with nothing logged", () => {
    // Six logged days spread over twelve: the food is on every logged day.
    const meals = [1, 3, 5, 7, 9, 11].map((d) => at(d, "09:00", "kibble", 10));
    expect(predictDay(meals, NOW)).toHaveLength(1);
  });

  it("uses only the ten most recent logged days", () => {
    const meals = [
      // The new food, on the last six days.
      ...lastDays(6).map((d) => at(d, "09:00", "new kibble", 10)),
      // The old food, on the eight days before that.
      ...[7, 8, 9, 10, 11, 12, 13, 14].map((d) => at(d, "09:00", "old kibble", 10)),
    ];

    // Window is days 1 to 10: new on 6 of 10, old on 4 of 10.
    expect(predictDay(meals, NOW).map((s) => s.foodName)).toEqual(["new kibble"]);
  });

  it("gives the same slots whatever order the meals come in", () => {
    const meals = lastDays(10).flatMap((d) => [
      at(d, d % 3 ? "13:40" : "14:20", "kibble", 10),
      at(d, d % 2 ? "18:20" : "18:40", "kibble", 18),
      at(d, "09:00", "raw", 10),
    ]);

    expect(predictDay(meals.toReversed(), NOW)).toEqual(predictDay(meals, NOW));
  });

  it("rounds a slot's time to five minutes and leaves its logged weight as it was", () => {
    const meals = lastDays(10).map((d) =>
      at(d, d % 2 ? "11:12" : "11:14", "raw", d % 2 ? 9.23 : 9.34),
    );

    const [slot] = predictDay(meals, NOW);
    expect(slot.minutes).toBe(11 * 60 + 15);
    expect(slot.weightInGrams).toBe(9.23);
  });

  it("predicts a weight that was logged, the lower middle one for an even count", () => {
    // Sorted, 8 8 8 9 9 11 11 12 12 12: the plain median, 10, was never logged.
    const weights = [8, 12, 9, 11, 12, 8, 12, 9, 11, 8];
    const meals = lastDays(10).map((d, i) => at(d, "09:00", "raw", weights[i]));

    expect(predictDay(meals, NOW)[0].weightInGrams).toBe(9);
  });

  it("reads each meal's time in the offset it was written with", () => {
    const meals = lastDays(10).map((d) => meal("kibble", `${day(d)}T08:00:00.000+09:00`, 10));

    expect(predictDay(meals, NOW)[0].minutes).toBe(8 * 60);
  });

  it("orders slots by time of day", () => {
    const meals = lastDays(10).flatMap((d) => [
      at(d, "18:30", "kibble", 18),
      at(d, "09:00", "raw", 10),
      at(d, "20:00", "chew", 7),
      at(d, "18:20", "people food", 25),
    ]);

    expect(predictDay(meals, NOW).map((s) => s.foodName)).toEqual([
      "raw",
      "people food",
      "kibble",
      "chew",
    ]);
  });
});

import { DateTime } from "luxon";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Meal } from "../data";
import {
  computePredictedMeals,
  editTimestamp,
  forgetMeal,
  nearestSlot,
  readHandled,
  showingSlots,
  writeHandled,
  type HandledSlot,
} from "../predictedMeals";
import { CalorieCalculator } from "@/utils/CalorieCalculator";
import type { PredictedSlot } from "@/utils/DayPredictor";

const NOW = DateTime.fromISO("2026-11-27T18:00:00.000-08:00", { setZone: true });
const TODAY = NOW.toISODate()!;
const day = (daysAgo: number) => NOW.minus({ days: daysAgo }).toISODate()!;

let nextId = 0;
const meal = (
  foodName: string,
  timestamp: string,
  weightInGrams = 10,
  overrides: Partial<Meal> = {},
): Meal => ({
  id: `meal-${nextId++}`,
  timestamp,
  foodName,
  foodCategory: "dry food",
  caloriesPerGram: 3.5,
  weightInGrams,
  totalCalories: weightInGrams * 3.5,
  ...overrides,
});

/** A meal logged today at a wall-clock time. */
const today = (time: string, foodName: string, grams = 10, overrides: Partial<Meal> = {}) =>
  meal(foodName, `${TODAY}T${time}:00.000-08:00`, grams, overrides);

const slot = (time: string, food = "kibble", weightInGrams = 10): PredictedSlot => {
  const [h, m] = time.split(":").map(Number);
  return { food, foodName: food, minutes: h * 60 + m, weightInGrams };
};

const times = (slots: PredictedSlot[]) =>
  slots.map((s) => `${Math.floor(s.minutes / 60)}:${String(s.minutes % 60).padStart(2, "0")}`);

const KIBBLE = [slot("14:00"), slot("18:30"), slot("22:00")];

describe("showingSlots: clearing by time", () => {
  it("clears only the slot nearest a meal of the same food", () => {
    expect(times(showingSlots(KIBBLE, [today("18:10", "kibble")], []))).toEqual(["14:00", "22:00"]);
  });

  it("clears a slot up to two hours away, and no further", () => {
    expect(times(showingSlots([slot("14:00")], [today("16:30", "kibble")], []))).toEqual(["14:00"]);
    expect(times(showingSlots([slot("14:00")], [today("16:00", "kibble")], []))).toEqual([]);
  });

  it("takes the earlier slot when a meal is the same distance from two", () => {
    const slots = [slot("17:00"), slot("18:30")];
    expect(times(showingSlots(slots, [today("17:45", "kibble")], []))).toEqual(["18:30"]);
    expect(times(showingSlots(slots, [today("18:00", "kibble")], []))).toEqual(["17:00"]);
  });

  it("lets two meals near one slot clear only that slot", () => {
    const meals = [today("18:20", "kibble"), today("18:40", "kibble")];
    expect(times(showingSlots([slot("14:00"), slot("18:30")], meals, []))).toEqual(["14:00"]);
  });

  it("matches the food whatever its case or spacing", () => {
    expect(showingSlots([slot("14:00")], [today("14:10", " Kibble")], [])).toEqual([]);
  });

  it("is not cleared by another food, thrown-out food or a meal with no time", () => {
    const meals = [today("14:00", "salmon"), today("14:00", "kibble", -10), meal("kibble", TODAY)];
    expect(times(showingSlots([slot("14:00")], meals, []))).toEqual(["14:00"]);
  });
});

describe("showingSlots: accepted and dismissed slots", () => {
  it("hides an accepted slot, and its meal clears no other slot", () => {
    // Breakfast tapped at 18:30: the meal sits right on the dinner slot.
    const slots = [slot("11:15"), slot("18:30")];
    const accepted = today("18:30", "kibble");
    const handled: HandledSlot[] = [{ food: "kibble", minutes: 11 * 60 + 15, mealId: accepted.id }];

    expect(times(showingSlots(slots, [accepted], handled))).toEqual(["18:30"]);
  });

  it("shows the slot again once its accepted entry is forgotten", () => {
    const handled: HandledSlot[] = [{ food: "kibble", minutes: 14 * 60, mealId: "meal-x" }];
    expect(times(showingSlots([slot("14:00")], [], forgetMeal(handled, "meal-x")))).toEqual([
      "14:00",
    ]);
    expect(forgetMeal(handled, "another-meal")).toEqual(handled);
  });

  it("hides a dismissed slot", () => {
    const handled: HandledSlot[] = [{ food: "kibble", minutes: 18 * 60 + 30 }];
    expect(times(showingSlots(KIBBLE, [], handled))).toEqual(["14:00", "22:00"]);
  });

  it("keeps an entry on its slot when the skeleton shifts", () => {
    // Dismissed at 18:30; the skeleton now has that slot at 18:35 and a new one before it.
    const handled: HandledSlot[] = [{ food: "kibble", minutes: 18 * 60 + 30 }];
    const slots = [slot("14:00"), slot("16:30"), slot("18:35"), slot("22:00")];
    expect(times(showingSlots(slots, [], handled))).toEqual(["14:00", "16:30", "22:00"]);
  });

  it("applies each entry to one slot", () => {
    const handled: HandledSlot[] = [
      { food: "kibble", minutes: 18 * 60 + 30 },
      { food: "kibble", minutes: 18 * 60 + 30 },
    ];
    expect(showingSlots(KIBBLE, [], handled)).toHaveLength(1);
  });
});

/** A predicted slot today at a wall-clock time. */
const at = (time: string) => ({ timestamp: `${TODAY}T${time}:00.000-08:00` });

describe("editTimestamp", () => {
  const now = NOW; // 6:00 PM

  it("starts at the current time within two hours of the prediction", () => {
    expect(editTimestamp(at("17:00"), now)).toBe(now.toISO());
    expect(editTimestamp(at("19:30"), now)).toBe(now.toISO());
    // Exactly two hours ago counts as within.
    expect(editTimestamp(at("16:00"), now)).toBe(now.toISO());
  });

  it("starts at the predicted time when that is more than two hours ago", () => {
    expect(editTimestamp(at("07:00"), now).slice(11, 16)).toBe("07:00");
    expect(editTimestamp(at("15:59"), now).slice(11, 16)).toBe("15:59");
  });

  it("starts at the current time for a prediction still to come, however far off", () => {
    expect(editTimestamp(at("20:01"), now)).toBe(now.toISO());
    expect(editTimestamp(at("23:00"), now)).toBe(now.toISO());
  });
});

describe("nearestSlot", () => {
  it("picks the slot closest to the time, before or after it", () => {
    expect(times([nearestSlot(KIBBLE, 15 * 60)!])).toEqual(["14:00"]);
    expect(times([nearestSlot(KIBBLE, 17 * 60)!])).toEqual(["18:30"]);
    expect(times([nearestSlot(KIBBLE, 23 * 60 + 30)!])).toEqual(["22:00"]);
  });

  it("takes the earlier slot when two are the same distance away", () => {
    const slots = [slot("14:00"), slot("18:00")];
    expect(times([nearestSlot(slots, 16 * 60)!])).toEqual(["14:00"]);
    expect(times([nearestSlot(slots.toReversed(), 16 * 60)!])).toEqual(["14:00"]);
  });

  it("gives nothing when no slots are left", () => {
    expect(nearestSlot([], 16 * 60)).toBeUndefined();
  });
});

describe("the device record", () => {
  beforeEach(() => localStorage.clear());

  it("reads back what was written for the day", () => {
    const handled: HandledSlot[] = [
      { food: "kibble", minutes: 840 },
      { food: "raw", minutes: 660, mealId: "meal-1" },
    ];
    writeHandled(TODAY, handled);
    expect(readHandled(TODAY)).toEqual(handled);
  });

  it("ignores a record written on another day", () => {
    writeHandled(day(1), [{ food: "kibble", minutes: 840 }]);
    expect(readHandled(TODAY)).toEqual([]);
  });

  it("ignores a record that isn't in the expected shape", () => {
    localStorage.setItem("sammygram-handled-predictions", "{not json");
    expect(readHandled(TODAY)).toEqual([]);
    localStorage.setItem(
      "sammygram-handled-predictions",
      JSON.stringify({ day: TODAY, slots: [{ food: 3 }, { food: "kibble", minutes: 840 }] }),
    );
    expect(readHandled(TODAY)).toEqual([{ food: "kibble", minutes: 840 }]);
  });

  it("gives an empty record, and doesn't throw, when storage is unavailable", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    try {
      expect(readHandled(TODAY)).toEqual([]);
      expect(() => writeHandled(TODAY, [{ food: "kibble", minutes: 840 }])).not.toThrow();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });
});

describe("computePredictedMeals", () => {
  /** Ten days of kibble at 14:00, most recently at 4 kcal/g in a new category. */
  const history = Array.from({ length: 10 }, (_, i) =>
    meal(
      i === 0 ? "Kibble" : "kibble",
      `${day(i + 1)}T14:00:00.000-08:00`,
      10,
      i === 0
        ? { caloriesPerGram: 4, foodCategory: "new bag", displayUnit: "g" }
        : { caloriesPerGram: 3.5 },
    ),
  );
  const args = {
    now: NOW,
    selectedDay: TODAY,
    historyLoaded: true,
    handled: [],
    preferredUnit: "g" as const,
  };

  it("completes a slot from the food's most recent meal", () => {
    const [predicted] = computePredictedMeals({ ...args, meals: history });
    expect(predicted).toMatchObject({
      foodName: "Kibble",
      foodCategory: "new bag",
      caloriesPerGram: 4,
      displayUnit: "g",
      weightInGrams: 10,
      totalCalories: 40,
    });
    expect(
      DateTime.fromISO(predicted.timestamp, { setZone: true }).toFormat("yyyy-MM-dd HH:mm"),
    ).toBe(`${TODAY} 14:00`);
  });

  it.each([
    { grams: 17.6, unit: "g", label: "18g", logged: 18, calories: 72 },
    { grams: 5.64, unit: "g", label: "5.6g", logged: 5.6, calories: 22.4 },
    { grams: 9.97, unit: "g", label: "10g", logged: 10, calories: 40 },
    { grams: 100, unit: "oz", label: "3.5oz", logged: 99.22325, calories: 396.89 },
    { grams: 10, unit: "oz", label: "0.35oz", logged: 9.922325, calories: 39.69 },
  ] as const)(
    "logs the $label its row shows for $grams g",
    ({ grams, unit, label, logged, calories }) => {
      const meals = history.map((m) => ({ ...m, weightInGrams: grams, displayUnit: unit }));
      const [predicted] = computePredictedMeals({ ...args, meals });
      expect(CalorieCalculator.getFormattedWeight(predicted, unit)).toBe(label);
      expect(predicted).toMatchObject({ weightInGrams: logged, totalCalories: calories });
    },
  );

  it("uses the preferred unit for a food logged without one", () => {
    const meals = history.map((m) => ({ ...m, displayUnit: undefined }));
    const [predicted] = computePredictedMeals({ ...args, meals, preferredUnit: "oz" });
    expect(predicted).toMatchObject({ displayUnit: "oz", weightInGrams: 9.922325 });
  });

  it("keeps a weight too light to show in its unit", () => {
    const meals = history.map((m) => ({ ...m, weightInGrams: 1, displayUnit: "kg" as const }));
    expect(computePredictedMeals({ ...args, meals })[0].weightInGrams).toBe(1);
  });

  it("takes calories from a meal of that food logged today, under another spelling", () => {
    // Far enough from the slot that it doesn't clear it.
    const bag = today("09:00", "KIBBLE ", 10, { caloriesPerGram: 5, foodCategory: "newest" });
    const [predicted] = computePredictedMeals({ ...args, meals: [...history, bag] });
    expect(predicted).toMatchObject({
      caloriesPerGram: 5,
      foodCategory: "newest",
      totalCalories: 50,
    });
  });

  it("drops slots cleared by today's meals", () => {
    const meals = [...history, today("13:30", "kibble")];
    expect(computePredictedMeals({ ...args, meals })).toEqual([]);
  });

  it("gives each predicted meal its own key", () => {
    // Two servings a day, two minutes apart: two slots that round to the same time.
    const twice = history.flatMap((m) => [
      m,
      { ...m, id: `${m.id}-b`, timestamp: m.timestamp.replace("T14:00", "T14:02") },
    ]);
    const keys = computePredictedMeals({ ...args, meals: twice }).map((p) => p.key);
    expect(keys).toEqual(["kibble@840", "kibble@840#1"]);
  });

  it("keeps a row's key when an earlier row leaves the list", () => {
    const meals = history.flatMap((m) => [
      m,
      {
        ...m,
        id: `${m.id}-raw`,
        foodName: "raw",
        timestamp: m.timestamp.replace("T14:00", "T08:00"),
      },
    ]);
    const key = (handled: HandledSlot[]) =>
      computePredictedMeals({ ...args, meals, handled }).find((p) => p.food === "kibble")?.key;

    expect(key([{ food: "raw", minutes: 8 * 60 }])).toBe(key([]));
  });

  it("predicts nothing for another day", () => {
    expect(computePredictedMeals({ ...args, meals: history, selectedDay: day(1) })).toEqual([]);
  });

  it("predicts nothing until the full history has loaded", () => {
    expect(computePredictedMeals({ ...args, meals: history, historyLoaded: false })).toEqual([]);
    expect(computePredictedMeals({ ...args, meals: undefined })).toEqual([]);
  });
});

import { useCallback, useMemo, useRef, useState } from "react";
import { useDb } from "jazz-tools/react";
import { DateTime } from "luxon";
import { app } from "../../jazz/jazz.generated";
import { toMeal, useAllMealsLoaded, type Meal } from "@/lib/data";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import type { MealWeightUnit } from "@/schema";
import { CalorieCalculator } from "@/utils/CalorieCalculator";
import { predictDay, wallClock, type PredictedSlot } from "@/utils/DayPredictor";
import { normalizeFoodName } from "@/utils/FoodPredictor";
import { WeightConverter } from "@/utils/WeightConverter";
import { SyncErrorHandler, withSyncErrorHandling } from "@/utils/SyncErrorHandler";

/** After a tap logs a prediction, taps on predictions are ignored for this long. */
const DOUBLE_TAP_MS = 400;

/** A logged meal clears a predicted slot of the same food at most this far from it. */
const CLEAR_WITHIN_MINUTES = 120;

/** Editing a prediction starts at the predicted time when that is more than this long ago. */
const EDIT_AT_NOW_WITHIN_MINUTES = 120;

/**
 * A predicted slot the owner dealt with today on this device: accepted as the meal
 * `mealId`, or dismissed when there is none. It names its slot by food and time, not by
 * position, so it stays on that slot if the skeleton shifts during the day.
 */
export interface HandledSlot {
  food: string;
  minutes: number;
  mealId?: string;
}

/**
 * A predicted slot, completed with what logging it needs. Not a meal until accepted. Its
 * weight is the slot's rounded to what the row shows, so a tap logs the amount on the row.
 */
export interface PredictedMeal extends PredictedSlot {
  key: string;
  /** Today at the slot's time, in the device's zone. */
  timestamp: string;
  foodCategory: string;
  caloriesPerGram: number;
  caloriesPerDisplayUnit?: Meal["caloriesPerDisplayUnit"];
  /** The unit the row shows the weight in. */
  displayUnit: MealWeightUnit;
  totalCalories: number;
}

/**
 * Pair each item on the left with one on the right, nearest pairs first, each used once.
 * Equal distances go to the earlier slot, then to the earlier partner, so the result
 * never depends on input order.
 */
function pairNearest<L, R>(
  left: readonly L[],
  right: readonly R[],
  distance: (l: L, r: R) => number | null,
  order: { left: (l: L) => number; right: (r: R) => number },
): Map<L, R> {
  const candidates: { l: L; r: R; d: number }[] = [];
  for (const l of left) {
    for (const r of right) {
      const d = distance(l, r);
      if (d !== null) candidates.push({ l, r, d });
    }
  }
  candidates.sort(
    (a, b) => a.d - b.d || order.left(a.l) - order.left(b.l) || order.right(a.r) - order.right(b.r),
  );
  const pairs = new Map<L, R>();
  const used = new Set<R>();
  for (const { l, r } of candidates) {
    if (pairs.has(l) || used.has(r)) continue;
    pairs.set(l, r);
    used.add(r);
  }
  return pairs;
}

/**
 * The slots still to show: not accepted, not dismissed, and not cleared by a meal logged
 * today. A meal that a slot was accepted as clears no other slot, whatever time it has.
 */
export function showingSlots<S extends PredictedSlot>(
  slots: readonly S[],
  todaysMeals: readonly Pick<Meal, "id" | "timestamp" | "foodName" | "weightInGrams">[],
  handled: readonly HandledSlot[],
): S[] {
  const byHandled = pairNearest(
    slots,
    handled,
    (slot, entry) => (slot.food === entry.food ? Math.abs(slot.minutes - entry.minutes) : null),
    { left: (slot) => slot.minutes, right: (entry) => entry.minutes },
  );
  const open = slots.filter((slot) => !byHandled.has(slot));

  const claimed = new Set(handled.map((entry) => entry.mealId));
  const logged = todaysMeals.flatMap((meal) => {
    if (claimed.has(meal.id) || !(meal.weightInGrams > 0)) return [];
    const clock = wallClock(meal.timestamp);
    return clock ? [{ food: normalizeFoodName(meal.foodName), minutes: clock.minutes }] : [];
  });
  const byMeal = pairNearest(
    open,
    logged,
    (slot, meal) => {
      const apart = Math.abs(slot.minutes - meal.minutes);
      return slot.food === meal.food && apart <= CLEAR_WITHIN_MINUTES ? apart : null;
    },
    { left: (slot) => slot.minutes, right: (meal) => meal.minutes },
  );
  return open.filter((slot) => !byMeal.has(slot));
}

/**
 * The slot nearest `minutes` (minutes since midnight), or undefined when there are none.
 * Equal distances go to the earlier slot.
 */
export function nearestSlot<S extends PredictedSlot>(
  slots: readonly S[],
  minutes: number,
): S | undefined {
  let nearest: S | undefined;
  for (const slot of slots) {
    const apart = Math.abs(slot.minutes - minutes);
    if (
      !nearest ||
      apart < Math.abs(nearest.minutes - minutes) ||
      (apart === Math.abs(nearest.minutes - minutes) && slot.minutes < nearest.minutes)
    ) {
      nearest = slot;
    }
  }
  return nearest;
}

/**
 * When the meal sheet for `slot` starts: at the predicted time when that is more than two
 * hours ago, since the meal is being filled in after the fact; otherwise now.
 */
export function editTimestamp(slot: Pick<PredictedMeal, "timestamp">, now: DateTime): string {
  const ago = now.diff(DateTime.fromISO(slot.timestamp), "minutes").minutes;
  if (ago > EDIT_AT_NOW_WITHIN_MINUTES) return slot.timestamp;
  return now.toISO() ?? slot.timestamp;
}

/** A handled list without the entry for a meal that no longer exists. */
export function forgetMeal(handled: readonly HandledSlot[], mealId: string): HandledSlot[] {
  return handled.filter((entry) => entry.mealId !== mealId);
}

const STORAGE_KEY = "sammygram-handled-predictions";

/** This device's handled slots for `day`, or null when storage can't be read. */
function loadHandled(day: string): HandledSlot[] | null {
  try {
    const record: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof record !== "object" || record === null) return [];
    const { day: recordDay, slots } = record as { day?: unknown; slots?: unknown };
    if (recordDay !== day || !Array.isArray(slots)) return [];
    return slots.flatMap((entry: Partial<HandledSlot> | null) =>
      typeof entry?.food === "string" && typeof entry.minutes === "number"
        ? [
            {
              food: entry.food,
              minutes: entry.minutes,
              ...(typeof entry.mealId === "string" ? { mealId: entry.mealId } : {}),
            },
          ]
        : [],
    );
  } catch {
    return null;
  }
}

/** This device's handled slots for `day`. Empty for any other day, or with no storage. */
export function readHandled(day: string): HandledSlot[] {
  return loadHandled(day) ?? [];
}

export function writeHandled(day: string, slots: readonly HandledSlot[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ day, slots }));
  } catch {
    // Storage unavailable: slots still clear by time, and nothing is remembered.
  }
}

/** `grams` rounded to the amount shown for it in `unit`. */
function gramsAsShown(grams: number, unit: MealWeightUnit): number {
  const shown = WeightConverter.roundForDisplay(WeightConverter.fromGrams(grams, unit), unit);
  // Too light to show in this unit (1 g in kg): keep the weight rather than log nothing.
  return shown > 0 ? WeightConverter.toGrams(shown, unit) : grams;
}

/**
 * The predicted meals to show for `selectedDay`. None unless that day is today and the
 * full meal history has loaded: the launch's first list holds only today's meals. A food
 * last logged without a unit is shown in `preferredUnit`.
 */
export function computePredictedMeals({
  meals,
  historyLoaded,
  selectedDay,
  now,
  handled,
  preferredUnit,
}: {
  meals: readonly Meal[] | undefined;
  historyLoaded: boolean;
  selectedDay: string;
  now: DateTime;
  handled: readonly HandledSlot[];
  preferredUnit: MealWeightUnit;
}): PredictedMeal[] {
  const today = now.toISODate();
  if (!meals || !historyLoaded || !today || selectedDay !== today) return [];

  const todaysMeals = meals.filter(
    (meal) => CalorieCalculator.getDateOnlyFromIso(meal.timestamp) === today,
  );
  const slots = showingSlots(predictDay(meals, now), todaysMeals, handled);
  if (slots.length === 0) return [];

  // Each food's most recent meal, today's included, so a new bag's calories carry over.
  const foods = new Set(slots.map((slot) => slot.food));
  const latest = new Map<string, { meal: Meal; ms: number }>();
  for (const meal of meals) {
    const food = normalizeFoodName(meal.foodName);
    if (!foods.has(food)) continue;
    const ms = DateTime.fromISO(meal.timestamp).toMillis();
    const known = latest.get(food);
    if (!known || ms >= known.ms) latest.set(food, { meal, ms });
  }

  // A key names its slot by food and time, so it holds still while other rows come and go.
  const seen = new Map<string, number>();
  return slots.flatMap((slot) => {
    const name = `${slot.food}@${slot.minutes}`;
    const repeat = seen.get(name) ?? 0;
    seen.set(name, repeat + 1);
    const source = latest.get(slot.food)?.meal;
    const timestamp = now
      .startOf("day")
      .set({ hour: Math.floor(slot.minutes / 60), minute: slot.minutes % 60 })
      .toISO();
    if (!source || !timestamp) return [];
    const displayUnit = source.displayUnit ?? preferredUnit;
    const weightInGrams = gramsAsShown(slot.weightInGrams, displayUnit);
    return [
      {
        ...slot,
        weightInGrams,
        key: repeat ? `${name}#${repeat}` : name,
        timestamp,
        foodCategory: source.foodCategory,
        caloriesPerGram: source.caloriesPerGram,
        caloriesPerDisplayUnit: source.caloriesPerDisplayUnit,
        displayUnit,
        totalCalories: CalorieCalculator.calculateMealCalories(
          weightInGrams,
          source.caloriesPerGram,
        ),
      },
    ];
  });
}

/**
 * Predicted meals for the Daily page's selected date, with the actions a row offers.
 * `meals` is the page's meal list: today's meals at launch, every meal once loaded.
 */
export function usePredictedMeals(
  meals: readonly Meal[] | undefined,
  selectedDate: string,
  preferredUnit: MealWeightUnit,
) {
  const db = useDb();
  const { updateSyncStatus } = useNetworkStatus();
  const historyLoaded = useAllMealsLoaded();
  const today = DateTime.now().toISODate() ?? "";
  const selectedDay = CalorieCalculator.getDateOnlyFromIso(selectedDate);

  // The device record, held in state so a row leaves the list the moment it is handled.
  const [record, setRecord] = useState(() => ({ day: today, slots: readHandled(today) }));
  const handled = useMemo(() => (record.day === today ? record.slots : []), [record, today]);

  // Changes start from what storage holds, so another tab's entries aren't overwritten.
  const update = useCallback(
    (change: (slots: readonly HandledSlot[]) => HandledSlot[]) => {
      const slots = change(loadHandled(today) ?? handled);
      writeHandled(today, slots);
      setRecord({ day: today, slots });
    },
    [today, handled],
  );

  // Only the date is read from `now`, so the skeleton is rebuilt when the day changes.
  const predicted = useMemo(
    () =>
      computePredictedMeals({
        meals,
        historyLoaded,
        selectedDay,
        now: DateTime.fromISO(today),
        handled,
        preferredUnit,
      }),
    [meals, historyLoaded, selectedDay, handled, today, preferredUnit],
  );

  /** Remember that `slot` was logged as `meal`, so it doesn't come back today. */
  const markAccepted = useCallback(
    (slot: PredictedSlot, meal: Meal) =>
      update((slots) => [...slots, { food: slot.food, minutes: slot.minutes, mealId: meal.id }]),
    [update],
  );

  // Slots with an insert under way, so a second tap on the same row logs nothing.
  const accepting = useRef(new Set<string>());
  // An accepted row leaves the list and the next one slides up under the finger, so the
  // second tap of a double tap would land on a different prediction.
  const justAccepted = useRef(false);

  /** Log `slot` as predicted, at the current time. */
  const accept = useCallback(
    async (slot: PredictedMeal) => {
      if (justAccepted.current || accepting.current.has(slot.key)) return;
      accepting.current.add(slot.key);
      justAccepted.current = true;
      setTimeout(() => {
        justAccepted.current = false;
      }, DOUBLE_TAP_MS);
      try {
        const timestamp = DateTime.now().toISO();
        if (!timestamp) return;
        const meal = await withSyncErrorHandling(
          async () =>
            toMeal(
              db.insert(app.mealEntries, {
                timestamp,
                foodName: slot.foodName,
                foodCategory: slot.foodCategory,
                caloriesPerGram: slot.caloriesPerGram,
                caloriesPerDisplayUnit: slot.caloriesPerDisplayUnit,
                weightInGrams: slot.weightInGrams,
                displayUnit: slot.displayUnit,
                notes: "",
                totalCalories: slot.totalCalories,
              }).value,
            ),
          "meal-creation",
          updateSyncStatus,
        )();
        markAccepted(slot, meal);
      } catch (error) {
        console.error("Error logging predicted meal:", error);
        SyncErrorHandler.handleSyncError(error, updateSyncStatus);
      } finally {
        accepting.current.delete(slot.key);
      }
    },
    [db, updateSyncStatus, markAccepted],
  );

  /** Hide `slot` for the rest of the day on this device. */
  const dismiss = useCallback(
    (slot: PredictedSlot) =>
      update((slots) => [...slots, { food: slot.food, minutes: slot.minutes }]),
    [update],
  );

  /** A deleted meal no longer holds the slot it was accepted for. */
  const mealDeleted = useCallback(
    (mealId: string) => update((slots) => forgetMeal(slots, mealId)),
    [update],
  );

  return { predicted, accept, markAccepted, dismiss, mealDeleted };
}

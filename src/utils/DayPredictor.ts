import { DateTime } from "luxon";
import type { MealRow } from "../schema";
import { normalizeFoodName } from "./FoodPredictor";

/** How many of the most recent logged days the skeleton is built from. */
const WINDOW_DAYS = 10;
/** Logged days older than this many calendar days are ignored. */
const LOOKBACK_DAYS = 20;
/** Fewer logged days than this give no predictions. */
const MIN_LOGGED_DAYS = 5;
/** A food is predicted at this many servings per logged day or more, written as a ratio. */
const MIN_SERVINGS = { per: 10, servings: 6 };

/** One meal the day is expected to hold. */
export interface PredictedSlot {
  /** The food's name, trimmed and lowercased: what meals are matched on. */
  food: string;
  /** The food's name as most recently written. */
  foodName: string;
  /** Typical time of day, in minutes since midnight, on a five-minute step. */
  minutes: number;
  /** Typical weight: one that was logged, unrounded. */
  weightInGrams: number;
}

type HistoryMeal = Pick<MealRow, "timestamp" | "foodName" | "weightInGrams">;

/**
 * A timestamp's calendar day and minutes since midnight, on the wall clock it was written
 * with: the frame `CalorieCalculator.getDateOnlyFromIso` puts a meal's day in. `Z` and
 * offset-less datetimes read as UTC, as they do there. Null when the timestamp carries no
 * real time of day: a date-only string, or exactly midnight (how old imports wrote a day).
 */
export function wallClock(timestamp: string): { day: string; minutes: number } | null {
  if (!timestamp.includes("T")) return null;
  const hasOffset = /[+-]\d{2}:\d{2}$/.test(timestamp);
  const dt = DateTime.fromISO(timestamp, hasOffset ? { setZone: true } : { zone: "utc" });
  const day = dt.toISODate();
  if (!day) return null;
  if (dt.hour === 0 && dt.minute === 0 && dt.second === 0 && dt.millisecond === 0) return null;
  return { day, minutes: dt.hour * 60 + dt.minute };
}

/**
 * The middle value, or the lower of the two middle values for an even count: always one
 * of `values`, so a predicted weight is one that was actually logged.
 */
function lowerMedian(values: number[]): number {
  return values.toSorted((a, b) => a - b)[(values.length - 1) >> 1];
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Split items, sorted by `minutes`, into at most `k` groups of nearby times: 1-D k-means,
 * started at the quantiles so the same input always gives the same groups.
 */
function clusterByTime<T extends { minutes: number }>(sorted: T[], k: number): T[][] {
  if (k <= 1) return [sorted];
  let centers = Array.from(
    { length: k },
    (_, i) => sorted[Math.floor(((i + 0.5) * sorted.length) / k)].minutes,
  );
  let groups: T[][] = [];
  for (let pass = 0; pass < 50; pass++) {
    groups = centers.map(() => []);
    for (const item of sorted) {
      let nearest = 0;
      for (let c = 1; c < centers.length; c++) {
        if (Math.abs(item.minutes - centers[c]) < Math.abs(item.minutes - centers[nearest])) {
          nearest = c;
        }
      }
      groups[nearest].push(item);
    }
    const next = groups.map((group, c) =>
      group.length ? group.reduce((sum, item) => sum + item.minutes, 0) / group.length : centers[c],
    );
    if (next.every((center, c) => center === centers[c])) break;
    centers = next;
  }
  return groups.filter((group) => group.length > 0);
}

/**
 * The meals a day is expected to hold, from the logged days before it: one slot per
 * regular serving of each regular food, in time order. Today's own meals are never read,
 * so the result holds still through the day.
 */
export function predictDay(
  meals: readonly HistoryMeal[],
  now: DateTime = DateTime.now(),
): PredictedSlot[] {
  const today = now.toISODate();
  const earliest = now.minus({ days: LOOKBACK_DAYS }).toISODate();
  if (!today || !earliest) return [];

  // Meals that count, by day: a real time of day, eaten rather than thrown out.
  const byDay = new Map<string, { food: string; meal: HistoryMeal; minutes: number }[]>();
  for (const meal of meals) {
    if (!(meal.weightInGrams > 0)) continue;
    // A timestamp starts with its own day, so most of a long history is skipped unparsed.
    const written = meal.timestamp.slice(0, 10);
    if (written >= today || written < earliest) continue;
    const clock = wallClock(meal.timestamp);
    if (!clock) continue;
    const food = normalizeFoodName(meal.foodName);
    if (!food) continue;
    const entry = { food, meal, minutes: clock.minutes };
    const entries = byDay.get(clock.day);
    if (entries) entries.push(entry);
    else byDay.set(clock.day, [entry]);
  }

  const days = [...byDay.keys()].toSorted().slice(-WINDOW_DAYS);
  if (days.length < MIN_LOGGED_DAYS) return [];

  const byFood = new Map<string, { meal: HistoryMeal; minutes: number }[]>();
  for (const day of days) {
    for (const { food, meal, minutes } of byDay.get(day)!) {
      const servings = byFood.get(food);
      if (servings) servings.push({ meal, minutes });
      else byFood.set(food, [{ meal, minutes }]);
    }
  }

  const slots: PredictedSlot[] = [];
  for (const [food, servings] of byFood) {
    // servings / days >= 0.6, in whole numbers so 6 of 10 is never lost to rounding.
    if (servings.length * MIN_SERVINGS.per < MIN_SERVINGS.servings * days.length) continue;
    const perDay = Math.max(1, Math.round(servings.length / days.length));
    // Sorted on values only, so the input's order never shows in the result.
    const sorted = servings.toSorted(
      (a, b) =>
        a.minutes - b.minutes ||
        a.meal.weightInGrams - b.meal.weightInGrams ||
        (a.meal.timestamp < b.meal.timestamp ? -1 : a.meal.timestamp > b.meal.timestamp ? 1 : 0),
    );
    const latest = servings.reduce((a, b) =>
      DateTime.fromISO(b.meal.timestamp).toMillis() > DateTime.fromISO(a.meal.timestamp).toMillis()
        ? b
        : a,
    );
    for (const cluster of clusterByTime(sorted, perDay)) {
      slots.push({
        food,
        foodName: latest.meal.foodName.trim(),
        minutes: Math.min(
          24 * 60 - 5,
          Math.round(median(cluster.map((serving) => serving.minutes)) / 5) * 5,
        ),
        weightInGrams: lowerMedian(cluster.map((serving) => serving.meal.weightInGrams)),
      });
    }
  }

  return slots.toSorted(
    (a, b) => a.minutes - b.minutes || (a.food < b.food ? -1 : a.food > b.food ? 1 : 0),
  );
}

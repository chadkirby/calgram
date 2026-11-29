import type { CalorieUnit, MealRow, MealWeightUnit } from "../schema";
import { CalorieCalculator } from "./CalorieCalculator";
import { CalorieUnitConverter } from "./CalorieUnitConverter";
import { WeightConverter } from "./WeightConverter";

/**
 * A meal as it is weighed and entered: an amount of food and its calorie density, each
 * in the unit it was entered in. The meal form and the connector (worker/mcp) both
 * store meals through this, so their rows agree.
 */
export interface MealMeasure {
  /** The amount weighed, in `weightUnit`. Its sign is ignored: `thrownOut` says which way it counts. */
  weight: number;
  weightUnit: MealWeightUnit;
  /** Calories per one `calorieUnit` of the food. */
  caloriesPerUnit: number;
  calorieUnit: CalorieUnit;
  /** Food thrown out rather than eaten: it counts against the day. */
  thrownOut: boolean;
}

/** The stored fields a measure decides. */
export type MeasuredMealFields = Pick<
  MealRow,
  "caloriesPerGram" | "caloriesPerDisplayUnit" | "weightInGrams" | "displayUnit" | "totalCalories"
>;

/**
 * The stored fields for a measure: weight in grams and calories per gram, the units
 * they were entered in, and the total. Thrown-out food is stored as negative grams and
 * negative calories.
 */
export function measuredMealFields(measure: MealMeasure): MeasuredMealFields {
  const sign = measure.thrownOut ? -1 : 1;
  const gramsWeighed = WeightConverter.toGrams(Math.abs(measure.weight), measure.weightUnit);
  const caloriesPerGram = CalorieUnitConverter.toCaloriesPerGram(
    measure.caloriesPerUnit,
    measure.calorieUnit,
  );
  return {
    caloriesPerGram,
    caloriesPerDisplayUnit: measure.calorieUnit,
    weightInGrams: sign * gramsWeighed,
    displayUnit: measure.weightUnit,
    totalCalories: sign * CalorieCalculator.calculateMealCalories(gramsWeighed, caloriesPerGram),
  };
}

/** A stored meal as the measure that was entered, in its own display units. */
export function mealMeasureOf(meal: Pick<MealRow, keyof MeasuredMealFields>): MealMeasure {
  const weightUnit = meal.displayUnit ?? "g";
  const calorieUnit = meal.caloriesPerDisplayUnit ?? "g";
  return {
    weight: WeightConverter.fromGrams(Math.abs(meal.weightInGrams), weightUnit),
    weightUnit,
    caloriesPerUnit: CalorieUnitConverter.fromCaloriesPerGram(meal.caloriesPerGram, calorieUnit),
    calorieUnit,
    thrownOut: meal.weightInGrams < 0,
  };
}

/**
 * The stored fields to write when part of a meal's measure changes. A part that isn't
 * in `change` keeps its stored value exactly (no round trip through its display unit),
 * and the total is recomputed from the result. An empty change writes nothing.
 *
 * A unit given without its amount changes only the unit the amount is shown in: 100 g
 * with `weightUnit: "oz"` is still 100 g, shown as 3.53 oz. A new amount is read in the
 * unit given with it, or else in the meal's own.
 */
export function changedMealFields(
  meal: Pick<MealRow, keyof MeasuredMealFields>,
  change: Partial<MealMeasure>,
): Partial<MeasuredMealFields> {
  if (Object.values(change).every((value) => value === undefined)) return {};
  const current = mealMeasureOf(meal);
  const fields: Partial<MeasuredMealFields> = {};

  let grams = Math.abs(meal.weightInGrams);
  if (change.weightUnit !== undefined) fields.displayUnit = change.weightUnit;
  if (change.weight !== undefined) {
    const unit = change.weightUnit ?? current.weightUnit;
    grams = WeightConverter.toGrams(Math.abs(change.weight), unit);
    fields.displayUnit = unit;
  }

  let caloriesPerGram = meal.caloriesPerGram;
  if (change.calorieUnit !== undefined) fields.caloriesPerDisplayUnit = change.calorieUnit;
  if (change.caloriesPerUnit !== undefined) {
    const unit = change.calorieUnit ?? current.calorieUnit;
    caloriesPerGram = CalorieUnitConverter.toCaloriesPerGram(change.caloriesPerUnit, unit);
    fields.caloriesPerGram = caloriesPerGram;
    fields.caloriesPerDisplayUnit = unit;
  }

  const sign = (change.thrownOut ?? current.thrownOut) ? -1 : 1;
  fields.weightInGrams = sign * grams;
  fields.totalCalories = sign * CalorieCalculator.calculateMealCalories(grams, caloriesPerGram);
  return fields;
}

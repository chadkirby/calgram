import { describe, expect, it } from "vitest";
import { changedMealFields, mealMeasureOf, measuredMealFields } from "../mealFields";

const oatmeal = measuredMealFields({
  weight: 80,
  weightUnit: "g",
  caloriesPerUnit: 3.8,
  calorieUnit: "g",
  thrownOut: false,
});

describe("measuredMealFields", () => {
  it("stores grams, calories per gram, the entry units and the total", () => {
    expect(oatmeal).toEqual({
      caloriesPerGram: 3.8,
      caloriesPerDisplayUnit: "g",
      weightInGrams: 80,
      displayUnit: "g",
      totalCalories: 304,
    });
  });

  it("converts the entry units to grams", () => {
    const fields = measuredMealFields({
      weight: 2,
      weightUnit: "oz",
      caloriesPerUnit: 100,
      calorieUnit: "oz",
      thrownOut: false,
    });
    expect(fields.weightInGrams).toBe(56.699);
    expect(fields.caloriesPerGram).toBeCloseTo(100 / 28.3495, 10);
    expect(fields.totalCalories).toBe(200);
    expect(fields.displayUnit).toBe("oz");
    expect(fields.caloriesPerDisplayUnit).toBe("oz");
  });

  it("rounds the total to two decimal places", () => {
    const fields = measuredMealFields({
      weight: 33,
      weightUnit: "g",
      caloriesPerUnit: 1.2345,
      calorieUnit: "g",
      thrownOut: false,
    });
    expect(fields.totalCalories).toBe(40.74);
  });

  it("stores thrown-out food as negative grams and calories, whatever the weight's sign", () => {
    for (const weight of [50, -50]) {
      const fields = measuredMealFields({
        weight,
        weightUnit: "g",
        caloriesPerUnit: 2,
        calorieUnit: "g",
        thrownOut: true,
      });
      expect(fields.weightInGrams).toBe(-50);
      expect(fields.totalCalories).toBe(-100);
    }
  });

  it("refuses a negative calorie density", () => {
    expect(() =>
      measuredMealFields({
        weight: 1,
        weightUnit: "g",
        caloriesPerUnit: -1,
        calorieUnit: "g",
        thrownOut: false,
      }),
    ).toThrow("Calorie value cannot be negative");
  });
});

describe("mealMeasureOf", () => {
  it("reads a stored meal back in its own units", () => {
    const stored = measuredMealFields({
      weight: 1.5,
      weightUnit: "lb",
      caloriesPerUnit: 250,
      calorieUnit: "kg",
      thrownOut: true,
    });
    const measure = mealMeasureOf(stored);
    expect(measure.weight).toBeCloseTo(1.5, 5);
    expect(measure.caloriesPerUnit).toBeCloseTo(250, 8);
    expect(measure).toMatchObject({ weightUnit: "lb", calorieUnit: "kg", thrownOut: true });
  });

  it("reads a meal with no stored units as grams", () => {
    expect(mealMeasureOf({ caloriesPerGram: 2, weightInGrams: 10, totalCalories: 20 })).toEqual({
      weight: 10,
      weightUnit: "g",
      caloriesPerUnit: 2,
      calorieUnit: "g",
      thrownOut: false,
    });
  });
});

describe("changedMealFields", () => {
  it("writes nothing for an empty change", () => {
    expect(changedMealFields(oatmeal, {})).toEqual({});
    expect(changedMealFields(oatmeal, { weight: undefined })).toEqual({});
  });

  it("changes the weight and recomputes the total, leaving the calorie density alone", () => {
    expect(changedMealFields(oatmeal, { weight: 100 })).toEqual({
      weightInGrams: 100,
      displayUnit: "g",
      totalCalories: 380,
    });
  });

  it("reads a new weight in the meal's own unit unless one is given", () => {
    const ounces = measuredMealFields({
      weight: 2,
      weightUnit: "oz",
      caloriesPerUnit: 1,
      calorieUnit: "g",
      thrownOut: false,
    });
    expect(changedMealFields(ounces, { weight: 3 }).weightInGrams).toBe(85.0485);
    expect(changedMealFields(ounces, { weight: 3, weightUnit: "g" })).toMatchObject({
      weightInGrams: 3,
      displayUnit: "g",
      totalCalories: 3,
    });
  });

  it("changes only the display unit when a unit comes without its amount", () => {
    expect(changedMealFields(oatmeal, { weightUnit: "oz" })).toEqual({
      displayUnit: "oz",
      weightInGrams: 80,
      totalCalories: 304,
    });
    expect(changedMealFields(oatmeal, { calorieUnit: "kg" })).toEqual({
      caloriesPerDisplayUnit: "kg",
      weightInGrams: 80,
      totalCalories: 304,
    });
  });

  it("changes the calorie density and keeps the stored grams exactly", () => {
    const stored = { ...oatmeal, weightInGrams: 56.699, displayUnit: "oz" as const };
    const fields = changedMealFields(stored, { caloriesPerUnit: 2 });
    expect(fields).toEqual({
      caloriesPerGram: 2,
      caloriesPerDisplayUnit: "g",
      weightInGrams: 56.699,
      totalCalories: 113.4,
    });
  });

  it("flips a meal to thrown out and back", () => {
    const thrown = changedMealFields(oatmeal, { thrownOut: true });
    expect(thrown).toEqual({ weightInGrams: -80, totalCalories: -304 });
    expect(changedMealFields({ ...oatmeal, ...thrown }, { thrownOut: false })).toEqual({
      weightInGrams: 80,
      totalCalories: 304,
    });
  });

  it("keeps a thrown-out meal thrown out when only its weight changes", () => {
    const thrown = { ...oatmeal, weightInGrams: -80, totalCalories: -304 };
    expect(changedMealFields(thrown, { weight: 40 })).toMatchObject({
      weightInGrams: -40,
      totalCalories: -152,
    });
  });
});

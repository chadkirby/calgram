// What the connector's tools do, as plain functions over one account's database. The
// MCP wiring (./mcp.ts) only describes them and passes arguments through. Writes store
// the same fields the app's forms do (src/utils/mealFields.ts).
import type { Db } from "jazz-tools/backend";
import { DateTime } from "luxon";
import { app, type MealEntry, type WeightEntry } from "../../jazz/jazz.generated";
import { updateSteps, type ChangeStep } from "../../src/utils/connectorChanges";
import { commit, undoLatest, type Who } from "./changes";
import type { BodyWeightUnit, CalorieUnit, MealWeightUnit } from "../../src/schema";
import { CalorieCalculator } from "../../src/utils/CalorieCalculator";
import { deriveFoodIntelligence } from "../../src/utils/foodIntelligence";
import {
  changedMealFields,
  mealMeasureOf,
  measuredMealFields,
  type MealMeasure,
} from "../../src/utils/mealFields";

/** A problem with what the agent asked for, worded for the agent to act on. */
export class ToolError extends Error {}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_OFFSET = /[+-]\d{2}:\d{2}$/;
const MAX_MEAL_DAYS = 31;
const MAX_TOTAL_DAYS = 366;
const MAX_FOODS = 50;

function day(value: string, name: string): DateTime {
  const parsed = DAY.test(value) ? DateTime.fromISO(value, { zone: "utc" }) : null;
  if (!parsed?.isValid) throw new ToolError(`${name} must be a date like 2026-11-28.`);
  return parsed;
}

/** `from` to `to` inclusive, as the days themselves. `to` defaults to `from`. */
function dayRange(from: string, to: string | undefined, maxDays: number): string[] {
  const start = day(from, "from");
  const end = to === undefined ? start : day(to, "to");
  const count = end.diff(start, "days").days + 1;
  if (count < 1) throw new ToolError("to must not be before from.");
  if (count > maxDays) throw new ToolError(`Ask for at most ${maxDays} days at a time.`);
  return Array.from({ length: count }, (_, i) => start.plus({ days: i }).toISODate()!);
}

/**
 * A meal's time as the app stores it: the user's local time with its UTC offset. The
 * offset is required because the meal's day is the date in that offset, and the server
 * doesn't know where the user is.
 */
function mealTimestamp(value: string): string {
  const parsed = HAS_OFFSET.test(value) ? DateTime.fromISO(value, { setZone: true }) : null;
  const iso = parsed?.isValid ? parsed.toISO() : null;
  if (!iso) {
    throw new ToolError(
      "timestamp must be the user's local date and time with its UTC offset, like 2026-11-28T12:30:00-08:00.",
    );
  }
  return iso;
}

/** Names are short, so a change's log row (which repeats them) stays small. */
const MAX_NAME = 200;
const MAX_NOTES = 2000;

const text = (value: string, name: string): string => {
  const trimmed = value.trim();
  if (!trimmed) throw new ToolError(`${name} can't be empty.`);
  if (trimmed.length > MAX_NAME)
    throw new ToolError(`${name} can be at most ${MAX_NAME} characters.`);
  return trimmed;
};

const notesText = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length > MAX_NOTES)
    throw new ToolError(`notes can be at most ${MAX_NOTES} characters.`);
  return trimmed;
};

function amount(value: number, name: string, allowZero: boolean): number {
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new ToolError(`${name} must be a ${allowZero ? "non-negative" : "positive"} number.`);
  }
  return value;
}

const round = (value: number, places: number) => Number(value.toFixed(places));

// ---------------------------------------------------------------------------
// Meals

export interface MealView {
  id: string;
  /** Local time with UTC offset, as stored. */
  timestamp: string;
  /** The day the meal counts toward (the date in its own offset). */
  day: string;
  foodName: string;
  foodCategory: string;
  weight: number;
  weightUnit: MealWeightUnit;
  caloriesPerUnit: number;
  calorieUnit: CalorieUnit;
  /** Total calories; negative for food thrown out. */
  calories: number;
  thrownOut: boolean;
  notes: string;
}

export function mealView(row: MealEntry): MealView {
  const measure = mealMeasureOf({
    caloriesPerGram: row.caloriesPerGram,
    caloriesPerDisplayUnit: row.caloriesPerDisplayUnit ?? undefined,
    weightInGrams: row.weightInGrams,
    displayUnit: row.displayUnit ?? undefined,
    totalCalories: row.totalCalories,
  });
  return {
    id: row.id,
    timestamp: row.timestamp,
    day: CalorieCalculator.getDateOnlyFromIso(row.timestamp),
    foodName: row.foodName,
    foodCategory: row.foodCategory,
    weight: round(measure.weight, 3),
    weightUnit: measure.weightUnit,
    caloriesPerUnit: round(measure.caloriesPerUnit, 4),
    calorieUnit: measure.calorieUnit,
    calories: row.totalCalories,
    thrownOut: measure.thrownOut,
    notes: row.notes ?? "",
  };
}

/**
 * Meals whose day is one of `days` (consecutive, ascending). Jazz can match text only
 * exactly or by a part of it, so this asks for the month the days fall in (a meal's
 * timestamp starts with its day) and checks the exact day afterwards. Each query costs
 * a pass over the whole table, so a range over several months is one read of this
 * account's meals instead.
 */
async function mealsOn(db: Db, days: string[]): Promise<MealEntry[]> {
  const months = new Set(days.map((d) => d.slice(0, 8)));
  const rows = await db.all(
    months.size === 1
      ? app.mealEntries.where({ timestamp: { contains: days[0]!.slice(0, 8) } })
      : app.mealEntries,
  );
  const wanted = new Set(days);
  return rows
    .filter((row) => wanted.has(CalorieCalculator.getDateOnlyFromIso(row.timestamp)))
    .toSorted(
      (a, b) => DateTime.fromISO(a.timestamp).toMillis() - DateTime.fromISO(b.timestamp).toMillis(),
    );
}

export async function listMeals(db: Db, args: { from: string; to?: string }) {
  const days = dayRange(args.from, args.to, MAX_MEAL_DAYS);
  const meals = (await mealsOn(db, days)).map(mealView);
  return { meals, dailyTotals: totalsByDay(meals, days) };
}

function totalsByDay(meals: Pick<MealView, "day" | "calories">[], days: string[]) {
  const totals = new Map(days.map((d) => [d, { calories: 0, meals: 0 }]));
  for (const meal of meals) {
    const total = totals.get(meal.day);
    if (!total) continue;
    total.calories += meal.calories;
    total.meals += 1;
  }
  return days.map((d) => ({
    day: d,
    calories: round(totals.get(d)!.calories, 2),
    meals: totals.get(d)!.meals,
  }));
}

export async function dailyTotals(db: Db, args: { from: string; to?: string }) {
  const days = dayRange(args.from, args.to, MAX_TOTAL_DAYS);
  const rows = await mealsOn(db, days);
  return {
    dailyTotals: totalsByDay(
      rows.map((row) => ({
        day: CalorieCalculator.getDateOnlyFromIso(row.timestamp),
        calories: row.totalCalories,
      })),
      days,
    ),
  };
}

/**
 * Foods this account has logged, with what the meal form would fill in for each: the
 * category and calorie density of its latest meal. Most recently used first.
 */
export async function findFoods(db: Db, args: { query?: string }) {
  const rows = await db.all(app.mealEntries);
  const { foodData } = deriveFoodIntelligence(rows);
  const latestUnit = new Map<string, { at: number; unit: CalorieUnit }>();
  for (const row of rows) {
    const at = DateTime.fromISO(row.timestamp).toMillis();
    const seen = latestUnit.get(row.foodName);
    if (!seen || at >= seen.at) {
      latestUnit.set(row.foodName, { at, unit: row.caloriesPerDisplayUnit ?? "g" });
    }
  }
  const needle = args.query?.trim().toLowerCase();
  const foods = Object.entries(foodData)
    .filter(([name]) => !needle || name.toLowerCase().includes(needle))
    .map(([foodName, data]) => {
      const calorieUnit = latestUnit.get(foodName)?.unit ?? "g";
      const { caloriesPerUnit } = mealMeasureOf({
        caloriesPerGram: data.lastUsedCPG,
        caloriesPerDisplayUnit: calorieUnit,
        weightInGrams: 0,
        totalCalories: 0,
      });
      return {
        foodName,
        foodCategory: data.lastUsedCategory,
        caloriesPerUnit: round(caloriesPerUnit, 4),
        calorieUnit,
        timesLogged: data.usageCount,
        lastLogged: data.lastUsed,
      };
    })
    .toSorted(
      (a, b) =>
        DateTime.fromISO(b.lastLogged).toMillis() - DateTime.fromISO(a.lastLogged).toMillis(),
    );
  return { foods: foods.slice(0, MAX_FOODS), more: Math.max(0, foods.length - MAX_FOODS) };
}

export interface MealInput {
  timestamp: string;
  foodName: string;
  foodCategory?: string;
  weight: number;
  weightUnit?: MealWeightUnit;
  caloriesPerUnit?: number;
  calorieUnit?: CalorieUnit;
  thrownOut?: boolean;
  notes?: string;
}

/**
 * Log a meal. A food logged before brings its category and calorie density, as it does
 * in the meal form; a new food needs both.
 */
export async function addMeal(db: Db, input: MealInput, who: Who) {
  const foodName = text(input.foodName, "foodName");
  const timestamp = mealTimestamp(input.timestamp);
  let foodCategory =
    input.foodCategory === undefined ? undefined : text(input.foodCategory, "foodCategory");
  let caloriesPerUnit = input.caloriesPerUnit;
  let calorieUnit = input.calorieUnit;

  if (foodCategory === undefined || caloriesPerUnit === undefined) {
    const known = (await findFoodExactly(db, foodName)) ?? null;
    if (!known) {
      throw new ToolError(
        `"${foodName}" hasn't been logged before, so foodCategory and caloriesPerUnit are needed. Use find_foods to check for a similar name.`,
      );
    }
    foodCategory ??= known.foodCategory;
    if (caloriesPerUnit === undefined) {
      // The known density is per its own unit; a unit given without a density is ignored.
      caloriesPerUnit = known.caloriesPerUnit;
      calorieUnit = known.calorieUnit;
    }
  }

  const [profile] = await db.all(app.profile);
  const measure: MealMeasure = {
    weight: amount(input.weight, "weight", false),
    weightUnit: input.weightUnit ?? profile?.mealWeightUnit ?? "g",
    caloriesPerUnit: amount(caloriesPerUnit, "caloriesPerUnit", true),
    calorieUnit: calorieUnit ?? "g",
    thrownOut: input.thrownOut ?? false,
  };
  const fields = {
    timestamp,
    foodName,
    foodCategory,
    ...measuredMealFields(measure),
    notes: input.notes === undefined ? "" : notesText(input.notes),
  };
  const summary = `Logged ${foodName}, ${amountText(measure.weight, measure.weightUnit)}, on ${dayText(timestamp)}`;
  const row = await commit(db, who, summary, (tx) => {
    const value = tx.insert(app.mealEntries, fields);
    return {
      value,
      steps: [{ kind: "add", table: "mealEntries", ids: [value.id], after: mealColumns(value) }],
    };
  });
  return { meal: mealView(row) };
}

async function findFoodExactly(db: Db, foodName: string) {
  const rows = await db.all(app.mealEntries.where({ foodName }));
  if (rows.length === 0) return undefined;
  const latest = rows.reduce((a, b) =>
    DateTime.fromISO(b.timestamp).toMillis() >= DateTime.fromISO(a.timestamp).toMillis() ? b : a,
  );
  const view = mealView(latest);
  return {
    foodCategory: view.foodCategory,
    caloriesPerUnit: mealMeasureOf({
      caloriesPerGram: latest.caloriesPerGram,
      caloriesPerDisplayUnit: latest.caloriesPerDisplayUnit ?? undefined,
      weightInGrams: latest.weightInGrams,
      totalCalories: latest.totalCalories,
    }).caloriesPerUnit,
    calorieUnit: view.calorieUnit,
  };
}

export type MealChange = { id: string } & Partial<MealInput>;

/** Change the given fields of a meal; the rest stay as stored. */
export async function updateMeal(db: Db, change: MealChange, who: Who) {
  const existing = await db.one(app.mealEntries.where({ id: change.id }));
  if (!existing) throw new ToolError(`No meal has the id ${change.id}.`);

  const measure: Partial<MealMeasure> = {
    weight: change.weight === undefined ? undefined : amount(change.weight, "weight", false),
    weightUnit: change.weightUnit,
    caloriesPerUnit:
      change.caloriesPerUnit === undefined
        ? undefined
        : amount(change.caloriesPerUnit, "caloriesPerUnit", true),
    calorieUnit: change.calorieUnit,
    thrownOut: change.thrownOut,
  };
  const fields = {
    ...(change.timestamp === undefined ? {} : { timestamp: mealTimestamp(change.timestamp) }),
    ...(change.foodName === undefined ? {} : { foodName: text(change.foodName, "foodName") }),
    ...(change.foodCategory === undefined
      ? {}
      : { foodCategory: text(change.foodCategory, "foodCategory") }),
    ...(change.notes === undefined ? {} : { notes: notesText(change.notes) }),
    ...changedMealFields(
      {
        caloriesPerGram: existing.caloriesPerGram,
        caloriesPerDisplayUnit: existing.caloriesPerDisplayUnit ?? undefined,
        weightInGrams: existing.weightInGrams,
        displayUnit: existing.displayUnit ?? undefined,
        totalCalories: existing.totalCalories,
      },
      measure,
    ),
  };
  if (Object.keys(fields).length === 0) throw new ToolError("Give at least one field to change.");
  const before = mealView(existing);
  const summary = `Changed ${before.foodName} on ${dayText(existing.timestamp)}: ${mealDifferences(before, mealView({ ...existing, ...fields }))}`;
  await commit(db, who, summary, (tx) => {
    tx.update(app.mealEntries, existing.id, fields);
    return {
      value: undefined,
      steps: [
        {
          kind: "update",
          table: "mealEntries",
          ids: [existing.id],
          before: valuesBefore(mealColumns(existing), fields),
          after: fields,
        },
      ],
    };
  });
  return { meal: mealView({ ...existing, ...fields }) };
}

// ---------------------------------------------------------------------------
// Weigh-ins

export interface WeighInView {
  id: string;
  /** The day of the weigh-in. */
  date: string;
  weight: number;
  unit: BodyWeightUnit;
  notes: string;
}

const weighInView = (row: WeightEntry): WeighInView => ({
  id: row.id,
  date: CalorieCalculator.getDateOnlyFromIso(row.timestamp),
  weight: row.weightValue,
  unit: row.unit ?? "lbs",
  notes: row.notes ?? "",
});

export async function listWeighIns(db: Db, args: { from?: string; to?: string }) {
  const from = args.from === undefined ? undefined : day(args.from, "from").toISODate()!;
  const to = args.to === undefined ? undefined : day(args.to, "to").toISODate()!;
  if (from && to && to < from) throw new ToolError("to must not be before from.");
  const weighIns = (await db.all(app.weightEntries))
    .map(weighInView)
    .filter((w) => (!from || w.date >= from) && (!to || w.date <= to))
    .toSorted((a, b) => a.date.localeCompare(b.date));
  return { weighIns };
}

export interface WeighInInput {
  date: string;
  weight: number;
  unit?: BodyWeightUnit;
  notes?: string;
}

export async function addWeighIn(db: Db, input: WeighInInput, who: Who) {
  const [profile] = await db.all(app.profile);
  const fields = {
    // The Weight page stores the day alone.
    timestamp: day(input.date, "date").toISODate()!,
    weightValue: amount(input.weight, "weight", false),
    unit: input.unit ?? profile?.bodyWeightUnit ?? "lbs",
    notes: input.notes === undefined ? "" : notesText(input.notes),
  };
  const summary = `Logged a weigh-in for ${dayText(fields.timestamp)}: ${fields.weightValue} ${fields.unit}`;
  const row = await commit(db, who, summary, (tx) => {
    const value = tx.insert(app.weightEntries, fields);
    return {
      value,
      steps: [
        { kind: "add", table: "weightEntries", ids: [value.id], after: weighInColumns(value) },
      ],
    };
  });
  return { weighIn: weighInView(row) };
}

export async function updateWeighIn(
  db: Db,
  change: { id: string } & Partial<WeighInInput>,
  who: Who,
) {
  const existing = await db.one(app.weightEntries.where({ id: change.id }));
  if (!existing) throw new ToolError(`No weigh-in has the id ${change.id}.`);
  const fields = {
    ...(change.date === undefined ? {} : { timestamp: day(change.date, "date").toISODate()! }),
    ...(change.weight === undefined ? {} : { weightValue: amount(change.weight, "weight", false) }),
    ...(change.unit === undefined ? {} : { unit: change.unit }),
    ...(change.notes === undefined ? {} : { notes: notesText(change.notes) }),
  };
  if (Object.keys(fields).length === 0) throw new ToolError("Give at least one field to change.");
  const before = weighInView(existing);
  const after = weighInView({ ...existing, ...fields });
  const summary = `Changed the weigh-in for ${dayText(before.date)}: ${weighInDifferences(before, after)}`;
  await commit(db, who, summary, (tx) => {
    tx.update(app.weightEntries, existing.id, fields);
    return {
      value: undefined,
      steps: [
        {
          kind: "update",
          table: "weightEntries",
          ids: [existing.id],
          before: valuesBefore(weighInColumns(existing), fields),
          after: fields,
        },
      ],
    };
  });
  return { weighIn: weighInView({ ...existing, ...fields }) };
}

export async function deleteWeighIn(db: Db, args: { id: string }, who: Who) {
  const existing = await db.one(app.weightEntries.where({ id: args.id }));
  if (!existing) throw new ToolError(`No weigh-in has the id ${args.id}.`);
  const view = weighInView(existing);
  await commit(
    db,
    who,
    `Deleted the weigh-in for ${dayText(view.date)} (${view.weight} ${view.unit})`,
    (tx) => {
      tx.delete(app.weightEntries, existing.id);
      return {
        value: undefined,
        steps: [
          {
            kind: "delete",
            table: "weightEntries",
            ids: [existing.id],
            before: weighInColumns(existing),
          },
        ],
      };
    },
  );
  return { deleted: view };
}

export async function deleteMeal(db: Db, args: { id: string }, who: Who) {
  const existing = await db.one(app.mealEntries.where({ id: args.id }));
  if (!existing) throw new ToolError(`No meal has the id ${args.id}.`);
  const gone = mealView(existing);
  const summary = `Deleted ${gone.foodName}, ${amountText(gone.weight, gone.weightUnit)}, on ${dayText(existing.timestamp)}`;
  await commit(db, who, summary, (tx) => {
    tx.delete(app.mealEntries, existing.id);
    return {
      value: undefined,
      steps: [
        { kind: "delete", table: "mealEntries", ids: [existing.id], before: mealColumns(existing) },
      ],
    };
  });
  return { deleted: mealView(existing) };
}

// ---------------------------------------------------------------------------
// The change log: a line saying what happened, and what a row held, for undoing

/** A day as the list of changes shows it: "Mar 24, 2026". */
const dayText = (timestamp: string) =>
  DateTime.fromISO(CalorieCalculator.getDateOnlyFromIso(timestamp), { zone: "utc" }).toFormat(
    "LLL d, yyyy",
  );

const amountText = (weight: number, unit: string) => `${weight} ${unit}`;

/** What differs between two forms of a meal, for a change's summary: "3.6 → 1.5 cal/g, notes". */
function mealDifferences(before: MealView, after: MealView): string {
  const parts: string[] = [];
  if (before.foodName !== after.foodName) parts.push(`renamed to ${after.foodName}`);
  if (before.foodCategory !== after.foodCategory) {
    parts.push(`category ${before.foodCategory} → ${after.foodCategory}`);
  }
  if (before.weight !== after.weight || before.weightUnit !== after.weightUnit) {
    parts.push(
      `${amountText(before.weight, before.weightUnit)} → ${amountText(after.weight, after.weightUnit)}`,
    );
  }
  if (
    before.caloriesPerUnit !== after.caloriesPerUnit ||
    before.calorieUnit !== after.calorieUnit
  ) {
    parts.push(
      `${before.caloriesPerUnit} cal/${before.calorieUnit} → ${after.caloriesPerUnit} cal/${after.calorieUnit}`,
    );
  }
  if (before.thrownOut !== after.thrownOut) {
    parts.push(after.thrownOut ? "marked thrown out" : "marked eaten");
  }
  if (before.timestamp !== after.timestamp) {
    parts.push(
      before.day === after.day
        ? `time ${timeText(before.timestamp)} → ${timeText(after.timestamp)}`
        : `moved to ${dayText(after.timestamp)}`,
    );
  }
  if (before.notes !== after.notes) parts.push("notes");
  return parts.join(", ") || "no visible difference";
}

const timeText = (timestamp: string) =>
  DateTime.fromISO(timestamp, { setZone: true }).toFormat("h:mm a");

function weighInDifferences(before: WeighInView, after: WeighInView): string {
  const parts: string[] = [];
  if (before.weight !== after.weight || before.unit !== after.unit) {
    parts.push(`${before.weight} ${before.unit} → ${after.weight} ${after.unit}`);
  }
  if (before.date !== after.date) parts.push(`moved to ${dayText(after.date)}`);
  if (before.notes !== after.notes) parts.push("notes");
  return parts.join(", ") || "no visible difference";
}

type Columns = Record<string, string | number | null>;

const mealColumns = (row: MealEntry): Columns => ({
  timestamp: row.timestamp,
  foodName: row.foodName,
  foodCategory: row.foodCategory,
  caloriesPerGram: row.caloriesPerGram,
  caloriesPerDisplayUnit: row.caloriesPerDisplayUnit,
  weightInGrams: row.weightInGrams,
  displayUnit: row.displayUnit,
  totalCalories: row.totalCalories,
  notes: row.notes,
});

const weighInColumns = (row: WeightEntry): Columns => ({
  timestamp: row.timestamp,
  weightValue: row.weightValue,
  unit: row.unit,
  notes: row.notes,
});

/** The values `row` held in the columns `fields` is about to change. */
const valuesBefore = (row: Columns, fields: Record<string, unknown>): Columns =>
  Object.fromEntries(Object.keys(fields).map((column) => [column, row[column] ?? null]));

// ---------------------------------------------------------------------------
// Undo

/** Undo the calling app's latest change that hasn't been undone. */
export async function undoLastChange(db: Db, who: Who) {
  const undone = await undoLatest(db, who);
  if (!undone) throw new ToolError("There is no change of yours left to undo.");
  return {
    undone: undone.summary,
    madeAt: undone.at,
    rowsRestored: undone.undone,
    // Rows the user (or anyone) changed again afterwards are left as they are.
    rowsSkippedBecauseChangedSince: undone.skipped,
  };
}

// ---------------------------------------------------------------------------
// Renaming a food or a category across meals

export type RenameField = "foodName" | "foodCategory";
export interface Rename {
  field: RenameField;
  from: string;
  to: string;
}

const RENAME_SAMPLE = 5;
/**
 * The most meals one rename changes. Every account's requests run in one Durable
 * Object, one at a time, and a write costs about a millisecond a row there: this keeps
 * a rename to a fraction of a second, so nobody else's sync waits behind it. A bigger
 * rename is several of these in turn, with other requests served in between.
 */
export const RENAME_MAX = 100;

async function renamePlan(db: Db, args: Rename) {
  const from = text(args.from, "from");
  const to = text(args.to, "to");
  if (from === to) throw new ToolError("from and to are the same.");
  const [found, existing] = await Promise.all([
    db.all(app.mealEntries.where({ [args.field]: from }).limit(RENAME_MAX + 1)),
    db.all(app.mealEntries.where({ [args.field]: to }).limit(1)),
  ]);
  const rows = found.slice(0, RENAME_MAX);
  const ids = rows.map((row) => row.id).toSorted();
  const merges = existing.length > 0;
  // What the preview showed (these meals, and whether the new name was in use), so
  // apply can tell neither has changed since.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([args.field, from, to, ids, merges])),
  );
  const token = [...new Uint8Array(digest).slice(0, 12)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return { from, to, rows, ids, merges, more: found.length > RENAME_MAX, token };
}

const label = (field: RenameField) => (field === "foodName" ? "food" : "category");

/** What a rename would change, up to `RENAME_MAX` meals. Changes nothing. */
export async function previewRename(db: Db, args: Rename) {
  const plan = await renamePlan(db, args);
  const days = plan.rows
    .map((row) => CalorieCalculator.getDateOnlyFromIso(row.timestamp))
    .toSorted();
  return {
    field: args.field,
    from: plan.from,
    to: plan.to,
    mealsToChange: plan.ids.length,
    // True when more meals have the old name than one rename changes: after applying
    // this one, preview and apply again until this is false.
    moreMealsRemain: plan.more,
    firstDay: days[0] ?? null,
    lastDay: days.at(-1) ?? null,
    // True means this merges two names: afterwards they are one, and only undo (which
    // knows which meals were renamed) can separate them again.
    newNameAlreadyInUse: plan.merges,
    sample: plan.rows.slice(0, RENAME_SAMPLE).map(mealView),
    token: plan.token,
  };
}

/** Do a rename exactly as previewed. Undone as one change. */
export async function applyRename(db: Db, args: Rename & { token: string }, who: Who) {
  const plan = await renamePlan(db, args);
  if (plan.ids.length === 0)
    throw new ToolError(`No meal has the ${label(args.field)} "${plan.from}".`);
  if (plan.token !== args.token) {
    throw new ToolError("The meals have changed since the preview. Call preview_rename again.");
  }
  const steps: ChangeStep[] = updateSteps(
    "mealEntries",
    plan.ids,
    { [args.field]: plan.from },
    { [args.field]: plan.to },
  );
  await commit(
    db,
    who,
    `Renamed ${label(args.field)} ${plan.from} to ${plan.to} (${plan.ids.length} meals)`,
    (tx) => {
      for (const id of plan.ids) tx.update(app.mealEntries, id, { [args.field]: plan.to });
      return { value: undefined, steps };
    },
  );
  return {
    renamed: plan.ids.length,
    moreMealsRemain: plan.more,
    field: args.field,
    from: plan.from,
    to: plan.to,
  };
}

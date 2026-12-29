import { describe, expect, it } from "vitest";
import { app } from "../../../jazz/jazz.generated";
import {
  jazzUndoDb,
  MAX_IDS_PER_LOG_ROW,
  undoChanges,
  updateSteps,
  type UndoDb,
} from "../connectorChanges";

type Row = Record<string, string | number | null>;

const meal = (over: Row = {}): Row => ({
  timestamp: "2026-11-28T12:00:00.000-08:00",
  foodName: "Oatmeal",
  foodCategory: "Breakfast",
  caloriesPerGram: 3.8,
  caloriesPerDisplayUnit: "g",
  weightInGrams: 80,
  displayUnit: "g",
  totalCalories: 304,
  notes: "",
  ...over,
});

/** A table of meals in memory, recording what an undo did to it. */
function fakeDb(rows: Record<string, Row>) {
  const live = new Map(Object.entries(rows));
  const db: UndoDb = {
    read: async (_table, ids) =>
      new Map(ids.flatMap((id) => (live.has(id) ? [[id, live.get(id)!] as const] : []))),
    update: (_table, id, columns) => void live.set(id, { ...live.get(id)!, ...columns }),
    delete: (_table, id) => void live.delete(id),
    restore: (_table, id, columns) => void live.set(id, columns),
  };
  return { db, live };
}

describe("undoChanges", () => {
  it("deletes a row an add created, if it is still as created", async () => {
    const { db, live } = fakeDb({ a: meal() });
    const result = await undoChanges(db, [
      { kind: "add", table: "mealEntries", ids: ["a"], after: meal() },
    ]);
    expect(result).toEqual({ undone: 1, skipped: 0 });
    expect(live.has("a")).toBe(false);
  });

  it("leaves an added row the user has edited since", async () => {
    const { db, live } = fakeDb({ a: meal({ weightInGrams: 90, totalCalories: 342 }) });
    const result = await undoChanges(db, [
      { kind: "add", table: "mealEntries", ids: ["a"], after: meal() },
    ]);
    expect(result).toEqual({ undone: 0, skipped: 1 });
    expect(live.get("a")?.weightInGrams).toBe(90);
  });

  it("puts back an update's old values, only on rows still holding the new ones", async () => {
    const { db, live } = fakeDb({
      a: meal({ foodCategory: "Snacks" }),
      b: meal({ foodCategory: "Dinner" }), // renamed again by the user
      // c was deleted by the user
    });
    const result = await undoChanges(db, [
      {
        kind: "update",
        table: "mealEntries",
        ids: ["a", "b", "c"],
        before: { foodCategory: "Treats" },
        after: { foodCategory: "Snacks" },
      },
    ]);
    expect(result).toEqual({ undone: 1, skipped: 2 });
    expect(live.get("a")?.foodCategory).toBe("Treats");
    expect(live.get("b")?.foodCategory).toBe("Dinner");
    expect(live.has("c")).toBe(false);
  });

  it("restores a deleted row with its id and values, unless it is back already", async () => {
    const { db, live } = fakeDb({ b: meal({ foodName: "Already back" }) });
    const result = await undoChanges(db, [
      { kind: "delete", table: "mealEntries", ids: ["a"], before: meal() },
      { kind: "delete", table: "mealEntries", ids: ["b"], before: meal() },
    ]);
    expect(result).toEqual({ undone: 1, skipped: 1 });
    expect(live.get("a")).toEqual(meal());
    expect(live.get("b")?.foodName).toBe("Already back");
  });

  it("treats empty notes and no notes as the same", async () => {
    const { db, live } = fakeDb({ a: meal({ notes: null }) });
    await undoChanges(db, [{ kind: "add", table: "mealEntries", ids: ["a"], after: meal() }]);
    expect(live.has("a")).toBe(false);
  });

  it("writes only real columns, whatever the log row holds", async () => {
    const { db, live } = fakeDb({ a: meal({ foodCategory: "Snacks" }) });
    await undoChanges(db, [
      {
        kind: "update",
        table: "mealEntries",
        ids: ["a"],
        before: { foodCategory: "Treats", $createdBy: "someone-else", bogus: 1 },
        after: { foodCategory: "Snacks" },
      },
    ]);
    expect(live.get("a")).toEqual(meal({ foodCategory: "Treats" }));
  });

  it("refuses a log row it doesn't understand, changing nothing", async () => {
    const { db, live } = fakeDb({ a: meal() });
    await expect(
      undoChanges(db, [{ kind: "drop-table", table: "mealEntries", ids: ["a"] }]),
    ).rejects.toThrow("Invalid input");
    await expect(
      undoChanges(db, [{ kind: "delete", table: "profile", ids: ["a"], before: {} }]),
    ).rejects.toThrow("Invalid");
    expect(live.get("a")).toEqual(meal());
  });
});

describe("updateSteps", () => {
  it("splits many rows into steps that each fit a log row", () => {
    const ids = Array.from({ length: MAX_IDS_PER_LOG_ROW * 2 + 1 }, (_, i) => `id-${i}`);
    const steps = updateSteps("mealEntries", ids, { foodName: "a" }, { foodName: "b" });
    expect(steps.map((step) => step.ids.length)).toEqual([
      MAX_IDS_PER_LOG_ROW,
      MAX_IDS_PER_LOG_ROW,
      1,
    ]);
    expect(steps.flatMap((step) => step.ids)).toEqual(ids);
    expect(JSON.stringify([steps[0]]).length).toBeLessThan(32 * 1024);
  });
});

const unused = () => expect.unreachable();

describe("jazzUndoDb", () => {
  it("reads deleted rows too, which Jazz needs to restore them, but reports only live ones", async () => {
    const queries: unknown[] = [];
    const rows = [
      { ...meal(), id: "live", $deletedAt: null },
      { ...meal(), id: "gone", $deletedAt: new Date() },
    ];
    const db = jazzUndoDb(
      {
        all: async (query) => {
          queries.push(query);
          return rows as never;
        },
        update: unused,
        delete: unused,
        restore: unused,
      },
      { mealEntries: app.mealEntries, weightEntries: app.weightEntries },
    );

    expect([...(await db.read("mealEntries", ["live", "gone"])).keys()]).toEqual(["live"]);
    const expected = app.mealEntries
      .where({ id: { in: ["live", "gone"] } })
      .includeDeleted()
      .select("*", "$deletedAt");
    expect(queries).toEqual([expected]);
  });
});

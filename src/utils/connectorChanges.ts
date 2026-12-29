// The log of what connected apps changed (the `connectorChanges` table), and undoing it.
// The Worker writes the log with each change and does every undo (worker/connector),
// for an app's undo tool and for the Undo button in Settings alike.
import type { QueryBuilder } from "jazz-tools";
import { z } from "zod";
import { bodyWeightUnits, calorieUnits, mealWeightUnits } from "../schema";

/** A meal's stored columns. */
const mealColumns = {
  timestamp: z.string(),
  foodName: z.string(),
  foodCategory: z.string(),
  caloriesPerGram: z.number(),
  caloriesPerDisplayUnit: z.enum(calorieUnits).nullable(),
  weightInGrams: z.number(),
  displayUnit: z.enum(mealWeightUnits).nullable(),
  totalCalories: z.number(),
  notes: z.string().nullable(),
};

/** A weigh-in's stored columns. */
const weighInColumns = {
  timestamp: z.string(),
  weightValue: z.number(),
  unit: z.enum(bodyWeightUnits).nullable(),
  notes: z.string().nullable(),
};

/**
 * One step of a change, for one table. `ids` are the rows it touched:
 * - `add`: the row was created with the values in `after`.
 * - `update`: every row had the values in `before` and was given those in `after` (only
 *   the columns that changed).
 * - `delete`: the row, whose values were `before`, was deleted.
 *
 * Unknown columns are dropped on reading, so an undo only ever writes real columns.
 */
const stepShapes = (table: "mealEntries" | "weightEntries", columns: z.ZodRawShape) => {
  const row = z.object(columns);
  const some = row.partial();
  const ids = z.array(z.string()).min(1);
  return [
    z.object({ kind: z.literal("add"), table: z.literal(table), ids, after: row }),
    z.object({
      kind: z.literal("update"),
      table: z.literal(table),
      ids,
      before: some,
      after: some,
    }),
    z.object({ kind: z.literal("delete"), table: z.literal(table), ids, before: row }),
  ] as const;
};

const ChangeStep = z.union([
  ...stepShapes("mealEntries", mealColumns),
  ...stepShapes("weightEntries", weighInColumns),
]);
export const ChangeSteps = z.array(ChangeStep);

type Table = "mealEntries" | "weightEntries";
type Columns = Record<string, string | number | null>;
/** A row as read, which can hold more than its stored columns. */
type Row = Readonly<Record<string, unknown>>;
/** A step as code handles it (the zod types above, without the per-table split). */
export type ChangeStep =
  | { kind: "add"; table: Table; ids: string[]; after: Columns }
  | { kind: "update"; table: Table; ids: string[]; before: Columns; after: Columns }
  | { kind: "delete"; table: Table; ids: string[]; before: Columns };

/**
 * Jazz keeps a value over 32 KB apart from its row, in storage this app doesn't have.
 * An id is 36 characters, so this many per log row stays well under that.
 */
export const MAX_IDS_PER_LOG_ROW = 400;

/**
 * Split one update over many rows into steps that each fit a log row. The log rows
 * share a `group`, and are undone together.
 */
export function updateSteps(
  table: Table,
  ids: string[],
  before: Columns,
  after: Columns,
): ChangeStep[] {
  const out: ChangeStep[] = [];
  for (let i = 0; i < ids.length; i += MAX_IDS_PER_LOG_ROW) {
    out.push({ kind: "update", table, ids: ids.slice(i, i + MAX_IDS_PER_LOG_ROW), before, after });
  }
  return out;
}

/** The reads and writes an undo needs: the Worker's database, the browser's, or a transaction of either. */
export interface UndoDb {
  /** The current columns of those of `ids` that exist, by id. A deleted row doesn't. */
  read(table: Table, ids: string[]): Promise<Map<string, Row>>;
  update(table: Table, id: string, columns: Columns): void;
  delete(table: Table, id: string): void;
  /** Bring a deleted row back, with its id. */
  restore(table: Table, id: string, columns: Columns): void;
}

export interface UndoResult {
  /** Rows put back the way they were. */
  undone: number;
  /** Rows left alone because they were changed again (or removed) after the change. */
  skipped: number;
}

const sameValue = (a: unknown, b: unknown) =>
  // Notes: the app writes "" where a row may hold null; they mean the same.
  (a ?? "") === (b ?? "");

const holds = (row: Row, values: Columns) =>
  Object.entries(values).every(([column, value]) => sameValue(row[column], value));

/**
 * Undo `steps` (the `changes` of one log row, as stored), newest first. A row is only
 * touched if it is still exactly as the change left it: one edited or deleted since is
 * skipped, so an undo never overwrites later work.
 *
 * Throws if `stored` isn't a list of steps this build understands.
 */
export async function undoChanges(db: UndoDb, stored: unknown): Promise<UndoResult> {
  const steps = ChangeSteps.parse(stored) as ChangeStep[];
  const result: UndoResult = { undone: 0, skipped: 0 };
  const settle = (ok: boolean) => {
    if (ok) result.undone += 1;
    else result.skipped += 1;
  };

  for (const step of steps.toReversed()) {
    // One step at a time: a later step's reads must see an earlier one's writes.
    // oxlint-disable-next-line no-await-in-loop
    const rows = await db.read(step.table, step.ids);
    for (const id of step.ids) {
      const row = rows.get(id) ?? null;
      if (step.kind === "add") {
        const untouched = row !== null && holds(row, step.after);
        if (untouched) db.delete(step.table, id);
        settle(untouched);
      } else if (step.kind === "update") {
        const untouched = row !== null && holds(row, step.after);
        if (untouched) db.update(step.table, id, step.before);
        settle(untouched);
      } else {
        const stillGone = row === null;
        if (stillGone) db.restore(step.table, id, step.before);
        settle(stillGone);
      }
    }
  }
  return result;
}

/** The parts of a Jazz database (or one of its transactions) an undo uses. */
interface JazzLike {
  all<T>(query: QueryBuilder<T>): Promise<T[]>;
  update(table: unknown, id: string, data: unknown): unknown;
  delete(table: unknown, id: string): unknown;
  restore(table: unknown, id: string, data: unknown): unknown;
}

type EntryRow = Row & { id: string; $deletedAt: Date | null };

interface EntryQuery {
  includeDeleted(): { select(...columns: ["*", "$deletedAt"]): QueryBuilder<EntryRow> };
}

/** `UndoDb` over a Jazz database or transaction and the app's two entry tables. */
export function jazzUndoDb(
  jazz: JazzLike,
  tables: Record<Table, { where(filter: { id: { in: string[] } }): EntryQuery }>,
): UndoDb {
  return {
    read: async (table, ids) => {
      // Deleted rows are read too, then left out: Jazz only restores a row this client
      // has read.
      const rows = await jazz.all(
        tables[table]
          .where({ id: { in: ids } })
          .includeDeleted()
          .select("*", "$deletedAt"),
      );
      return new Map(rows.filter((row) => row.$deletedAt === null).map((row) => [row.id, row]));
    },
    update: (table, id, columns) => void jazz.update(tables[table], id, columns),
    delete: (table, id) => void jazz.delete(tables[table], id),
    restore: (table, id, columns) => void jazz.restore(tables[table], id, columns),
  };
}

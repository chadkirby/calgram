// Writing through the connector: every change goes in with a row in `connectorChanges`
// saying what it did, in one transaction, so anything an app changes can be undone (by
// the app itself, or by the user in Settings).
import type { Db } from "jazz-tools/backend";
import { ZodError } from "zod";
import { app, type ConnectorChange } from "../../jazz/jazz.generated";
import {
  jazzUndoDb,
  undoChanges,
  type ChangeStep,
  type UndoResult,
} from "../../src/utils/connectorChanges";

/** The connected app making a change. */
export interface Who {
  /** Its name, for the list in Settings. */
  app: string;
  /** Its OAuth client id: an app may undo only its own changes. */
  clientId: string;
}

/** A write waits for the server to accept it, so a tool reports what really happened. */
export const ACCEPTED = { tier: "global", timeoutMs: 15_000 } as const;

/** Log rows older than this are dropped: a change can be undone for this long. */
const KEEP_DAYS = 90;
/** The share of changes that also tidy the log. */
const PRUNE_CHANCE = 0.05;
const MAX_SUMMARY = 200;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Make one change: `write` does it inside a transaction and returns the steps it took,
 * and each step is logged in the same transaction under `group`. Either all of it is
 * accepted or none is. Resolves with what `write` returned alongside its steps.
 */
export async function commit<T>(
  db: Db,
  who: Who,
  summary: string,
  write: (tx: Tx) => { steps: ChangeStep[]; value: T } | Promise<{ steps: ChangeStep[]; value: T }>,
): Promise<T> {
  const group = crypto.randomUUID();
  const at = new Date().toISOString();
  const result = await db.transaction(async (tx) => {
    const { steps, value } = await write(tx);
    for (const step of steps) {
      tx.insert(app.connectorChanges, {
        at,
        app: who.app,
        clientId: who.clientId,
        summary: summary.slice(0, MAX_SUMMARY),
        group,
        changes: [step],
      });
    }
    return value;
  });
  const value = await result.wait(ACCEPTED);
  // Now and then, and waited for: nothing keeps this code running after it answers.
  if (Math.random() < PRUNE_CHANCE) await prune(db);
  return value;
}

/** Drop log rows past `KEEP_DAYS`. Best effort: a later change tries again. */
async function prune(db: Db) {
  try {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
    // Jazz can't ask for "older than" on text, and the log is small.
    const rows = await db.all(app.connectorChanges);
    const old = rows.filter((row) => row.at < cutoff);
    if (old.length === 0) return;
    const result = await db.transaction((tx) => {
      for (const row of old) tx.delete(app.connectorChanges, row.id);
    });
    await result.wait(ACCEPTED);
  } catch (error) {
    console.warn("Pruning the connector's change log failed:", error);
  }
}

const tables = { mealEntries: app.mealEntries, weightEntries: app.weightEntries };

/**
 * Undo the log rows of one change that aren't undone yet. A transaction per log row, as
 * they were written, so no one write is huge; if it stops part-way, the rows left are
 * still marked not undone and the next undo finishes them.
 *
 * A log row is marked undone when any of its rows were put back. One where nothing
 * could be (every row changed since, or this build can't read it) is left to try again
 * later, unless `moveOn`: then it is marked too, so the caller isn't stuck on it.
 */
async function undoRows(db: Db, rows: ConnectorChange[], moveOn: boolean): Promise<UndoResult> {
  const undoneAt = new Date().toISOString();
  const total: UndoResult = { undone: 0, skipped: 0 };
  for (const row of rows) {
    // In turn: each is its own accepted write.
    // oxlint-disable-next-line no-await-in-loop
    const result = await db.transaction(async (tx) => {
      let part: UndoResult;
      try {
        part = await undoChanges(jazzUndoDb(tx, tables), row.changes);
      } catch (error) {
        // Nothing was written: `undoChanges` checks the whole row before it starts.
        if (!(error instanceof ZodError)) throw error;
        console.error("A change log row can't be read:", row.id, error);
        part = { undone: 0, skipped: 0 };
      }
      if (part.undone > 0 || moveOn) tx.update(app.connectorChanges, row.id, { undoneAt });
      return part;
    });
    // oxlint-disable-next-line no-await-in-loop
    const part = await result.wait(ACCEPTED);
    total.undone += part.undone;
    total.skipped += part.skipped;
  }
  return total;
}

/**
 * Undo this app's latest change that hasn't been undone, and mark it so. An undo is not
 * itself logged, so calling this again undoes the change before that. Resolves with
 * null when there is nothing to undo.
 */
export async function undoLatest(
  db: Db,
  who: Who,
): Promise<({ summary: string; at: string } & UndoResult) | null> {
  const mine = await db.all(app.connectorChanges.where({ clientId: who.clientId }));
  const latest = mine
    .filter((row) => row.undoneAt === null)
    .toSorted((a, b) => b.at.localeCompare(a.at))[0];
  if (!latest) return null;
  const rows = mine.filter((row) => row.group === latest.group && row.undoneAt === null);
  // Marked even if nothing could be put back, so the next call reaches the change before.
  return { summary: latest.summary, at: latest.at, ...(await undoRows(db, rows, true)) };
}

/**
 * Undo the change `group`, whichever app made it: what the user's Undo in Settings
 * does. Resolves with null if there is no such change left to undo. A change none of
 * whose rows could be put back stays in the list, to try again.
 */
export async function undoGroup(db: Db, group: string): Promise<UndoResult | null> {
  const rows = (await db.all(app.connectorChanges.where({ group }))).filter(
    (row) => row.undoneAt === null,
  );
  return rows.length === 0 ? null : undoRows(db, rows, false);
}

import type { Db, Jazz } from "jazz-tools/backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../../../jazz/jazz.generated";
import { connectorAccounts } from "../account";

const ACCOUNT = "account-1";

/** `withDb` over a stand-in for Jazz, with every query it was asked. */
function stub(over: { forUser?: () => Promise<Db>; close?: () => Promise<void> } = {}) {
  const queries: unknown[] = [];
  const read = async (query: unknown) => {
    queries.push(query);
    return [];
  };
  const reader = { all: read, one: read };
  const db = {
    ...reader,
    transaction: async (run: (tx: unknown) => unknown) => run(reader),
  } as unknown as Db;
  const forUser = vi.fn<(user: { userId: string }) => Promise<Db>>(
    over.forUser ?? (async () => db),
  );
  const close = vi.fn<(options?: { timeoutMs?: number }) => Promise<void>>(
    over.close ?? (async () => {}),
  );
  const jazz = { createClient: async () => ({ forUser, close }) } as unknown as Jazz;
  return { ...connectorAccounts(() => jazz), forUser, close, queries };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("withDb", () => {
  it("acts as the account's connector identity, and closes without waiting", async () => {
    const { withDb, forUser, close } = stub();
    expect(await withDb(ACCOUNT, async () => "done")).toBe("done");
    expect(forUser).toHaveBeenCalledWith({ userId: `connector-${ACCOUNT}` });
    expect(close).toHaveBeenCalledExactlyOnceWith({ timeoutMs: 0 });
  });

  it("closes when the account can't be opened, and passes the error on", async () => {
    const failure = new Error("no account");
    const { withDb, close } = stub({ forUser: () => Promise.reject(failure) });
    await expect(withDb(ACCOUNT, async () => "done")).rejects.toBe(failure);
    expect(close).toHaveBeenCalledOnce();
  });

  it("closes when the work fails, and passes that error on even if closing fails too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("timed out");
    const { withDb, close } = stub({ close: () => Promise.reject(new Error("close")) });
    await expect(withDb(ACCOUNT, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps the result when closing fails, and logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { withDb } = stub({ close: () => Promise.reject(new Error("close")) });
    expect(await withDb(ACCOUNT, async () => "done")).toBe("done");
    expect(warn).toHaveBeenCalledOnce();
  });

  it("asks only for the account's own rows, in transactions too", async () => {
    const { withDb, queries } = stub();
    const query = app.mealEntries.where({ foodCategory: "Snacks" }).limit(1);
    await withDb(ACCOUNT, async (db) => {
      await db.all(query);
      await db.one(query);
      await db.transaction(async (tx) => {
        await tx.all(query);
        await tx.one(query);
      });
    });
    const own = query.where({ "$createdBy.account": ACCOUNT });
    expect(own).not.toEqual(query);
    expect(queries).toEqual([own, own, own, own]);
  });
});

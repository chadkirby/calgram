// How the connector gets a database as one account, with no browser and no device key.
//
// WORKAROUND, pending garden-co/jazz#5500. A backend can act as one of its own users
// (`client.forUser({ userId })`), but not as a device account it holds no proof for, and
// every account here is a device account. So each connected account gets one backend
// user, its "connector identity", linked to the account as a second identity (the page
// does the linking, see src/lib/connector.ts). `withDb` acts as that user, and
// `authenticate` names it in exactly two places:
//
//   1. For a request object this module made itself (`isLinked`). Nothing a client
//      sends can produce one, so no header, cookie or token names a user.
//   2. On Jazz's two link routes, for a caller that proves a device account. It is named
//      as that account's own connector identity, so nobody can link theirs to another's.
//
// Everywhere else (sync, Jazz's sign-in) the answer is `acceptDeviceAccounts`, as before.
//
// When Jazz can act as a device account by its id, `withDb` does that and the rest of
// this file, the link routes and src/lib/connector.ts's linking go away. Accounts keep
// their extra identity (Jazz has no unlink), which nothing will name any more.
import {
  acceptDeviceAccounts,
  isRequestAuthenticationError,
  type createJazz,
  type Db,
  type Jazz,
  type QueryBuilder,
} from "jazz-tools/backend";

type Authenticate = NonNullable<Parameters<typeof createJazz>[0]["authenticate"]>;

/** Carries the page's device proof on Jazz's link routes. Not `Authorization`: Jazz reads that itself. */
export const DEVICE_PROOF_HEADER = "X-Sammygram-Device-Proof";

const LINK_ROUTE = /^\/jazz\/apps\/[^/]+\/accounts\/backend-link(\/challenge)?$/;

const connectorUserId = (accountId: string) => `connector-${accountId}`;
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/** A request with a device proof as its bearer, the way `jazz.sessionFor` reads one. */
const withDeviceProof = (url: string, proof: string) =>
  new Request(url, { method: "POST", headers: { Authorization: `Bearer ${proof}` } });

type Reader = Pick<Db, "all" | "one">;

/**
 * `db` (or a transaction of it) with every `all` and `one` asking only for rows
 * `accountId` created, which are the ones the app's permissions let it read. Jazz (as of
 * 2.0.0-beta.11) has the core answer a backend client's read for everyone's rows and
 * checks the permissions afterwards, here. Without the filter, a `limit` is used up by
 * other accounts' rows before they are dropped, and each new client downloads every
 * account's.
 */
function readingOnly<T extends Reader>(accountId: string, db: T): T {
  // Every query builder has `where`; the type `all` and `one` take leaves it out.
  const own = <Row>(query: QueryBuilder<Row>) =>
    (
      query as QueryBuilder<Row> & {
        where(filter: { "$createdBy.account": string }): QueryBuilder<Row>;
      }
    ).where({ "$createdBy.account": accountId });
  const all: Db["all"] = (query, options) => db.all(own(query), options);
  const one: Db["one"] = (query, options) => db.one(own(query), options);
  return new Proxy(db, {
    get(target, key) {
      if (key === "all") return all;
      if (key === "one") return one;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "transaction") {
        return (run: (tx: Reader) => unknown) =>
          value.call(target, (tx: Reader) => run(readingOnly(accountId, tx)));
      }
      return value.bind(target);
    },
  });
}

export interface ConnectorAccounts {
  /** Pass as `createJazz`'s `authenticate`. */
  authenticate: Authenticate;
  /**
   * Run `use` on the database as `accountId`, under the app's permissions. The database
   * is open only until `use` settles. Throws Jazz's `NoJazzAccountError`
   * (`code: "no_account"`) if the account was never linked.
   */
  withDb<T>(accountId: string, use: (db: Db) => Promise<T>): Promise<T>;
  /**
   * Whether `accountId`'s connector identity opens that account. Throws if Jazz couldn't
   * say (an outage, say): that isn't a "no", which sends the page off to link again.
   */
  isLinked(accountId: string): Promise<boolean>;
}

/**
 * The account whose device proof `request` carries as its bearer, or null if it carries
 * none that holds. Throws if Jazz couldn't check it (an outage, say).
 */
export const provenAccount = async (jazz: Jazz, request: Request): Promise<string | null> => {
  try {
    const session = await jazz.sessionFor(request, { deviceAccounts: true });
    return session?.user ?? null;
  } catch (error) {
    // The proof is invalid, expired or revoked.
    if (isRequestAuthenticationError(error)) return null;
    throw error;
  }
};

/** `jazz` is read late: `createJazz` needs `authenticate` before it exists. */
export function connectorAccounts(jazz: () => Jazz): ConnectorAccounts {
  // Requests made here, and the account each one acts as.
  const acting = new WeakMap<Request, string>();
  const actingAs = (accountId: string) => {
    const request = new Request("https://connector.invalid/");
    acting.set(request, accountId);
    return request;
  };

  return {
    async authenticate(request) {
      const accountId = acting.get(request);
      if (accountId !== undefined) {
        return { userId: connectorUserId(accountId), expiresAt: inSeconds(60) };
      }
      const proof = request.headers.get(DEVICE_PROOF_HEADER);
      if (proof && request.method === "POST" && LINK_ROUTE.test(new URL(request.url).pathname)) {
        // Checked as any device proof is: signature, expiry, audience, not revoked.
        const account = await provenAccount(jazz(), withDeviceProof(request.url, proof));
        if (account) return { userId: connectorUserId(account), expiresAt: inSeconds(120) };
      }
      return acceptDeviceAccounts(request);
    },
    async withDb(accountId, use) {
      // A client per use: in a Worker, one request can't use what another opened.
      const client = await jazz().createClient();
      try {
        const db = await client.forUser({ userId: connectorUserId(accountId) });
        return await use(readingOnly(accountId, db));
      } finally {
        // Every write was already waited for, so don't wait again for one that timed out,
        // and don't let a failure here replace the outcome.
        await client.close({ timeoutMs: 0 }).catch((error: unknown) => {
          console.warn("Closing the connector's database failed:", error);
        });
      }
    },
    async isLinked(accountId) {
      // Null when it was never linked.
      const session = await jazz().sessionFor(actingAs(accountId));
      return session?.user === accountId;
    },
  };
}

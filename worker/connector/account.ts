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
import { acceptDeviceAccounts, type createJazz, type Db, type Jazz } from "jazz-tools/backend";

type Authenticate = NonNullable<Parameters<typeof createJazz>[0]["authenticate"]>;

/** Carries the page's device proof on Jazz's link routes. Not `Authorization`: Jazz reads that itself. */
export const DEVICE_PROOF_HEADER = "X-Sammygram-Device-Proof";

const LINK_ROUTE = /^\/jazz\/apps\/[^/]+\/accounts\/backend-link(\/challenge)?$/;

const connectorUserId = (accountId: string) => `connector-${accountId}`;
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/** A request with a device proof as its bearer, the way `jazz.sessionFor` reads one. */
const withDeviceProof = (url: string, proof: string) =>
  new Request(url, { method: "POST", headers: { Authorization: `Bearer ${proof}` } });

/**
 * `db` with every `all` and `one` asking only for rows `accountId` created, which are
 * the ones the app's permissions let it read. Jazz (as of 2.0.0-beta.11) has the core
 * answer a backend client's read for everyone's rows and checks the permissions
 * afterwards, here. Without the filter, a `limit` is used up by other accounts' rows
 * before they are dropped, and each new client downloads every account's.
 */
function readingOnly(accountId: string, db: Db): Db {
  type Query = { where(filter: { "$createdBy.account": string }): never };
  const own = (query: Query) => query.where({ "$createdBy.account": accountId });
  return new Proxy(db, {
    get(target, key) {
      if (key === "all" || key === "one") {
        return (query: Query, options?: never) => target[key](own(query), options);
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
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
  /** Whether `accountId`'s connector identity opens that account. */
  isLinked(accountId: string): Promise<boolean>;
}

/** The account whose device proof `request` carries as its bearer, or null. */
export const provenAccount = async (jazz: Jazz, request: Request): Promise<string | null> => {
  const session = await jazz.sessionFor(request, { deviceAccounts: true }).catch(() => null);
  return session?.user ?? null;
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
        // Every write was already waited for, so a failure here changes nothing about
        // the outcome, and must not replace it.
        await client.close().catch((error: unknown) => {
          console.warn("Closing the connector's database failed:", error);
        });
      }
    },
    async isLinked(accountId) {
      const session = await jazz()
        .sessionFor(actingAs(accountId))
        .catch(() => null);
      return session?.user === accountId;
    },
  };
}

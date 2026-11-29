// How the connector gets a database as one account, with no browser and no device key.
//
// WORKAROUND, pending garden-co/jazz#5500. jazz-tools 2.0.0-beta.5 has no in-process
// `jazz.forUser(accountId)`: a backend can only act as a user its `authenticate` names
// for a request. So each connected account gets one backend user, its "connector
// identity", linked to the account as a second identity (the page does the linking, see
// src/lib/connector.ts), and `authenticate` names that user in exactly two places:
//
//   1. For a request object this module made itself (`dbFor`, `isLinked`). Nothing a
//      client sends can produce one, so no header, cookie or token names a user.
//   2. On Jazz's two link routes, for a caller that proves a device account. It is named
//      as that account's own connector identity, so nobody can link theirs to another's.
//
// Everywhere else (sync, Jazz's sign-in) the answer is `acceptDeviceAccounts`, as before.
//
// When Jazz ships `forUser`, `dbFor` becomes that one call and the rest of this file,
// the link routes and src/lib/connector.ts's linking go away. Accounts keep their extra
// identity (Jazz has no unlink), which nothing will name any more.
import { acceptDeviceAccounts, type createJazz, type Db, type Jazz } from "jazz-tools/backend";

type Authenticate = NonNullable<Parameters<typeof createJazz>[0]["authenticate"]>;

/** Carries the page's device proof on Jazz's link routes. Not `Authorization`: Jazz reads that itself. */
export const DEVICE_PROOF_HEADER = "X-Sammygram-Device-Proof";

const LINK_ROUTE = /^\/jazz\/apps\/[^/]+\/accounts\/backend-link(\/challenge)?$/;

const connectorUserId = (accountId: string) => `connector-${accountId}`;
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/** A request with a device proof as its bearer, the way `jazz.accountFor` reads one. */
const withDeviceProof = (url: string, proof: string) =>
  new Request(url, { method: "POST", headers: { Authorization: `Bearer ${proof}` } });

export interface ConnectorAccounts {
  /** Pass as `createJazz`'s `authenticate`. */
  authenticate: Authenticate;
  /**
   * The database as `accountId`, under the app's permissions. Throws Jazz's
   * `NoJazzAccountError` (`code: "no_account"`) if the account was never linked.
   */
  dbFor(accountId: string): Promise<Db>;
  /** Whether `accountId`'s connector identity opens that account. */
  isLinked(accountId: string): Promise<boolean>;
}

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
        const account = await jazz()
          .accountFor(withDeviceProof(request.url, proof), { deviceAccounts: true })
          .catch(() => null);
        if (account) return { userId: connectorUserId(account), expiresAt: inSeconds(120) };
      }
      return acceptDeviceAccounts(request);
    },
    dbFor: (accountId) => jazz().forReqUser(actingAs(accountId)),
    isLinked: async (accountId) =>
      (await jazz()
        .accountFor(actingAs(accountId))
        .catch(() => null)) === accountId,
  };
}

// The MCP connector: lets an AI app the user connects read and change their meals and
// weigh-ins. Three parts, all on this Worker's own origin:
//
// - OAuth (workers-oauth-provider): the app registers, the user allows it on the app's
//   /connect page, and it gets tokens. Grants and tokens live in the OAUTH_KV namespace.
// - /api/connector/*: what the /connect page and Settings call. The caller proves its
//   device account, and a grant is recorded for that account id.
// - /mcp: the tools (./mcp.ts), each run as the token's account (./account.ts).
import {
  AuthorizationError,
  CimdFetchError,
  OAuthAuthorizationServer,
  OAuthResourceServer,
  type GrantSummary,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import type { Jazz } from "jazz-tools/backend";
import { provenAccount, type ConnectorAccounts } from "./account";
import { undoGroup } from "./changes";
import { connectorMcp } from "./mcp";

/** What a grant carries, encrypted, to every request made with its tokens. */
interface GrantProps {
  accountId: string;
  /** The app's name, recorded with each change it makes. */
  app: string;
}

/** Stored with a grant in the clear, for the Connected apps list. */
interface GrantMetadata {
  clientName: string;
  /** The domain a published identity proves; absent for a self-registered app. */
  verifiedDomain?: string;
  redirectHost: string;
}

const MCP_PATH = "/mcp";
const AUTHORIZE_PATH = "/connect";
const TOKEN_PATH = "/oauth/token";
const REGISTER_PATH = "/oauth/register";
const API = "/api/connector/";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * The authorization request in `query`, parsed and checked here (its client exists
 * and may use that redirect URI). Never taken from the page as already parsed. Resolves
 * with the answer to send if the request is no good, or if the app's published identity
 * can't be fetched. Throws if it couldn't be checked (an outage, say).
 */
async function authorizationIn(oauth: OAuthHelpers, origin: string, query: unknown) {
  if (typeof query !== "string") return json({ error: "invalid_request" }, 400);
  try {
    const request = await oauth.parseAuthRequest(
      new Request(`${origin}${AUTHORIZE_PATH}?${query.replace(/^\?/, "")}`),
    );
    return { request, consent: await oauth.describeConsent(request) };
  } catch (error) {
    // What the library throws for every fault in the request itself.
    if (error instanceof AuthorizationError) return json({ error: "invalid_request" }, 400);
    if (error instanceof CimdFetchError) return json({ error: "app_unreachable" }, 502);
    throw error;
  }
}

/** Every grant `accountId` has given, a page at a time. */
async function grantsOf(
  oauth: OAuthHelpers,
  accountId: string,
  cursor?: string,
): Promise<GrantSummary[]> {
  const page = await oauth.listUserGrants(accountId, { cursor });
  return page.cursor
    ? [...page.items, ...(await grantsOf(oauth, accountId, page.cursor))]
    : page.items;
}

const isResource = (pathname: string) =>
  pathname === MCP_PATH ||
  pathname.startsWith(`${MCP_PATH}/`) ||
  pathname.startsWith("/.well-known/oauth-protected-resource");
const isAuthorization = (pathname: string) =>
  pathname === TOKEN_PATH ||
  pathname === REGISTER_PATH ||
  pathname === "/.well-known/oauth-authorization-server";

export interface Connector {
  /** Whether `pathname` is one of the connector's routes. */
  handles(pathname: string): boolean;
  fetch(request: Request): Promise<Response>;
}

export function connector(env: Env, jazz: () => Jazz, accounts: ConnectorAccounts): Connector {
  const mcp = connectorMcp(accounts.withDb);

  // The OAuth servers name their own URLs, so there is one pair per origin this Worker
  // is reached at (production, a preview, localhost).
  const servers = new Map<string, ReturnType<typeof serversFor>>();
  function serversFor(origin: string) {
    const resource = origin + MCP_PATH;
    const authorization = new OAuthAuthorizationServer<Env>({
      issuer: origin,
      resources: [resource],
      authorizeEndpoint: origin + AUTHORIZE_PATH,
      tokenEndpoint: origin + TOKEN_PATH,
      // An app is known either by its published identity (its client id is a URL on its
      // own domain, fetched here: Claude does this) or by registering itself.
      clientIdMetadataDocumentEnabled: true,
      clientRegistrationEndpoint: origin + REGISTER_PATH,
    });
    const resourceServer = new OAuthResourceServer<Env, GrantProps>({
      resourceMetadata: {
        resource,
        authorization_servers: [origin],
        resource_name: "Sammygram",
      },
      validateToken: () => (audience, token) => authorization.validateToken(audience, token, env),
      handler: {
        fetch: (request, _env, ctx) =>
          mcp.fetch(request, {
            authInfo: {
              token: ctx.auth.token,
              clientId: ctx.auth.clientId ?? "",
              scopes: ctx.auth.scope,
              expiresAt: ctx.auth.expiresAt,
              extra: { accountId: ctx.props.accountId, app: ctx.props.app },
            },
          }),
      },
    });
    return { authorization, resourceServer, oauth: authorization.getOAuthApi(env) };
  }
  const at = (origin: string) => {
    let pair = servers.get(origin);
    if (!pair) servers.set(origin, (pair = serversFor(origin)));
    return pair;
  };

  async function api(request: Request, url: URL): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { oauth } = at(url.origin);
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const route = url.pathname.slice(API.length);

    if (route === "request") {
      const authorization = await authorizationIn(oauth, url.origin, body.query);
      if (authorization instanceof Response) return authorization;
      const { request: asked, consent } = authorization;
      const deny = new URL(consent.redirectUri);
      deny.searchParams.set("error", "access_denied");
      if (asked.state) deny.searchParams.set("state", asked.state);
      return json({
        clientName: consent.clientName,
        verifiedDomain: consent.clientDomain,
        redirectHost: consent.redirectHost,
        denyUrl: deny.href,
      });
    }

    // Everything else acts on one account: the one whose key the caller proves it holds.
    const accountId = await provenAccount(jazz(), request);
    if (!accountId) return json({ error: "signed_out" }, 401);

    if (route === "approve") {
      const authorization = await authorizationIn(oauth, url.origin, body.query);
      if (authorization instanceof Response) return authorization;
      // Tokens for an account the Worker can't act as would be useless: the page links first.
      if (!(await accounts.isLinked(accountId))) return json({ error: "not_linked" }, 409);
      const { request: asked, consent } = authorization;
      const { redirectTo } = await oauth.completeAuthorization({
        request: asked,
        userId: accountId,
        metadata: {
          clientName: consent.clientName,
          verifiedDomain: consent.clientDomain,
          redirectHost: consent.redirectHost,
        } satisfies GrantMetadata,
        scope: asked.scope,
        props: { accountId, app: consent.clientName } satisfies GrantProps,
      });
      return json({ redirectTo });
    }

    if (route === "connections") {
      const connections = (await grantsOf(oauth, accountId)).map((grant) => {
        const metadata = (grant.metadata ?? {}) as Partial<GrantMetadata>;
        return {
          id: grant.id,
          clientName: metadata.clientName ?? "An app",
          verifiedDomain: metadata.verifiedDomain,
          redirectHost: metadata.redirectHost ?? "",
          connectedAt: grant.createdAt,
        };
      });
      connections.sort((a, b) => b.connectedAt - a.connectedAt);
      return json({ connections });
    }

    if (route === "disconnect") {
      if (typeof body.id !== "string") return json({ error: "invalid_request" }, 400);
      // Scoped to this account's grants: another account's id revokes nothing.
      await oauth.revokeGrant(body.id, accountId);
      return json({ ok: true });
    }

    if (route === "undo") {
      if (typeof body.group !== "string") return json({ error: "invalid_request" }, 400);
      // As this account, so only its own log and rows are in reach. Done here rather
      // than in the browser, whose copy of the rows may not have caught up.
      const { group } = body;
      const result = await accounts
        .withDb(accountId, (db) => undoGroup(db, group))
        .catch((error: unknown) => {
          console.error("Undoing a change failed:", error);
          return undefined;
        });
      if (result === undefined) return json({ error: "undo_failed" }, 500);
      return result ? json(result) : json({ error: "nothing_to_undo" }, 404);
    }

    return new Response(null, { status: 404 });
  }

  return {
    handles: (pathname) =>
      pathname.startsWith(API) || isResource(pathname) || isAuthorization(pathname),
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith(API)) {
        return api(request, url).catch((error: unknown) => {
          console.error("Connector request failed:", url.pathname, error);
          return json({ error: "unavailable" }, 503);
        });
      }
      const { authorization, resourceServer } = at(url.origin);
      // The OAuth library sets `props` and `auth` on the context it is handed, and
      // nothing else: a fresh one per request, as this code runs with no ExecutionContext.
      const ctx = {
        waitUntil() {},
        passThroughOnException() {},
        props: {},
      } as unknown as ExecutionContext;
      return isResource(url.pathname)
        ? resourceServer.fetch(request, env, ctx)
        : authorization.fetch(request, env, ctx);
    },
  };
}

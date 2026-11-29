import { createJazz, durableObjects, acceptDeviceAccounts } from "jazz-tools/backend";
import { jazzWorker, type JazzWorkerEnv } from "jazz-tools/cloudflare";
import { app } from "../jazz.generated";
import permissions from "../jazz.permissions.json" with { type: "json" };

type Env = JazzWorkerEnv;

// Connector spike (tests/connector.mjs): can the Worker act as a user from a
// long-lived bearer token, with no browser? A "grant" is a backend user id that
// gets linked to the browser's device account as a second identity.
//
// Spike shortcuts, not for the real thing: the token is the grant id in the
// clear, and nothing is stored, so any `spike-grant-…` token names a user.
const GRANT_PREFIX = "spike-grant-";
const LINK_HEADER = "X-Spike-Link-Grant";
const LINK_ROUTE = /^\/jazz\/apps\/[^/]+\/accounts\/backend-link(\/challenge)?$/;
const revoked = new Set<string>();

const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/**
 * The grant a request names, and only where it may: the token on the connector's
 * own routes, the consent page's header on Jazz's two link routes. Anywhere else
 * (sync, Jazz's sign-in) a grant names no one, so a token can't open a sync
 * session and go around the tools.
 */
function grantOf(request: Request): { userId: string; expiresAt: number } | null {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/mcp/")) {
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (bearer?.startsWith(GRANT_PREFIX) && !revoked.has(bearer)) {
      return { userId: bearer, expiresAt: inSeconds(3600) };
    }
  }
  if (LINK_ROUTE.test(pathname)) {
    const grant = request.headers.get(LINK_HEADER);
    if (grant?.startsWith(GRANT_PREFIX)) return { userId: grant, expiresAt: inSeconds(120) };
  }
  return null;
}

const worker = jazzWorker((env: Env) => {
  const jazz = createJazz({
    app,
    permissions,
    store: durableObjects({ binding: env.JAZZ }),
    authenticate: (request) => grantOf(request) ?? acceptDeviceAccounts(request),
  });
  return {
    jazz,
    fetch: async (req: Request) => {
      const url = new URL(req.url);
      try {
        if (url.pathname === "/api/health") return Response.json({ ok: true });

        // Consent step 1: the signed-in browser proves its device account
        // (`db.getDeviceAccountProof()` as a bearer) and gets a grant to link.
        if (url.pathname === "/api/grant/start" && req.method === "POST") {
          const account = await jazz.accountFor(req, { deviceAccounts: true });
          if (!account) return new Response("signed_out", { status: 401 });
          const grant = GRANT_PREFIX + crypto.randomUUID();
          return Response.json({ account, grant });
        }
        // A later grant for an account that has one: `linkIdentity` from the
        // first, so Jazz's link route runs once per account. (Spike shortcut:
        // the page names the earlier grant; the real thing would look it up.)
        if (url.pathname === "/api/grant/more" && req.method === "POST") {
          const account = await jazz.accountFor(req, { deviceAccounts: true });
          if (!account) return new Response("signed_out", { status: 401 });
          const { from } = (await req.json()) as { from: string };
          const grant = GRANT_PREFIX + crypto.randomUUID();
          const linked = await jazz.linkIdentity({ from, to: grant });
          if (linked.account !== account) return new Response("not_yours", { status: 403 });
          return Response.json({ account, grant });
        }
        if (url.pathname === "/api/grant/revoke" && req.method === "POST") {
          const { grant } = (await req.json()) as { grant: string };
          revoked.add(grant);
          return Response.json({ ended: await jazz.revokeUser(grant) });
        }

        // What an MCP tool would do: the database as the token's user.
        if (url.pathname === "/api/mcp/list") {
          const db = await jazz.forReqUser(req);
          const rows = await db.all(app.weightEntries);
          return Response.json({ rows });
        }
        if (url.pathname === "/api/mcp/add" && req.method === "POST") {
          const db = await jazz.forReqUser(req);
          const { notes } = (await req.json()) as { notes: string };
          const handle = db.insert(app.weightEntries, {
            timestamp: new Date().toISOString(),
            weightValue: 99,
            unit: "kg",
            notes,
          });
          const row = await handle.wait({ tier: "global" });
          return Response.json({ row });
        }
        if (url.pathname === "/api/mcp/update" && req.method === "POST") {
          const db = await jazz.forReqUser(req);
          const { id, notes } = (await req.json()) as { id: string; notes: string };
          await db.update(app.weightEntries, id, { notes }).wait({ tier: "global" });
          return Response.json({ ok: true });
        }
      } catch (error) {
        const { code, status } = error as { code?: string; status?: number };
        return Response.json(
          { error: String(error).slice(0, 300), code },
          { status: typeof status === "number" ? status : 500 },
        );
      }
      return new Response("not found", { status: 404 });
    },
  };
});

export const { JazzCore, JazzBackend } = worker;
export default worker;

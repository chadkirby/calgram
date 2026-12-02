import { createJazz, durableObjects, type Jazz } from "jazz-tools/backend";
import { jazzWorker } from "jazz-tools/cloudflare";
import { app } from "../jazz/jazz.generated";
import permissions from "../jazz/jazz.permissions.json" with { type: "json" };
import { connector } from "./connector";
import { connectorAccounts } from "./connector/account";

// Jazz 2 sync lives at /jazz, backed by the JazzCore and JazzBackend Durable
// Objects. Their class, binding and Worker names are permanent once data exists.
const worker = jazzWorker(
  (env: Env) => {
    // Every browser is a device account. The connector also acts as an account for the
    // apps its user connected: ./connector/account.ts says exactly when.
    const accounts = connectorAccounts(() => jazz);
    const jazz: Jazz = createJazz({
      app,
      permissions,
      store: durableObjects({ binding: env.JAZZ }),
      authenticate: accounts.authenticate,
      // The Inspector reads every user's rows without permission checks. Off.
      inspect: () => null,
    });
    const mcpConnector = connector(env, () => jazz, accounts);
    return {
      jazz,
      fetch: async (request: Request) => {
        const url = new URL(request.url);

        if (mcpConnector.handles(url.pathname)) return mcpConnector.fetch(request);
        if (url.pathname.startsWith("/api/")) {
          return Response.json({
            name: "Cloudflare",
          });
        }
        return new Response(null, { status: 404 });
      },
    };
  },
  // Large values stay in the core's Durable Object SQLite, where they have always lived.
  { blobs: "sqlite" },
);

export const { JazzCore, JazzBackend } = worker;
export default worker;

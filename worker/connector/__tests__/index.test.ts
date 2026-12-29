import { RequestAuthenticationError, type Jazz } from "jazz-tools/backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connector } from "..";
import { connectorAccounts } from "../account";

// It imports workerd's own modules, and nothing here gets as far as using it.
vi.mock("@cloudflare/workers-oauth-provider", () => ({
  OAuthAuthorizationServer: class {
    getOAuthApi = () => ({});
  },
  OAuthResourceServer: class {},
}));

/** POST to one of the connector's own routes, with `failure` as Jazz's answer to who is asking. */
async function ask(route: string, failure: Error) {
  const jazz = { sessionFor: () => Promise.reject(failure) } as unknown as Jazz;
  const { fetch } = connector(
    {} as Env,
    () => jazz,
    connectorAccounts(() => jazz),
  );
  const response = await fetch(
    new Request(`https://app.test/api/connector/${route}`, { method: "POST", body: "{}" }),
  );
  return { status: response.status, body: await response.json() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the consent API", () => {
  it("tells a caller whose proof is refused that they are signed out", async () => {
    expect(await ask("connections", new RequestAuthenticationError("expired"))).toEqual({
      status: 401,
      body: { error: "signed_out" },
    });
  });

  it("doesn't call an outage signed out", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await ask("connections", new Error("the core is down"))).toEqual({
      status: 503,
      body: { error: "unavailable" },
    });
    expect(log).toHaveBeenCalledOnce();
  });
});

import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { RequestAuthenticationError, type Jazz } from "jazz-tools/backend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connector } from "..";
import { connectorAccounts, DEVICE_PROOF_HEADER } from "../account";

const oauth = vi.hoisted(() => ({
  parseAuthRequest: vi.fn<() => Promise<unknown>>(),
  describeConsent: vi.fn<() => Promise<unknown>>(),
}));

// The real one imports workerd's own modules.
vi.mock("@cloudflare/workers-oauth-provider", () => ({
  AuthorizationError: class extends Error {},
  CimdFetchError: class extends Error {},
  OAuthAuthorizationServer: class {
    getOAuthApi = () => oauth;
  },
  OAuthResourceServer: class {},
}));

const outage = new Error("it's down");
const unavailable = { status: 503, body: { error: "unavailable" } };
const sessionFor = vi.fn<Jazz["sessionFor"]>();
const jazz = { sessionFor } as unknown as Jazz;

/** POST to one of the connector's own routes. */
async function ask(route: string, body: unknown = { query: "?client_id=app" }) {
  const { fetch } = connector(
    {} as Env,
    () => jazz,
    connectorAccounts(() => jazz),
  );
  const response = await fetch(
    new Request(`https://app.test/api/connector/${route}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
}

const signedIn = { user: "account-1" } as Awaited<ReturnType<Jazz["sessionFor"]>>;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  sessionFor.mockReset().mockResolvedValue(signedIn);
  oauth.parseAuthRequest.mockReset().mockResolvedValue({});
  oauth.describeConsent.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the consent API", () => {
  it("tells a caller whose proof is refused that they are signed out", async () => {
    sessionFor.mockRejectedValue(new RequestAuthenticationError("expired"));
    expect(await ask("connections")).toEqual({ status: 401, body: { error: "signed_out" } });
  });

  it("doesn't call an outage signed out", async () => {
    sessionFor.mockRejectedValue(outage);
    expect(await ask("connections")).toEqual(unavailable);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("says not_linked only when Jazz says so", async () => {
    sessionFor.mockResolvedValueOnce(signedIn).mockResolvedValueOnce(null);
    expect(await ask("approve")).toEqual({ status: 409, body: { error: "not_linked" } });
    sessionFor.mockResolvedValueOnce(signedIn).mockRejectedValueOnce(outage);
    expect(await ask("approve")).toEqual(unavailable);
  });

  it.each(["request", "approve"])("%s calls only a faulty link invalid", async (route) => {
    const invalid = { status: 400, body: { error: "invalid_request" } };
    expect(await ask(route, {})).toEqual(invalid);
    expect(await ask(route, null)).toEqual(invalid);
    oauth.parseAuthRequest.mockRejectedValueOnce(
      new AuthorizationError("invalid_request", { description: "Invalid client_id" }),
    );
    expect(await ask(route)).toEqual(invalid);

    oauth.parseAuthRequest.mockRejectedValueOnce(new CimdFetchError("https://app.example", ""));
    expect(await ask(route)).toEqual({ status: 502, body: { error: "app_unreachable" } });

    oauth.parseAuthRequest.mockRejectedValueOnce(outage);
    expect(await ask(route)).toEqual(unavailable);
    oauth.describeConsent.mockRejectedValueOnce(outage);
    expect(await ask(route)).toEqual(unavailable);
  });

  it("doesn't let a link request through as someone else's when the proof can't be checked", async () => {
    sessionFor.mockRejectedValue(outage);
    const request = new Request("https://app.test/jazz/apps/a/accounts/backend-link", {
      method: "POST",
      headers: { [DEVICE_PROOF_HEADER]: "proof" },
    });
    await expect(connectorAccounts(() => jazz).authenticate(request)).rejects.toBe(outage);
  });
});

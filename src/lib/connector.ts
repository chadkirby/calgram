// The browser's side of the MCP connector: approving a connection (the consent page),
// listing connected apps and disconnecting them (Settings). The Worker's side is
// worker/connector.
// Jazz's own signer, which it doesn't export: reached through an alias in vite.config.ts.
import { signLinkChallenge } from "jazz-tools-internal/sign-in";
import type { ConnectorChange } from "../../jazz/jazz.generated";
import type { UndoResult } from "../utils/connectorChanges";
import { getJazzSession } from "./jazz";

/** Must match worker/connector/account.ts. */
const DEVICE_PROOF_HEADER = "X-Sammygram-Device-Proof";

export interface ConnectionRequest {
  /** The name the app gave. Anyone can give any name: `verifiedDomain` is what's proven. */
  clientName: string;
  /** The domain the app proved it controls, when it has a published identity. */
  verifiedDomain?: string;
  /** Where the app is sent after Allow or Cancel: what actually identifies it. */
  redirectHost: string;
  /** Where to send the browser if the user says no. */
  denyUrl: string;
}

export interface Connection {
  id: string;
  clientName: string;
  verifiedDomain?: string;
  redirectHost: string;
  /** Unix seconds. */
  connectedAt: number;
}

export class ConnectorError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, status?: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** A short-lived proof that this browser holds the signed-in account's key. */
function deviceProof(): string {
  const proof = getJazzSession().db.getDeviceAccountProof();
  // Null for under 30 seconds while the session renews its proof.
  if (!proof) throw new ConnectorError("no_device_proof");
  return proof;
}

async function api<T>(path: string, init: { signedIn?: boolean; body?: unknown }): Promise<T> {
  const response = await fetch(`/api/connector/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(init.signedIn ? { Authorization: `Bearer ${deviceProof()}` } : {}),
    },
    body: JSON.stringify(init.body ?? {}),
  });
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !answer) {
    throw new ConnectorError(answer?.error ?? "request_failed", response.status);
  }
  return answer;
}

/** What the consent page shows for the authorization request in `query` (the page's own query string). */
export const describeConnectionRequest = (query: string) =>
  api<ConnectionRequest>("request", { body: { query } });

/**
 * Allow the connection in `query`. Resolves with the URL to send the browser to, back
 * at the app that asked.
 */
export async function approveConnection(query: string): Promise<string> {
  const approve = () =>
    api<{ redirectTo: string }>("approve", { signedIn: true, body: { query } }).then(
      (a) => a.redirectTo,
    );
  try {
    return await approve();
  } catch (error) {
    // This account's first connection: give it its connector identity, then approve.
    if (!(error instanceof ConnectorError) || error.code !== "not_linked") throw error;
    await linkConnectorIdentity();
    return approve();
  }
}

export const listConnections = () =>
  api<{ connections: Connection[] }>("connections", { signedIn: true }).then((a) => a.connections);

export const disconnect = (id: string) =>
  api<{ ok: true }>("disconnect", { signedIn: true, body: { id } }).then(() => undefined);

/**
 * Link this account's connector identity: the backend user the Worker acts as for this
 * account's connected apps (worker/connector/account.ts explains why one is needed).
 *
 * WORKAROUND, pending garden-co/jazz#5500. This calls Jazz's link routes directly and
 * signs their challenge with the device key, because the supported call,
 * `session.linkDeviceAccount()`, is for guest sign-up: it also switches this browser's
 * session to the linked user, which would sign the browser out. Done this way, the
 * session stays a device account and its key and passkey keep working.
 */
async function linkConnectorIdentity(): Promise<void> {
  const session = getJazzSession();
  const proof = deviceProof();
  // The namespace the account was founded in: the Jazz app's id.
  const audience = (
    JSON.parse(atob(proof.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { aud: string }
  ).aud;
  const route = `/jazz/apps/${encodeURIComponent(audience)}/accounts/backend-link`;
  const post = async (url: string, body?: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        [DEVICE_PROOF_HEADER]: proof,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new ConnectorError("link_failed", response.status);
    return (await response.json()) as { challenge?: string; account?: string };
  };

  const { challenge } = await post(`${route}/challenge`);
  if (!challenge) throw new ConnectorError("link_failed");
  const linked = await post(route, {
    challenge,
    // With the kind of key the device proof was made with: post-quantum once the account
    // has published one, which Jazz may then require.
    proof: signLinkChallenge(session.exportDeviceKey(), challenge, proof),
    audience,
  });
  if (linked.account !== session.getSnapshot().user?.accountId) {
    throw new ConnectorError("link_failed");
  }
}

/** One thing a connected app did, as Settings lists it: the log rows sharing a group. */
export interface AppChange {
  group: string;
  summary: string;
  app: string;
  /** ISO instant. */
  at: string;
  undone: boolean;
  rows: ConnectorChange[];
}

/** The log's rows as changes, newest first. */
export function appChanges(rows: readonly ConnectorChange[]): AppChange[] {
  const groups = new Map<string, AppChange>();
  for (const row of rows) {
    const change = groups.get(row.group);
    if (change) {
      change.rows.push(row);
      change.undone &&= row.undoneAt !== null;
    } else {
      groups.set(row.group, {
        group: row.group,
        summary: row.summary,
        app: row.app,
        at: row.at,
        undone: row.undoneAt !== null,
        rows: [row],
      });
    }
  }
  return [...groups.values()].toSorted((a, b) => b.at.localeCompare(a.at));
}

/**
 * Undo a connected app's change, and mark it undone. The Worker does it, on the server's
 * copy of the rows; this browser's own copy may not have caught up with the app's
 * change yet. Rows changed again since are left alone and counted.
 */
export const undoAppChange = (change: AppChange) =>
  api<UndoResult>("undo", { signedIn: true, body: { group: change.group } });

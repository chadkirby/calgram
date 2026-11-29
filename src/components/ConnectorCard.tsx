import { useEffect, useMemo, useState } from "react";
import { useAll } from "jazz-tools/react";
import { DateTime } from "luxon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  appChanges,
  disconnect,
  listConnections,
  undoAppChange,
  type AppChange,
  type Connection,
} from "@/lib/connector";
import { app } from "../../jazz/jazz.generated";

/** How many of the latest changes Settings lists. */
const CHANGES_SHOWN = 10;

/** The address an AI app is given to connect to Sammygram. */
const connectorUrl = () => `${window.location.origin}/mcp`;

/** Settings: the connector's address, and the apps connected to this account. */
export function ConnectorCard() {
  const [connections, setConnections] = useState<Connection[] | "error">();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [disconnectFailed, setDisconnectFailed] = useState(false);
  // Live: a change an app makes while Settings is open appears at once.
  const { data: log } = useAll(app.connectorChanges);
  const changes = useMemo(() => appChanges(log ?? []).slice(0, CHANGES_SHOWN), [log]);
  const [undoNote, setUndoNote] = useState<{ group: string; text: string }>();

  const [undoing, setUndoing] = useState<string>();

  const undo = async (change: AppChange) => {
    setUndoing(change.group);
    try {
      const { undone, skipped } = await undoAppChange(change);
      setUndoNote(
        undone === 0
          ? {
              group: change.group,
              text: "Nothing to undo: everything it touched has been changed again since.",
            }
          : skipped > 0
            ? {
                group: change.group,
                text: `${skipped} ${skipped === 1 ? "entry was" : "entries were"} changed again afterwards and left as ${skipped === 1 ? "it is" : "they are"}.`,
              }
            : undefined,
      );
    } catch (error) {
      console.error("Undoing a connected app's change failed:", error);
      setUndoNote({ group: change.group, text: "Couldn't undo that. Please try again." });
    } finally {
      setUndoing(undefined);
    }
  };

  useEffect(() => {
    let live = true;
    listConnections().then(
      (list) => live && setConnections(list),
      (error: unknown) => {
        console.error("Listing connected apps failed:", error);
        if (live) setConnections("error");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(connectorUrl());
      setCopied(true);
    } catch (error) {
      // The address is on screen to select by hand.
      console.warn("Copying the address failed:", error);
    }
  };

  const remove = async (id: string) => {
    setBusy(id);
    setDisconnectFailed(false);
    try {
      await disconnect(id);
      setConnections((list) => (Array.isArray(list) ? list.filter((c) => c.id !== id) : list));
    } catch (error) {
      console.error("Disconnecting failed:", error);
      setDisconnectFailed(true);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect your AI</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Sammygram is an MCP server. Add this address to Claude or another AI app, allow it, and
          ask it to log or look up your meals and weigh-ins.
        </p>
        <div className="flex items-center gap-2 rounded-md bg-stone-100 py-1 pl-3 pr-1">
          <code className="flex-1 min-w-0 truncate text-xs sm:text-sm">{connectorUrl()}</code>
          <Button variant="ghost" size="sm" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>

        {connections === "error" && (
          <p role="alert" className="text-sm text-destructive">
            Couldn't load your connected apps. Close Settings and try again.
          </p>
        )}
        {Array.isArray(connections) && connections.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">Connected apps</h3>
            <ul className="divide-y">
              {connections.map((connection) => (
                <li key={connection.id} className="flex items-center gap-2 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{connection.clientName}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {connection.verifiedDomain ?? connection.redirectHost} · connected{" "}
                      {DateTime.fromSeconds(connection.connectedAt).toRelative()}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy === connection.id}
                    onClick={() => void remove(connection.id)}
                  >
                    Disconnect
                  </Button>
                </li>
              ))}
            </ul>
            {disconnectFailed && (
              <p role="alert" className="text-sm text-destructive">
                Couldn't disconnect. Please try again.
              </p>
            )}
          </div>
        )}
        {changes.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">Recent changes by connected apps</h3>
            <ul className="divide-y">
              {changes.map((change) => (
                <li key={change.group} className="py-2">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm truncate">{change.summary}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {change.app} · {DateTime.fromISO(change.at).toRelative()}
                      </p>
                    </div>
                    {change.undone ? (
                      <span className="text-xs text-muted-foreground px-3">Undone</span>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={undoing !== undefined}
                        onClick={() => void undo(change)}
                      >
                        Undo
                      </Button>
                    )}
                  </div>
                  {undoNote?.group === change.group && (
                    <output className="block text-xs text-muted-foreground">{undoNote.text}</output>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

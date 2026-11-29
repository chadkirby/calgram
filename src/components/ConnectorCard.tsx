import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAll } from "jazz-tools/react";
import { DateTime } from "luxon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { disconnect, listConnections, type Connection } from "@/lib/connector";
import { app } from "../../jazz/jazz.generated";

/** The address an AI app is given to connect to Sammygram. */
const connectorUrl = () => `${window.location.origin}/mcp`;

/**
 * Settings: the connector's address, and the apps connected to this account. What those
 * apps changed is on its own page (ChangesPage); `onNavigate` runs when the link to it
 * is followed, to close Settings.
 */
export function ConnectorCard({ onNavigate }: { onNavigate: () => void }) {
  const [connections, setConnections] = useState<Connection[] | "error">();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [disconnectFailed, setDisconnectFailed] = useState(false);
  // Live, so the link appears as soon as an app has changed something.
  const { data: log } = useAll(app.connectorChanges.limit(1));
  const hasChanges = (log?.length ?? 0) > 0;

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
    // min-w-0: without it the long address sets the card's width, wider than Settings.
    <Card className="min-w-0">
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
        {hasChanges && (
          <p className="text-sm">
            <Link to="/changes" className="underline underline-offset-4" onClick={onNavigate}>
              See what connected apps have changed
            </Link>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

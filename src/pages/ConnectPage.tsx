import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  approveConnection,
  ConnectorError,
  describeConnectionRequest,
  type ConnectionRequest,
} from "@/lib/connector";

/**
 * The consent page an AI app sends the user to (the connector's OAuth authorize
 * endpoint). It sits behind the signed-in gate, which brings a signed-out visitor back
 * here, query string and all, once they have signed in.
 */
export function ConnectPage() {
  const { search } = useLocation();
  // A different request starts afresh, never under the last one's app name.
  return <ConnectionConsent key={search} search={search} />;
}

/** What went wrong reading the request, by the error's code: anything else is an outage. */
const problems: Record<string, { title: string; text: string }> = {
  invalid_request: {
    title: "This connection link isn't valid",
    text: "It may have expired. Start again from the app you want to connect.",
  },
  app_unreachable: {
    title: "Couldn't open this connection link",
    text: "Sammygram couldn't check who this app is. Reload this page, or start again from the app you want to connect.",
  },
};
const outage = {
  title: "Couldn't open this connection link",
  text: "Sammygram couldn't be reached. Check your internet connection and reload this page.",
};

function ConnectionConsent({ search }: { search: string }) {
  const navigate = useNavigate();
  const [request, setRequest] = useState<ConnectionRequest>();
  const [problem, setProblem] = useState<{ title: string; text: string }>();
  const [allowing, setAllowing] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    describeConnectionRequest(search).then(
      (described) => live && setRequest(described),
      (error: unknown) => {
        if (!live) return;
        console.error("Reading the connection link failed:", error);
        setProblem((error instanceof ConnectorError && problems[error.code]) || outage);
      },
    );
    return () => {
      live = false;
    };
  }, [search]);

  if (problem) {
    return (
      <Card className="max-w-md mx-auto mt-6">
        <CardHeader>
          <CardTitle>{problem.title}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{problem.text}</p>
          <Button variant="outline" onClick={() => navigate("/")}>
            Back to Sammygram
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (request === undefined) return null;

  const allow = async () => {
    setAllowing(true);
    setFailed(false);
    try {
      window.location.assign(await approveConnection(search));
    } catch (error) {
      console.error("Connecting failed:", error);
      setFailed(true);
      setAllowing(false);
    }
  };

  return (
    <Card className="max-w-md mx-auto mt-6">
      <CardHeader>
        <CardTitle>Connect {request.clientName} to Sammygram?</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm">
          It will be able to read, add, change and delete your meals and weigh-ins.
        </p>
        <p className="text-sm text-muted-foreground">
          {request.verifiedDomain ? (
            <>
              This app is verified as{" "}
              <span className="font-medium break-all">{request.verifiedDomain}</span>.
            </>
          ) : (
            <>
              Sammygram can't verify who this app is. You'll be sent to{" "}
              <span className="font-medium break-all">{request.redirectHost}</span>: only allow this
              if you started connecting from an app you trust.
            </>
          )}{" "}
          You can disconnect it in Settings at any time.
        </p>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            Couldn't connect. Please try again.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={allowing}
            onClick={() => window.location.assign(request.denyUrl)}
          >
            Cancel
          </Button>
          <Button onClick={() => void allow()} disabled={allowing}>
            Allow
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

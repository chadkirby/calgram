import { useMemo, useState } from "react";
import { useAll } from "jazz-tools/react";
import { ChevronLeft } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { DateTime } from "luxon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { appChanges, undoAppChange, type AppChange } from "@/lib/connector";
import { app } from "../../jazz/jazz.generated";

/**
 * Everything connected apps have changed in this account (the connector's change log),
 * newest first, each with Undo. Changes are kept for 90 days.
 */
export function ChangesPage() {
  // Live: a change an app makes while this page is open appears at once.
  const { data: log } = useAll(app.connectorChanges);
  const changes = useMemo(() => (log ? appChanges(log) : undefined), [log]);
  const [note, setNote] = useState<{ group: string; text: string }>();
  const [undoing, setUndoing] = useState<string>();
  const navigate = useNavigate();
  // "default" is a page opened directly (a link, a reload), with nowhere in the app to
  // go back to. The app runs from the home screen, where there is no browser Back.
  const cameFromApp = useLocation().key !== "default";
  const back = () => (cameFromApp ? navigate(-1) : navigate("/daily"));

  const undo = async (change: AppChange) => {
    setUndoing(change.group);
    try {
      const { undone, skipped } = await undoAppChange(change);
      setNote(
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
      setNote({ group: change.group, text: "Couldn't undo that. Please try again." });
    } finally {
      setUndoing(undefined);
    }
  };

  if (changes === undefined) return null;

  return (
    <Card className="max-w-2xl mx-auto mt-2 sm:mt-4">
      <CardHeader>
        <Button variant="ghost" size="sm" className="-ml-2 w-fit" onClick={back}>
          <ChevronLeft className="h-4 w-4" />
          Back
        </Button>
        <CardTitle>Changes by connected apps</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          What the AI apps you connected have added, changed or deleted in the last 90 days. Undo
          puts an entry back the way it was, unless it has been changed again since.
        </p>
        {changes.length === 0 ? (
          <p className="text-sm">No connected app has changed anything.</p>
        ) : (
          <ul className="divide-y">
            {changes.map((change) => (
              <li key={change.group} className="py-2">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm break-words">{change.summary}</p>
                    <p className="text-xs text-muted-foreground">
                      {change.app} · {DateTime.fromISO(change.at).toRelative()}
                    </p>
                  </div>
                  {change.undone ? (
                    <span className="text-xs text-muted-foreground px-3 py-2">Undone</span>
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
                {note?.group === change.group && (
                  <output className="block text-xs text-muted-foreground">{note.text}</output>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

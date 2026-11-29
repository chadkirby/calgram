import { HistoryIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { useAll } from "jazz-tools/react";
import { app } from "../../jazz/jazz.generated";

/**
 * The header's way to the changes page: shown once a connected app has changed
 * something, so an account with no connected apps never sees it. Sized and styled as
 * the Settings button beside it.
 */
export function ChangesLink() {
  const { data } = useAll(app.connectorChanges.limit(1));
  if (!data?.length) return null;
  return (
    <Link
      to="/changes"
      className="bg-stone-100 py-1 px-2 sm:py-1.5 sm:px-3 text-xs sm:text-sm rounded-md touch-manipulation flex items-center gap-1 sm:gap-2"
      title="Changes by connected apps"
      aria-label="Changes by connected apps"
    >
      <HistoryIcon className="w-3 h-3 sm:w-4 sm:h-4" />
    </Link>
  );
}

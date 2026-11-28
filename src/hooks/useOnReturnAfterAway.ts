import { useEffect, useEffectEvent } from "react";

/** How long the page must be out of sight before coming back counts as a fresh launch. */
export const AWAY_THRESHOLD_MS = 5 * 60 * 1000;

/**
 * Calls `onReturn` when the page comes back into view after being away long enough to
 * count as a fresh launch: hidden for `AWAY_THRESHOLD_MS` or more, or across midnight.
 *
 * A web app saved to the iPhone home screen is usually resumed from memory when its icon
 * is tapped, not reloaded, so state set up on mount (like "show today") would otherwise
 * be whatever it was when the app was last put away.
 */
export function useOnReturnAfterAway(onReturn: () => void) {
  const fireReturn = useEffectEvent(onReturn);

  useEffect(() => {
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;

    const handleReturn = () => {
      if (hiddenAt === null) return;
      const away = Date.now() - hiddenAt;
      const crossedMidnight = new Date(hiddenAt).toDateString() !== new Date().toDateString();
      hiddenAt = null;
      if (away >= AWAY_THRESHOLD_MS || crossedMidnight) fireReturn();
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt ??= Date.now();
      } else {
        handleReturn();
      }
    };

    // A page restored from the back-forward cache fires `pageshow` rather than a
    // visibility change; `pagehide` marks when it left.
    const handlePageHide = () => {
      hiddenAt ??= Date.now();
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) handleReturn();
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);
}

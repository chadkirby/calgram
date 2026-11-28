import { useEffect, useRef, useState } from "react";

/**
 * `value`, passed on at most once per `intervalMs`. A change after a quiet spell
 * shows at once; a burst of changes (an import, a big sync) shows its first change
 * and then its latest value at the end of each interval, so the page redraws a few
 * times a second instead of once per change.
 */
export function useCoalesced<T>(value: T, intervalMs: number): T {
  const [shown, setShown] = useState(value);
  const shownAt = useRef(Number.NEGATIVE_INFINITY);

  useEffect(() => {
    if (Object.is(value, shown)) return;
    const show = () => {
      shownAt.current = performance.now();
      setShown(value);
    };
    const wait = shownAt.current + intervalMs - performance.now();
    if (wait <= 0) {
      show();
      return;
    }
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [value, shown, intervalMs]);

  return shown;
}

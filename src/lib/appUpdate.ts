/**
 * Keeps the installed app on the deployed build.
 *
 * The service worker (vite-plugins/sw.js) serves the app from a cache, and a new
 * build installs in the background and waits. A home-screen app or a Safari tab is
 * suspended rather than closed, so without help it would wait forever, and the old
 * page fails once it needs a file the deploy removed (the Classic migration's chunk,
 * which isn't cached).
 *
 * So the page switches to a waiting build, by asking it to take over and reloading
 * once it has, when:
 * - the app opens or comes back to the screen, and a new build is waiting or finishes
 *   installing within a few seconds (before anyone is mid-task);
 * - a file fails to load (`vite:preloadError`): the build it belongs to is gone.
 */

/** How long after opening or returning to the app a new build still takes over. */
export const FRESH_MS = 10_000;

/** sessionStorage: when this tab last reloaded for a missing file, so it can't loop. */
export const RELOADED_AT_KEY = "sammygram-reloaded-for-missing-file";

/** Don't reload for a missing file again within this long: it's a real network failure. */
const RELOAD_COOLDOWN_MS = 60_000;

let shownAt = Date.now();
let reloading = false;

function reload() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

function takeOver(worker: ServiceWorker | null | undefined) {
  // ServiceWorker.postMessage has no target origin: the worker is this origin's own.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  worker?.postMessage("skip-waiting");
}

const STATES: ServiceWorkerState[] = ["installing", "installed", "activating", "activated"];

/** Run `then` once `worker` has reached `state` (now or later); never if it fails. */
function whenReached(
  worker: ServiceWorker | null | undefined,
  state: "installed" | "activated",
  then: () => void,
) {
  if (!worker) return;
  const check = () => {
    const done = worker.state === "redundant";
    const reached = STATES.indexOf(worker.state) >= STATES.indexOf(state);
    if (!done && !reached) return;
    worker.removeEventListener("statechange", check);
    if (reached) then();
  };
  worker.addEventListener("statechange", check);
  check();
}

function onShown(registration: ServiceWorkerRegistration) {
  shownAt = Date.now();
  takeOver(registration.waiting);
  const fresh = () => Date.now() - shownAt < FRESH_MS;
  registration
    .update()
    // It may have finished installing while update() was in flight.
    .then(() => {
      const next = registration.installing ?? registration.waiting;
      whenReached(next, "installed", () => {
        if (fresh()) takeOver(next);
      });
    })
    .catch(() => {}); // offline: keep the build we have
}

/** Reload, unless this tab already did for a missing file a minute ago. */
function reloadOnce() {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY));
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    return; // without the record a reload could loop: stay on the error
  }
  reload();
}

/** A file failed to load: switch to the new build, or reload once if there isn't one. */
async function onMissingFile() {
  // getRegistration(), not register()'s result: this can fire before the page's `load`,
  // and a returning visitor's registration already exists.
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (!registration) return reloadOnce();
  if (!registration.waiting) {
    try {
      await registration.update();
    } catch {
      return; // offline: nothing newer to fetch
    }
  }
  const next = registration.waiting ?? registration.installing;
  if (!next) return reloadOnce();
  whenReached(next, "installed", () => {
    takeOver(next);
    // A tab the old build doesn't control (a first visit, a hard reload) gets no
    // controllerchange, so reload it once the new build is serving.
    if (!navigator.serviceWorker.controller) whenReached(next, "activated", reloadOnce);
  });
}

/** Production only: in dev, a service worker would keep serving a stale build. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  // The new build took over this tab: load it. Not on a first install, which has no
  // earlier controller and never takes over (no clients.claim).
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) reload();
  });

  window.addEventListener("vite:preloadError", () => void onMissingFile());

  // Main.tsx calls this while its module runs, which is always before `load`.
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        onShown(registration);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") onShown(registration);
        });
        // A page restored from the back-forward cache fires `pageshow` rather than a
        // visibility change (as in src/hooks/useOnReturnAfterAway.ts).
        window.addEventListener("pageshow", (event) => {
          if (event.persisted) onShown(registration);
        });
      })
      .catch((error: unknown) => console.warn("Service worker registration failed:", error));
  });
}

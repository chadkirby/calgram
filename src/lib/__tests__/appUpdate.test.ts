import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

/** A service worker whose state the test moves along. */
class FakeWorker extends EventTarget {
  state: ServiceWorkerState;
  postMessage = vi.fn<(message: unknown) => void>((message) => {
    if (message === "skip-waiting") this.onSkipWaiting?.();
  });
  onSkipWaiting?: () => void;
  constructor(state: ServiceWorkerState) {
    super();
    this.state = state;
  }
  moveTo(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  listeners = 0;
  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    if (args[0] === "statechange") this.listeners++;
    super.addEventListener(...args);
  }
  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    if (args[0] === "statechange") this.listeners--;
    super.removeEventListener(...args);
  }
}

type Registration = {
  installing: FakeWorker | null;
  waiting: FakeWorker | null;
  update: Mock<() => Promise<void>>;
};

let container: EventTarget & {
  controller: FakeWorker | null;
  register: Mock<() => Promise<Registration>>;
  getRegistration: Mock<() => Promise<Registration | undefined>>;
};
let registration: Registration;
let reload: Mock<() => void>;

const flush = () => vi.advanceTimersByTimeAsync(0);

/** Page listeners the module added, removed again before the next "page" starts. */
let added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
function removeAdded() {
  for (const [target, type, listener] of added) target.removeEventListener(type, listener);
  added = [];
}
for (const target of [window, document]) {
  const add = target.addEventListener.bind(target);
  target.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return;
    added.push([target, type, listener]);
    add(type, listener, options);
  };
}

/** Load a fresh copy of the module (it keeps per-page state) and start it, as a new page. */
async function start() {
  removeAdded();
  vi.resetModules();
  const { registerServiceWorker } = await import("../appUpdate.ts");
  registerServiceWorker();
}

const load = async () => {
  window.dispatchEvent(new Event("load"));
  await flush();
};

const missingFile = async () => {
  window.dispatchEvent(new Event("vite:preloadError"));
  await flush();
};

/** The old build takes over nothing until skip-waiting; then the browser swaps controllers. */
function activateOnSkipWaiting(worker: FakeWorker) {
  worker.onSkipWaiting = () => {
    worker.moveTo("activating");
    worker.moveTo("activated");
    if (container.controller) {
      container.controller = worker;
      container.dispatchEvent(new Event("controllerchange"));
    }
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("PROD", true);
  sessionStorage.clear();
  registration = {
    installing: null,
    waiting: null,
    update: vi.fn<() => Promise<void>>(async () => {}),
  };
  container = Object.assign(new EventTarget(), {
    controller: new FakeWorker("activated") as FakeWorker | null,
    register: vi.fn<() => Promise<Registration>>(async () => registration),
    getRegistration: vi.fn<() => Promise<Registration | undefined>>(async () => registration),
  });
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  reload = vi.fn<() => void>();
  vi.stubGlobal("location", { reload });
});

afterEach(() => {
  removeAdded();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("registerServiceWorker", () => {
  it("does nothing outside production", async () => {
    vi.stubEnv("PROD", false);
    await start();
    await load();
    expect(container.register).not.toHaveBeenCalled();
  });

  it("switches to a build already waiting at launch, and reloads", async () => {
    const next = new FakeWorker("installed");
    activateOnSkipWaiting(next);
    registration.waiting = next;
    await start();
    await load();
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("switches to a build that finishes installing soon after launch", async () => {
    const next = new FakeWorker("installing");
    registration.update.mockImplementation(async () => {
      registration.installing = next;
    });
    await start();
    await load();
    expect(next.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    next.moveTo("installed");
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
    expect(next.listeners).toBe(0);
  });

  it("switches to a build that went from installing to waiting during update()", async () => {
    const next = new FakeWorker("installed");
    registration.update.mockImplementation(async () => {
      registration.waiting = next;
    });
    await start();
    await load();
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
  });

  it("leaves a build that finishes installing late for the next launch", async () => {
    const next = new FakeWorker("installing");
    registration.update.mockImplementation(async () => {
      registration.installing = next;
    });
    await start();
    await load();
    await vi.advanceTimersByTimeAsync(10_001);
    next.moveTo("installed");
    expect(next.postMessage).not.toHaveBeenCalled();

    // Coming back to the screen counts as a launch.
    registration.installing = null;
    registration.waiting = next;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
  });

  it("switches when restored from the back-forward cache", async () => {
    await start();
    await load();
    const next = new FakeWorker("installed");
    registration.waiting = next;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(next.postMessage).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
  });

  it("stops watching a build whose install failed", async () => {
    const next = new FakeWorker("installing");
    registration.update.mockImplementation(async () => {
      registration.installing = next;
    });
    await start();
    await load();
    next.moveTo("redundant");
    expect(next.listeners).toBe(0);
    expect(next.postMessage).not.toHaveBeenCalled();
  });

  it("doesn't reload on a first install's controller", async () => {
    container.controller = null;
    await start();
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads only once when the controller changes repeatedly", async () => {
    await start();
    container.dispatchEvent(new Event("controllerchange"));
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a file fails to load", () => {
  it("switches to the new build even before the page's load event", async () => {
    const next = new FakeWorker("installed");
    activateOnSkipWaiting(next);
    registration.waiting = next;
    await start();
    await missingFile(); // no `load` yet
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("sammygram-reloaded-for-missing-file")).toBeNull();
  });

  it("checks for a new build and switches once it installs, however long that takes", async () => {
    const next = new FakeWorker("installing");
    activateOnSkipWaiting(next);
    registration.update.mockImplementation(async () => {
      registration.installing = next;
    });
    await start();
    await missingFile();
    await vi.advanceTimersByTimeAsync(30_000);
    next.moveTo("installed");
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads a tab the old build doesn't control once the new build is active", async () => {
    container.controller = null;
    const next = new FakeWorker("installed");
    activateOnSkipWaiting(next);
    registration.waiting = next;
    await start();
    await missingFile();
    expect(next.postMessage).toHaveBeenCalledWith("skip-waiting");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("with no newer build, reloads once and not again within a minute", async () => {
    await start();
    await missingFile();
    expect(reload).toHaveBeenCalledTimes(1);

    // The reloaded page fails again: a real network problem, so don't loop.
    await start();
    await missingFile();
    expect(reload).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_001);
    await start();
    await missingFile();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("reloads once when there's no registration at all", async () => {
    container.getRegistration.mockResolvedValue(undefined);
    await start();
    await missingFile();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("stays put when offline", async () => {
    registration.update.mockRejectedValue(new Error("offline"));
    await start();
    await missingFile();
    expect(reload).not.toHaveBeenCalled();
  });
});

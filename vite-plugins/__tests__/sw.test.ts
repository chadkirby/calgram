import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

/** Run sw.js in a bare worker-like global and return its event listeners. */
function loadWorker() {
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    skipWaiting: vi.fn<() => Promise<void>>(async () => {}),
    registration: { installing: null, waiting: null },
    location: { origin: "https://app.test" },
  };
  const source = readFileSync(path.join(import.meta.dirname, "../sw.js"), "utf8");
  const caches = { open: async () => ({ addAll: async () => {} }) };
  runInNewContext(source, { self, caches, URL });
  return { self, listeners };
}

describe("sw.js", () => {
  it("takes over when the page asks", () => {
    const { self, listeners } = loadWorker();
    listeners.get("message")!({ data: "skip-waiting" });
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("ignores other messages", () => {
    const { self, listeners } = loadWorker();
    listeners.get("message")!({ data: "something-else" });
    expect(self.skipWaiting).not.toHaveBeenCalled();
  });

  it("waits to be asked rather than taking over on install", () => {
    const { self, listeners } = loadWorker();
    listeners.get("install")!({ waitUntil: () => {} });
    expect(self.skipWaiting).not.toHaveBeenCalled();
  });
});

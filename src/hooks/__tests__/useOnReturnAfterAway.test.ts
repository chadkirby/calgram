import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AWAY_THRESHOLD_MS, useOnReturnAfterAway } from "../useOnReturnAfterAway";

let visibility: DocumentVisibilityState = "visible";
let root: Root | null = null;

function renderHook(useHook: () => void) {
  function Probe() {
    useHook();
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root!.render(createElement(Probe)));
}

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useOnReturnAfterAway", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28, 12, 0, 0));
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("ignores a brief trip away", () => {
    const onReturn = vi.fn<() => void>();
    renderHook(() => useOnReturnAfterAway(onReturn));
    setVisibility("hidden");
    vi.advanceTimersByTime(AWAY_THRESHOLD_MS - 1000);
    setVisibility("visible");
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("fires after being away past the threshold", () => {
    const onReturn = vi.fn<() => void>();
    renderHook(() => useOnReturnAfterAway(onReturn));
    setVisibility("hidden");
    vi.advanceTimersByTime(AWAY_THRESHOLD_MS);
    setVisibility("visible");
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it("fires after a short trip away across midnight", () => {
    vi.setSystemTime(new Date(2026, 10, 28, 23, 59, 0));
    const onReturn = vi.fn<() => void>();
    renderHook(() => useOnReturnAfterAway(onReturn));
    setVisibility("hidden");
    vi.advanceTimersByTime(2 * 60 * 1000);
    setVisibility("visible");
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it("fires when restored from the back-forward cache", () => {
    const onReturn = vi.fn<() => void>();
    renderHook(() => useOnReturnAfterAway(onReturn));
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(AWAY_THRESHOLD_MS);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });
});

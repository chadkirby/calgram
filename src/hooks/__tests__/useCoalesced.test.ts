import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useCoalesced } from "../useCoalesced";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let shown: number[] = [];

function Probe({ value }: { value: number }) {
  const out = useCoalesced(value, 250);
  shown.push(out);
  return null;
}

function render(value: number) {
  act(() => root!.render(createElement(Probe, { value })));
}

const latest = () => shown.at(-1);

describe("useCoalesced", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    root = createRoot(document.createElement("div"));
    shown = [];
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    vi.useRealTimers();
  });

  it("shows the first value at once", () => {
    render(1);
    expect(latest()).toBe(1);
  });

  it("shows a change after a quiet spell at once", () => {
    render(1);
    act(() => vi.advanceTimersByTime(1000));
    render(2);
    expect(latest()).toBe(2);
  });

  it("holds a burst of changes to one update per interval, ending on the latest", () => {
    render(1);
    act(() => vi.advanceTimersByTime(1000));
    render(2); // after a quiet spell: shown at once
    for (let v = 3; v <= 100; v++) render(v);
    expect(latest()).toBe(2);

    act(() => vi.advanceTimersByTime(250));
    expect(latest()).toBe(100);
    expect(new Set(shown)).toEqual(new Set([1, 2, 100]));
  });

  it("times the next interval from a timer-driven update, then shows after a quiet spell", () => {
    render(1); // shown at once
    render(2);
    render(3); // both held: within the interval since 1 showed
    act(() => vi.advanceTimersByTime(250));
    expect(latest()).toBe(3); // the burst's latest value, shown by the timer

    act(() => vi.advanceTimersByTime(50));
    render(4);
    expect(latest()).toBe(3); // still within the interval since 3 showed
    act(() => vi.advanceTimersByTime(200));
    expect(latest()).toBe(4);

    act(() => vi.advanceTimersByTime(1000)); // quiet spell, like logging a meal after an import
    render(5);
    expect(latest()).toBe(5);
  });

  it("keeps passing on changes during a long burst, at the interval", () => {
    render(0);
    for (let v = 1; v <= 40; v++) {
      render(v);
      act(() => vi.advanceTimersByTime(50));
    }
    // 2 seconds of changes every 50ms: about one update per 250ms, not 40.
    const distinct = new Set(shown).size;
    expect(distinct).toBeGreaterThanOrEqual(7);
    expect(distinct).toBeLessThanOrEqual(10);
    act(() => vi.advanceTimersByTime(250));
    expect(latest()).toBe(40);
  });
});

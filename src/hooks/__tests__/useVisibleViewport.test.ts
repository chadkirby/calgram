import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVisibleViewport } from "../useVisibleViewport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A stand-in for `window.visualViewport`, which jsdom doesn't have. */
class FakeViewport extends EventTarget {
  height = 700;
  offsetTop = 0;
  scale = 1;
}

function renderHook(useHook: () => void) {
  function Probe() {
    useHook();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  const unmount = () => act(() => root.unmount());
  mounted.push(unmount);
  return { unmount };
}
let mounted: (() => void)[] = [];

const variable = (name: string) => document.documentElement.style.getPropertyValue(name);

/** A field at `top` inside a container showing 100..300, both moving with its scroll. */
function fieldAt(top: number) {
  document.body.innerHTML = '<div id="scroller" style="overflow-y: auto"><input /></div>';
  const scroller = document.getElementById("scroller")!;
  const field = scroller.querySelector("input")!;
  scroller.getBoundingClientRect = () => ({ top: 100, bottom: 300 }) as DOMRect;
  field.getBoundingClientRect = () =>
    ({ top: top - scroller.scrollTop, bottom: top + 40 - scroller.scrollTop }) as DOMRect;
  field.focus();
  return scroller;
}

describe("useVisibleViewport", () => {
  let viewport: FakeViewport;

  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal("visualViewport", viewport);
    vi.stubGlobal("innerHeight", 700);
  });
  afterEach(() => {
    for (const unmount of mounted) unmount();
    mounted = [];
    vi.unstubAllGlobals();
  });

  it("reports the whole window while no keyboard is showing", () => {
    renderHook(() => useVisibleViewport());
    expect(variable("--visible-height")).toBe("700px");
    expect(variable("--keyboard-inset")).toBe("0px");
  });

  it("reports the part above the keyboard once it opens", () => {
    renderHook(() => useVisibleViewport());
    viewport.height = 400;
    viewport.dispatchEvent(new Event("resize"));
    expect(variable("--visible-height")).toBe("400px");
    expect(variable("--keyboard-inset")).toBe("300px");
  });

  it("counts the distance the browser has already slid the view up", () => {
    renderHook(() => useVisibleViewport());
    viewport.height = 400;
    viewport.offsetTop = 300;
    viewport.dispatchEvent(new Event("scroll"));
    expect(variable("--keyboard-inset")).toBe("0px");
  });

  it("ignores a pinch zoom, which also shrinks the visible part", () => {
    renderHook(() => useVisibleViewport());
    viewport.height = 350;
    viewport.scale = 2;
    viewport.dispatchEvent(new Event("resize"));
    expect(variable("--visible-height")).toBe("700px");
    expect(variable("--keyboard-inset")).toBe("0px");
  });

  it("keeps both values until the last sheet closes, then clears them", () => {
    const first = renderHook(() => useVisibleViewport());
    const second = renderHook(() => useVisibleViewport());
    first.unmount();
    expect(variable("--visible-height")).toBe("700px");
    second.unmount();
    mounted = [];
    expect(variable("--visible-height")).toBe("");
    expect(variable("--keyboard-inset")).toBe("");

    // And it has stopped listening.
    viewport.height = 400;
    viewport.dispatchEvent(new Event("resize"));
    expect(variable("--visible-height")).toBe("");
  });

  describe("the focused field", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("is scrolled up into view when it sits below its container's edge", () => {
      const scroller = fieldAt(380);
      renderHook(() => useVisibleViewport());
      vi.runAllTimers();
      // Its bottom, 420, is 120 past the edge at 300; 12 more leaves a margin.
      expect(scroller.scrollTop).toBe(132);
    });

    it("is scrolled down into view when it sits above its container's edge", () => {
      const scroller = fieldAt(380);
      scroller.scrollTop = 400;
      renderHook(() => useVisibleViewport());
      vi.runAllTimers();
      // Its top, -20, is 120 above the edge at 100; 12 more leaves a margin.
      expect(scroller.scrollTop).toBe(268);
    });

    it("is left alone when it is already in view", () => {
      const scroller = fieldAt(150);
      renderHook(() => useVisibleViewport());
      vi.runAllTimers();
      expect(scroller.scrollTop).toBe(0);
    });
  });
});

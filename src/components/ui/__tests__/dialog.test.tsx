import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../dialog";
import { PickerSheet } from "../picker-sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onPointerDownOutside = vi.fn<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  onPointerDownOutside.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/** A whole press, and time for Radix to act on it: it listens and closes a moment late. */
function press(element: Element) {
  act(() => {
    vi.runAllTimers();
  });
  act(() => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  act(() => {
    vi.runAllTimers();
  });
}

const isOpen = () => document.querySelector('[role="dialog"]') !== null;
const overlay = () => document.querySelector('[data-slot="dialog-overlay"]')!;

const dialogs: [string, ReactElement][] = [
  [
    "DialogContent",
    <Dialog key="dialog">
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent onPointerDownOutside={onPointerDownOutside}>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>Description</DialogDescription>
      </DialogContent>
    </Dialog>,
  ],
  [
    "PickerSheet",
    <PickerSheet key="sheet" recentOptions={[]} allOptions={["Kibble"]} title="Food" noun="food" />,
  ],
];

describe.each(dialogs)("%s", (_name, element) => {
  beforeEach(() => {
    act(() => root.render(element));
    press(container.querySelector("button")!);
  });

  it("closes when its overlay is pressed", () => {
    expect(isOpen()).toBe(true);
    press(overlay());
    expect(isOpen()).toBe(false);
  });

  // Only possible as it fades out, once the overlay has gone.
  it("ignores a press on the page", () => {
    press(document.body);
    expect(isOpen()).toBe(true);
  });
});

it("DialogContent still calls its own onPointerDownOutside", () => {
  act(() => root.render(dialogs[0]![1]));
  press(container.querySelector("button")!);
  press(overlay());
  expect(onPointerDownOutside).toHaveBeenCalledOnce();
});

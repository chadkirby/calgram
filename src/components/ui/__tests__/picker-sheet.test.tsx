import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PickerSheet } from "../picker-sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onValueChange = vi.fn<(value: string) => void>();

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onValueChange.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderSheet(value = "") {
  act(() =>
    root.render(
      <PickerSheet
        value={value}
        onValueChange={onValueChange}
        recentOptions={["Kibble", "Cheek", "Instinct raw"]}
        allOptions={["Kibble", "Cheek", "Instinct raw", "Broccoli", "apple"]}
        title="Food"
        noun="food"
      />,
    ),
  );
  const trigger = container.querySelector("button")!;
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    trigger.click();
  });
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const search = () => dialog().querySelector<HTMLInputElement>('input[type="search"]')!;
const rowTexts = () =>
  [...dialog().querySelectorAll<HTMLButtonElement>("button[type=button]")]
    .map((b) => b.textContent?.trim())
    .filter((text) => text !== "Close");

function type(text: string) {
  const input = search();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter() {
  act(() => {
    search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("PickerSheet", () => {
  it("opens without focusing the search field, so the keyboard stays down", () => {
    renderSheet();
    expect(document.activeElement).not.toBe(search());
    expect(dialog().contains(document.activeElement)).toBe(true);
  });

  it("lists everything else A-Z first, then recent options with the most-used last", () => {
    renderSheet();
    expect(rowTexts()).toEqual(["apple", "Broccoli", "Instinct raw", "Cheek", "Kibble"]);
  });

  it("offers an Add row for a new name and adds it on Enter", () => {
    renderSheet();
    type("  Yak cheese ");
    expect(rowTexts()[0]).toBe("Add “Yak cheese”");
    pressEnter();
    expect(onValueChange).toHaveBeenCalledWith("Yak cheese");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("picks an existing option on Enter, with its stored spelling", () => {
    renderSheet();
    type("kibble");
    expect(rowTexts()).not.toContain("Add “kibble”");
    pressEnter();
    expect(onValueChange).toHaveBeenCalledWith("Kibble");
  });

  it("shows search results top-down", () => {
    renderSheet();
    type("i");
    expect(rowTexts()).toEqual(["Add “i”", "Kibble", "Instinct raw", "Broccoli"]);
  });

  it("picks a tapped option, closes, and starts the next open with an empty search", () => {
    renderSheet();
    type("che");
    const cheek = [...dialog().querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Cheek",
    )!;
    act(() => cheek.click());
    expect(onValueChange).toHaveBeenCalledWith("Cheek");
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const trigger = container.querySelector("button")!;
    act(() => trigger.click());
    expect(search().value).toBe("");
  });
});

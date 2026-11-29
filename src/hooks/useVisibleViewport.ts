import { useEffect } from "react";

/**
 * Scroll the focused text field into view inside its own scrolling container, and nothing
 * else: `scrollIntoView` would also scroll the page behind the sheet.
 */
function revealFocusedField() {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !field.matches("input, textarea")) return;
  let scroller = field.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement;
  }
  if (!scroller || scroller === document.body || scroller === document.documentElement) return;
  const margin = 12;
  const box = scroller.getBoundingClientRect();
  const rect = field.getBoundingClientRect();
  if (rect.bottom > box.bottom - margin) scroller.scrollTop += rect.bottom - box.bottom + margin;
  else if (rect.top < box.top + margin) scroller.scrollTop -= box.top + margin - rect.top;
}

/**
 * While mounted, keeps two CSS variables on the document up to date with the part of the
 * window the on-screen keyboard leaves visible:
 *
 * - `--visible-height`: the height of that part.
 * - `--keyboard-inset`: how far its bottom edge sits above the bottom of the window.
 *
 * A sheet fixed to the bottom of the window uses them to stay above the keyboard. Without
 * them, iOS slides a bottom sheet up as a whole to reveal a focused field, pushing the
 * sheet's top off the screen.
 */
/** How many sheets are mounted: the variables stay until the last one has gone. */
let users = 0;

export function useVisibleViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let settle = 0;
    let frame = 0;
    let last = "";

    const update = () => {
      // A pinch zoom also shrinks the visual viewport; that is not a keyboard.
      if (viewport.scale !== undefined && viewport.scale !== 1) return;
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      const next = `${viewport.height}/${inset}`;
      if (next === last) return;
      last = next;
      root.style.setProperty("--visible-height", `${viewport.height}px`);
      root.style.setProperty("--keyboard-inset", `${inset}px`);
      // The sheet has just changed size: keep the field being typed in on screen. Once
      // now, and once after the keyboard has finished moving.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(revealFocusedField);
      window.clearTimeout(settle);
      settle = window.setTimeout(revealFocusedField, 350);
    };

    users++;
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      if (--users === 0) {
        root.style.removeProperty("--visible-height");
        root.style.removeProperty("--keyboard-inset");
      }
    };
  }, []);
}

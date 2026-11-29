import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

const PhoneScreenContext = createContext<string | null>(null);

/** Inside a PhoneScreen: the id its heading must carry. Null anywhere else. */
export function usePhoneScreen() {
  const titleId = useContext(PhoneScreenContext);
  return useMemo(() => (titleId ? { titleId } : null), [titleId]);
}

/**
 * A form shown as a screen of its own on a phone: ordinary page content that scrolls with
 * the page, in place of the app behind it.
 *
 * Nothing here is `position: fixed`, and nothing is pinned to the bottom. iOS Safari
 * doesn't shrink the window for the on-screen keyboard; to reveal a covered field it
 * slides fixed content up as a whole, which pushed a bottom sheet's top off the screen
 * and could leave it there. A plain page gets Safari's normal scroll-to-field instead.
 *
 * The app stays mounted but hidden (see `html[data-phone-screen]` in index.css), so it
 * keeps its state, and the page returns to where it was scrolled when the screen closes.
 */
export function PhoneScreen({
  onClose,
  children,
}: {
  /** Escape was pressed with nothing else open on top. */
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const scrolledTo = window.scrollY;
    const opener = document.activeElement;
    root.dataset.phoneScreen = "";
    window.scrollTo(0, 0);
    // Start in the first field, as the dialog does. Without a scroll of its own.
    ref.current?.querySelector("input")?.focus({ preventScroll: true });
    return () => {
      delete root.dataset.phoneScreen;
      window.scrollTo(0, scrolledTo);
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A picker, popover or confirmation on top of the screen takes Escape first.
      const onTop = document.querySelector(
        '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"], [data-radix-popper-content-wrapper]',
      );
      if (!onTop) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <PhoneScreenContext.Provider value={titleId}>
      {/* A dialog element for its role only: laid out as a plain block, never as a modal. */}
      <dialog
        ref={ref}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="phone-screen"
        className="static m-0 block min-h-dvh w-full max-w-none border-0 bg-background p-0 text-foreground"
      >
        {children}
      </dialog>
    </PhoneScreenContext.Provider>,
    document.body,
  );
}

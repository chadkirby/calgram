import { useState, type ReactNode } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PhoneScreen } from "@/components/PhoneScreen";
import { useMediaQuery } from "@/hooks/useIsPhone";

/**
 * A narrow window, or a touch screen of any width: a phone held sideways and a tablet
 * bring up the same on-screen keyboard.
 */
const SCREEN_QUERY = "(max-width: 639px), (pointer: coarse)";

/**
 * Where the meal form opens: a screen of its own on a phone, a dialog anywhere else.
 * The choice is made when the form opens and kept until it closes, so turning the phone
 * doesn't rebuild the form and lose what was typed.
 */
export function MealFormHost({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const wantsScreen = useMediaQuery(SCREEN_QUERY);
  const [asScreen, setAsScreen] = useState(wantsScreen);
  if (!open && asScreen !== wantsScreen) setAsScreen(wantsScreen);

  if (asScreen) return open ? <PhoneScreen onClose={onClose}>{children}</PhoneScreen> : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        {children}
      </DialogContent>
    </Dialog>
  );
}

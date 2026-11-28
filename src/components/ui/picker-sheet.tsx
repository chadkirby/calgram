import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Check, ChevronsUpDown, Plus, Search, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

interface PickerSheetProps {
  value?: string;
  onValueChange?: (value: string) => void;
  /** Shown first, in this order. */
  recentOptions: string[];
  /** Every known option; the ones not in recentOptions are listed A–Z below them. */
  allOptions: string[];
  /** Sheet title, e.g. "Food". */
  title: string;
  /** Lowercase noun for the add row and search hint, e.g. "food". */
  noun: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

/**
 * A phone-friendly picker: a bottom sheet with recent options first and the full
 * list below. The search field is there but not focused, so the keyboard only
 * comes up when you tap it, which is also how you add a new option.
 */
export function PickerSheet({
  value = "",
  onValueChange,
  recentOptions,
  allOptions,
  title,
  noun,
  placeholder = "Choose…",
  className,
  disabled = false,
}: PickerSheetProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const choose = (option: string) => {
    onValueChange?.(option);
    setOpen(false);
    setQuery("");
  };

  const q = query.trim().toLowerCase();
  const matches = (option: string) => option.toLowerCase().includes(q);
  const recentSet = new Set(recentOptions);
  const recent = recentOptions.filter(matches);
  const rest = allOptions
    .filter((option) => !recentSet.has(option) && matches(option))
    .toSorted((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  // The stored spelling of an option that matches the query exactly, ignoring case.
  const exactMatch = [...recentOptions, ...allOptions].find((option) => option.toLowerCase() === q);
  const canAdd = q.length > 0 && exactMatch === undefined;
  const searching = q.length > 0;

  // Browsing pins the list to the bottom, where the most-used options are;
  // each new search starts at the top, right under the field. The list mounts a
  // render after `open` flips, so the opening scroll happens when it attaches.
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const attachList = React.useCallback((el: HTMLDivElement | null) => {
    listRef.current = el;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  React.useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = q.length > 0 ? 0 : el.scrollHeight;
  }, [q]);

  const contentRef = React.useRef<HTMLDivElement>(null);

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <DialogPrimitive.Trigger asChild>
        <Button
          variant="outline"
          className={cn(
            "w-full justify-between touch-manipulation min-h-[44px] sm:min-h-[40px]",
            className,
          )}
          disabled={disabled}
        >
          <span className="truncate text-left text-sm sm:text-base">{value || placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50" />
        <DialogPrimitive.Content
          ref={contentRef}
          // Focus the sheet itself, not the search field, so the on-screen keyboard
          // stays down while focus still moves into the dialog.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
          className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom fixed inset-x-0 bottom-0 z-50 flex h-[85dvh] flex-col rounded-t-2xl border-t bg-background pb-[env(safe-area-inset-bottom)] shadow-lg duration-200 outline-none"
        >
          <div className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-muted" aria-hidden="true" />
          <div className="flex items-center justify-between px-4 pt-2 pb-3">
            <DialogPrimitive.Title className="text-lg font-semibold">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close className="-mr-2 rounded-full p-2 text-muted-foreground hover:text-foreground">
              <XIcon className="size-5" />
              <span className="sr-only">Close</span>
            </DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description className="sr-only">
            Pick a {noun}, or search to add a new one.
          </DialogPrimitive.Description>

          <div className="px-4 pb-2">
            <label className="flex items-center gap-2 rounded-lg bg-muted px-3">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  if (exactMatch !== undefined) choose(exactMatch);
                  else if (canAdd) choose(query.trim());
                }}
                placeholder={`Search or add a ${noun}`}
                enterKeyHint="done"
                className="h-11 w-full bg-transparent text-base outline-none placeholder:text-muted-foreground"
              />
            </label>
          </div>

          <div
            ref={attachList}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 pb-4"
          >
            {searching ? (
              // Searching: results read top-down right under the field, above the keyboard.
              <>
                {canAdd && (
                  <Row onClick={() => choose(query.trim())}>
                    <Plus className="size-4 shrink-0" />
                    <span className="truncate">
                      Add “<span className="font-medium">{query.trim()}</span>”
                    </span>
                  </Row>
                )}
                {[...recent, ...rest].map((option) => (
                  <OptionRow
                    key={option}
                    option={option}
                    selected={option === value}
                    onPick={choose}
                  />
                ))}
              </>
            ) : (
              // Browsing: the most-used option is the last row, nearest the thumb.
              <div className="mt-auto">
                {rest.length > 0 && (
                  <Section label={recent.length > 0 ? "Everything else" : `All ${noun}s`}>
                    {rest.map((option) => (
                      <OptionRow
                        key={option}
                        option={option}
                        selected={option === value}
                        onPick={choose}
                      />
                    ))}
                  </Section>
                )}
                {recent.length > 0 && (
                  <Section label="Last 30 days">
                    {recent.toReversed().map((option) => (
                      <OptionRow
                        key={option}
                        option={option}
                        selected={option === value}
                        onPick={choose}
                      />
                    ))}
                  </Section>
                )}
                {recent.length === 0 && rest.length === 0 && (
                  <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                    Type a name to add a {noun}.
                  </p>
                )}
              </div>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0 pt-2">
      <legend className="sr-only">{label}</legend>
      <div
        aria-hidden="true"
        className="px-3 pt-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase"
      >
        {label}
      </div>
      {children}
    </fieldset>
  );
}

function Row({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 w-full touch-manipulation items-center gap-3 rounded-lg px-3 text-left text-base active:bg-accent hover:bg-accent"
    >
      {children}
    </button>
  );
}

function OptionRow({
  option,
  selected,
  onPick,
}: {
  option: string;
  selected: boolean;
  onPick: (option: string) => void;
}) {
  return (
    <Row onClick={() => onPick(option)}>
      <Check className={cn("size-4 shrink-0", selected ? "opacity-100" : "opacity-0")} />
      <span className={cn("truncate", selected && "font-medium")}>{option}</span>
    </Row>
  );
}

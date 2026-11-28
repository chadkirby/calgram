import { useSyncExternalStore } from "react";
import { classicIdentityFromHandle } from "@/migration/classicIdentity";
import { migrateFromPasskey } from "@/migration/migrate";
import { signInWithPasskey } from "./account";

/**
 * "Sign in with your passkey", shared by the header button and the welcome screen:
 * one run at a time, and its error shown under Start on the welcome screen.
 */
export interface PasskeySignInState {
  busy: boolean;
  message: string | null;
  /** How many sign-ins have started, so an older error elsewhere can tell it's stale. */
  attempts: number;
}

let state: PasskeySignInState = { busy: false, message: null, attempts: 0 };
const listeners = new Set<() => void>();

function setState(next: Partial<PasskeySignInState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getPasskeySignIn = () => state;

export const usePasskeySignIn = () => useSyncExternalStore(subscribe, getPasskeySignIn);

export const clearPasskeySignInMessage = () => setState({ message: null });

/**
 * One passkey prompt. A Jazz 2 passkey restores its account; an old Classic one
 * migrates it (R5). Call it straight from a click: browsers only show the prompt then.
 */
export async function signInFromPasskey() {
  if (state.busy) return;
  setState({ busy: true, message: null, attempts: state.attempts + 1 });
  const result = await signInWithPasskey();
  setState({ busy: false, message: result.kind === "error" ? result.message : null });
  if (result.kind === "classic") {
    await migrateFromPasskey(classicIdentityFromHandle(result.handle)).catch((error: unknown) => {
      console.error("Starting the migration failed:", error);
      setState({ message: "Couldn't open your account. Please try again." });
    });
  }
}

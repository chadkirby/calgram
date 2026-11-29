/// <reference types="vite/client" />

// jazz-tools' internal local-first-auth/identity.js, aliased in vite.config.ts.
declare module "jazz-tools-internal/identity" {
  /** Sign a server-issued challenge with a device key; `<public key>.<signature>`, base64url. */
  export function signChallenge(secret: string, challenge: string): string;
}

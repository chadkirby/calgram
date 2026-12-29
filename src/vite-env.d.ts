/// <reference types="vite/client" />

// jazz-tools' internal runtime/local-first-sign-in.js, aliased in vite.config.ts.
declare module "jazz-tools-internal/sign-in" {
  /**
   * Sign a server-issued link challenge with a device key, by the mechanism `token` (a
   * device proof) was signed with: post-quantum or Ed25519.
   */
  export function signLinkChallenge(secret: string, challenge: string, token?: string): string;
}

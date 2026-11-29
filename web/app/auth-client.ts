"use client";
// Better Auth in the browser: sign-in (magic link, passkey, password and authenticator code), passkeys, sessions.
import { passkeyClient } from "@better-auth/passkey/client";
import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  basePath: "/api/auth",
  plugins: [magicLinkClient(), twoFactorClient(), passkeyClient()],
});

// What went wrong, in words, from a Better Auth error. Adding a passkey takes a sign-in from the last day (Better
// Auth's freshAge), which a device kept signed in longer won't have.
export const problemOf = (
  error: { message?: string | undefined; status?: number; code?: string | undefined } | null | undefined,
  fallback: string
): string =>
  error?.status === 429
    ? "Too many tries; wait a minute and try again."
    : error?.code === "SESSION_NOT_FRESH"
      ? "That takes a sign-in from the last day: sign out, sign in again, and try it then."
      : error?.message || fallback;

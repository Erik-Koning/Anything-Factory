// The two protections every sign-up starts with, kept on the account (auth.ts): whether its authenticator is still
// due (set up at /welcome, or put off there for a sign-in), and whether a sign-in from an IP address the person hasn't
// used asks them by email first; and whether a device is kept signed in. Changed only from here, by the app's own
// server actions after their checks, for someone signed in to a confirmed account: no endpoint of Better Auth's takes
// any of them, and no sign-up can.
import { auth } from "./auth.ts";

const adapter = async () => (await auth().$context).internalAdapter;

export async function setAuthenticatorDue(userId: string, due: boolean): Promise<void> {
  await (await adapter()).updateUser(userId, { authenticatorDue: due, authenticatorLater: null });
}

// "Set it up later": the authenticator stays due, put off for the session `sessionId` only.
export async function putOffAuthenticator(userId: string, sessionId: string): Promise<void> {
  await (await adapter()).updateUser(userId, { authenticatorLater: sessionId });
}

// Keeps the session `token` signed in for `days` without use: one of access.ts SESSION_DAYS.choices.
export async function keepSession(token: string, days: number): Promise<void> {
  await (await adapter()).updateSession(token, { keepDays: days });
}

export async function setIpCheck(userId: string, on: boolean): Promise<void> {
  await (await adapter()).updateUser(userId, { ipCheck: on });
}

// The person's sessions that haven't expired, tokens and all: for the server only (the account page shows each by its
// device, address and when; ending one goes by its id). Read here, not through Better Auth's listSessions, which
// refuses a sign-in older than a day (its freshAge), as it hands the tokens to a browser: a device kept signed in for
// a week or more would find its own account page failing.
export async function ownSessions(userId: string) {
  const now = new Date();
  return (await (await adapter()).listSessions(userId, { onlyActiveSessions: true })).filter((s) => s.expiresAt > now);
}

// Whether the account has a password (it signed up with one, or create-admin gave it one). Better Auth then asks for
// it before an authenticator is turned on or off or new backup codes are made; an invited account has none to ask for.
export async function hasPassword(userId: string): Promise<boolean> {
  return Boolean((await (await adapter()).findCredentialAccount(userId))?.password);
}

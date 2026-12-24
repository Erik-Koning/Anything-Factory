// Who's asking: the session's person, their roles per team, whether the session has its second factor, whether the
// request comes from an IP address they've confirmed (and whether they have that checked, or keep this device signed
// in), and whether they still owe the authenticator every sign-up starts with. Every page and server action starts here; access.ts says what
// they may do.
import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { holderWords, type Right, RIGHTS } from "../../lib/tasks/organisation.ts";
import { type Ability, accessOf, can, canIn, holds, keepDaysOf, pendingStep, runs, SESSION_DAYS, type Viewer } from "./access.ts";
import { audit, type AuditEntry } from "./audit.ts";
import { auth, clientIp, isAdminRole } from "./auth.ts";
import { config } from "./config.ts";
import { isKnownIp } from "./known-ips.ts";
import { organisationOfTeam, organisations } from "./organisations.ts";
import { originAllowed } from "./origin-check.ts";
import { memberships } from "./people.ts";
import { requiring, signOnDue, signOnOver, vouchesFor } from "./sign-on.ts";

export interface Person extends Viewer {
  name: string;
  email: string;
  sessionId: string;
  // The organisation whose own sign-in this session came through, by id.
  signOn: string | null;
  // The request's IP address, as the session and the audit log read it.
  ip: string | null;
}

// The request's headers for Better Auth, with the cookies as they are now: a server action that swapped the session
// (turning on an authenticator does) re-renders its page in the same round trip, with the new cookie in Next's cookie
// store but the old one still in the raw headers.
export async function authHeaders(): Promise<Headers> {
  const merged = new Headers(await headers());
  const jar = (await cookies()).toString();
  if (jar) merged.set("cookie", jar);
  else merged.delete("cookie");
  return merged;
}

export const getViewer = cache(async (): Promise<Person | null> => {
  const requestHeaders = await authHeaders();
  // Not through the CDN, nobody: the proxy refuses such a request already; this holds if it ever doesn't run.
  if (!originAllowed(requestHeaders, config().originSecret)) return null;
  const current = await auth().api.getSession({ headers: requestHeaders });
  if (!current) return null;
  // A session lasts 90 days of use as Better Auth keeps it, renewing it at most daily; it ends once it has gone the days
  // its device chose without that (a week, unless its person keeps it signed in longer).
  const keepDays = keepDaysOf(current.session.keepDays);
  const kept = keepDays > SESSION_DAYS.usual;
  // One from an organisation's own sign-in lasts a day, whatever was chosen.
  if (signOnOver(current.session) || Date.now() - new Date(current.session.updatedAt).getTime() > keepDays * 86_400_000) {
    await (await auth().$context).internalAdapter.deleteSession(current.session.token).catch(() => {});
    return null;
  }
  const ip = clientIp(requestHeaders);
  const [rows, ipConfirmed, above] = await Promise.all([memberships({ userId: current.user.id }), isKnownIp(current.user.id, ip), organisations()]);
  const via = current.session.signOn ?? null;
  const admin = isAdminRole(current.user.role);
  // An organisation's sign-in opens its own organisation alone, unless its person said it may open the rest (sign-on.ts):
  // a session of its making ends once they've a part elsewhere.
  if (via && !(await vouchesFor(current.user.id, via, { above, roles: rows }))) {
    await (await auth().$context).internalAdapter.deleteSession(current.session.token).catch(() => {});
    return null;
  }
  const due = above.length ? signOnDue({ email: current.user.email, admin }, via, await requiring()) : null;
  const toLink = due !== null && !(await vouchesFor(current.user.id, due.id, { above, roles: rows }));
  return {
    userId: current.user.id,
    name: current.user.name,
    email: current.user.email,
    admin,
    secondFactor: current.session.secondFactor === true,
    twoFactor: current.user.twoFactorEnabled === true,
    ipConfirmed,
    // Accounts from before these two were kept read as: checked, nothing due.
    ipCheck: current.user.ipCheck !== false,
    keepDays,
    kept,
    signedUpAt: new Date(current.user.createdAt).toISOString(),
    authenticatorDue: current.user.authenticatorDue === true,
    authenticatorPutOff: current.user.authenticatorDue === true && current.user.authenticatorLater === current.session.id,
    ...(due ? { signOnDue: due.name, ...(toLink ? { signOnToLink: true } : {}) } : {}),
    sessionId: current.session.id,
    signOn: via,
    ip,
    ...accessOf(current.user.id, rows, above),
  };
});

// Where a session that still owes a step is sent.
export const STEP_PAGE = {
  "sign-on": "/sign-on",
  "second-factor": "/second-factor",
  "confirm-ip": "/confirm-sign-in",
  "set-up-authenticator": "/welcome",
} as const;

// For pages: the signed-in person, or off to sign in, or to the step their session still owes.
export async function requireViewer(): Promise<Person> {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in");
  const step = pendingStep(viewer);
  if (step) redirect(STEP_PAGE[step]);
  return viewer;
}

// What a server action refuses with: the browser is sent back to `back` with the reason.
export class NotAllowed extends Error {}

const STEP_REFUSAL = {
  "sign-on": "Sign in through your organisation first.",
  "second-factor": "Enter your authenticator's code first.",
  "confirm-ip": "Confirm this sign-in from the email we sent first.",
  "set-up-authenticator": "Set up your authenticator first, or choose to do it later.",
} as const;

// For server actions: the person, when they may do `ability` (on `team`); otherwise NotAllowed, before anything is read
// or written.
export async function allowed(ability: Ability, team?: string): Promise<Person> {
  const viewer = await getViewer();
  if (!viewer) throw new NotAllowed("Sign in first.");
  const step = pendingStep(viewer);
  if (step) throw new NotAllowed(STEP_REFUSAL[step]);
  if (!can(viewer, ability, team)) throw new NotAllowed("You can't do that here.");
  return viewer;
}

// The same for a right of the operator's (lib/tasks/organisation.ts RIGHTS): the person, when they hold it on `team`.
// `ability`: what it takes by their role, where the organisation names nobody.
export async function allowedRight(right: Right, team: string, ability?: Ability): Promise<Person> {
  const viewer = await allowed("team:overview", team);
  if (holds(viewer, right, team, ability)) return viewer;
  const above = viewer.given?.rights[team]?.[right] === false ? await organisationOfTeam(team) : null;
  throw new NotAllowed(above ? `${above.name} gives ${RIGHTS[right].says} to ${holderWords(above, right)}.` : "You can't do that here.");
}

// Stopping a team is never held back by who holds what: whoever controls it stops it, and whoever may resume it.
export async function allowedToStop(team: string): Promise<Person> {
  const viewer = await allowed("team:overview", team);
  if (!runs(viewer, team)) throw new NotAllowed("You can't do that here.");
  return viewer;
}

// The same for what's an organisation's: the person, when they may do `ability` in it.
export async function allowedIn(ability: Ability, organisation: string): Promise<Person> {
  const viewer = await getViewer();
  if (!viewer) throw new NotAllowed("Sign in first.");
  const step = pendingStep(viewer);
  if (step) throw new NotAllowed(STEP_REFUSAL[step]);
  if (!canIn(viewer, ability, organisation)) throw new NotAllowed("You can't do that here.");
  return viewer;
}

// Records what `viewer` did in the audit log, with the request's IP address and device.
export async function record(viewer: Person | null, entry: Omit<AuditEntry, "userId" | "email" | "ip" | "userAgent" | "sessionId">): Promise<void> {
  const requestHeaders = await headers();
  await audit({
    ...entry,
    userId: viewer?.userId ?? null,
    email: viewer?.email ?? null,
    ip: viewer?.ip ?? clientIp(requestHeaders),
    userAgent: requestHeaders.get("user-agent"),
    sessionId: viewer?.sessionId ?? null,
  });
}

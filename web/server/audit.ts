// The audit log: who did what, when, from which IP address and device, and whether it worked. One document per event
// in the accounts database, written once: the app inserts and reads events, never changes or deletes one, and MongoDB
// expires each after AUDIT_RETENTION_DAYS. It keeps names and addresses as the accounts do, so only admins read it
// (and each person their own); the team's agents never see this database (Article 8).
//
// Sign-ups, sign-ins, sign-outs, second factors, new IP addresses, passkeys and authenticators are recorded from Better
// Auth's hooks (auth.ts), a password set from an emailed link where it is set (password-reset.ts); people, tasks, decisions, requests, pauses, resumes, budgets, the working agreement, reviews
// of what a team decided, linked machines and a person's own choices (the IP check, the authenticator put off) from
// the server actions and endpoints that make them. A secret set for a team is recorded with where it goes and the Mac
// it was sealed to, never its value, which this server never has.
import type { Db } from "mongodb";
import { config } from "./config.ts";
import { authDb } from "./db.ts";
import { siteDid } from "./trail.ts";

export const AUDIT_ACTIONS = [
  "sign-up",
  "sign-in",
  "sign-in-link",
  "password.reset-link",
  "password.reset",
  "sign-out",
  "session.ended",
  "second-factor",
  "ip.challenged",
  "ip.confirmed",
  "ip.denied",
  "ip.forgotten",
  "ip-check.on",
  "ip-check.off",
  "passkey.added",
  "passkey.removed",
  "authenticator.on",
  "authenticator.off",
  "authenticator.later",
  "authenticator.not-asked",
  "device.kept",
  "device.unkept",
  "backup-codes.new",
  "person.invited",
  "person.role",
  "person.removed",
  "person.banned",
  "person.unbanned",
  "task.added",
  "task.suggested",
  "task.decided",
  "task.answered",
  "direction.answered",
  "direction.asked",
  "request.sent",
  "team.paused",
  "team.resumed",
  "team.budget",
  "team.subscriptions",
  "team.mac",
  "team.agreement",
  "team.retired",
  "team.restored",
  "team.rotate",
  "team.env",
  "team.upgrade",
  "team.wake",
  "team.unregister",
  "team.interrupt",
  "team.allow",
  "team.check",
  "team.map",
  "team.action",
  "secret.set",
  "project.asked",
  "project.withdrawn",
  "project.stopped",
  "decision.reviewed",
  "principle.withdrawn",
  "notifications.changed",
  "notifications.test",
  "machine.linked",
  "machine.refused",
  "machine.token",
  "machine.refused-token",
  "machine.unlinked",
  "organisation.made",
  "organisation.renamed",
  "organisation.team",
  "organisation.person",
  "organisation.group",
  "organisation.role",
  "organisation.right",
  "organisation.rule",
  "organisation.domain",
  "organisation.sign-on",
  "organisation.directory",
  "organisation.link",
  "trail.checked",
  "trail.exported",
  "organisation.retention",
  "organisation.budget",
  "data.exported",
  "person.erased",
  "organisation.deleted",
  "approval.asked",
  "approval.given",
  "approval.dropped",
  "api-token.made",
  "api-token.revoked",
  "api-token.refused",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export const isAuditAction = (value: unknown): value is AuditAction => typeof value === "string" && (AUDIT_ACTIONS as readonly string[]).includes(value);

export const OUTCOMES = ["ok", "failed", "refused"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface AuditEntry {
  action: AuditAction;
  outcome: Outcome;
  // Who did it, when known: a failed sign-in for an address nobody has has no user, only the address typed.
  userId: string | null;
  email: string | null;
  ip: string | null;
  userAgent: string | null;
  sessionId?: string | null;
  team?: string | null;
  // The organisation it was done in, for what's an organisation's own and no team's.
  organisation?: string | null;
  // What it was done to: a task's number, a person's address, a passkey's name.
  target?: string | null;
  // How, or why not: "passkey", "email link", the reason a sign-in was refused.
  detail?: string | null;
  // The same for the audit trail (trail.ts), which outlives accounts and is copied out: ids and the factory's own words,
  // never a person's. Not kept in this log.
  trail?: string | null;
}
export interface AuditEvent extends AuditEntry {
  id: string;
  at: Date;
}
interface AuditDoc extends AuditEntry {
  at: Date;
  expiresAt: Date;
}

const LIMITS = { email: 254, ip: 64, userAgent: 300, team: 64, target: 200, detail: 500 } as const;
const cut = (text: string | null | undefined, max: number): string | null => (text ? text.slice(0, max) : null);

let indexed: Promise<unknown> | null = null;
const events = (db: Db = authDb()) => db.collection<AuditDoc>("audit");
export function ensureIndexes(): Promise<unknown> {
  indexed ??= Promise.all([
    events().createIndex({ at: -1 }),
    events().createIndex({ userId: 1, at: -1 }),
    events().createIndex({ email: 1, at: -1 }),
    events().createIndex({ action: 1, at: -1 }),
    events().createIndex({ ip: 1, at: -1 }),
    events().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]).catch((error: unknown) => {
    // The app's database user may lack createIndex; the log still works, only slower and without expiry.
    console.warn("audit: indexes not made:", (error as Error).message);
  });
  return indexed;
}

// Records an event. A failure to record is logged, not thrown: the action it describes has already happened.
export async function audit(entry: AuditEntry, now = new Date()): Promise<void> {
  void ensureIndexes();
  siteDid(entry, now);
  const doc: AuditDoc = {
    action: entry.action,
    outcome: entry.outcome,
    userId: entry.userId,
    email: cut(entry.email?.toLowerCase(), LIMITS.email),
    ip: cut(entry.ip, LIMITS.ip),
    userAgent: cut(entry.userAgent, LIMITS.userAgent),
    sessionId: entry.sessionId ?? null,
    team: cut(entry.team, LIMITS.team),
    ...(entry.organisation ? { organisation: cut(entry.organisation, LIMITS.team) } : {}),
    target: cut(entry.target, LIMITS.target),
    detail: cut(entry.detail, LIMITS.detail),
    at: now,
    expiresAt: new Date(now.getTime() + config().auditDays * 86_400_000),
  };
  try {
    await events().insertOne(doc);
  } catch (error) {
    console.error("audit: event not recorded:", entry.action, (error as Error).message);
  }
}

export interface AuditQuery {
  action?: AuditAction | null;
  outcome?: Outcome | null;
  userId?: string | null;
  email?: string | null;
  ip?: string | null;
  // Events before this one (by its id), for the next page.
  before?: string | null;
  limit?: number;
}

const OBJECT_ID = /^[0-9a-f]{24}$/;

// Events, newest first.
export async function listAudit(query: AuditQuery = {}): Promise<AuditEvent[]> {
  const { ObjectId } = await import("mongodb");
  const filter: Record<string, unknown> = {};
  if (query.action) filter["action"] = query.action;
  if (query.outcome) filter["outcome"] = query.outcome;
  if (query.userId) filter["userId"] = query.userId;
  if (query.email) filter["email"] = query.email.trim().toLowerCase();
  if (query.ip) filter["ip"] = query.ip.trim();
  if (query.before && OBJECT_ID.test(query.before)) filter["_id"] = { $lt: new ObjectId(query.before) };
  const rows = await events()
    .find(filter)
    .sort({ _id: -1 })
    .limit(Math.min(Math.max(query.limit ?? 50, 1), 200))
    .toArray();
  return rows.map(({ _id, expiresAt: _expires, ...doc }) => ({ ...doc, id: String(_id) }));
}

// How an event reads in a list: "Signed in", "Confirmed a new IP address"…
export const ACTION_LABEL: Record<AuditAction, string> = {
  "sign-up": "Sign-up",
  "sign-in": "Sign-in",
  "sign-in-link": "Sign-in link asked for",
  "password.reset-link": "Password link asked for",
  "password.reset": "Password set from a link",
  "sign-out": "Signed out",
  "session.ended": "Session ended",
  "second-factor": "Second factor",
  "ip.challenged": "New IP address: confirmation emailed",
  "ip.confirmed": "New IP address confirmed",
  "ip.denied": "New IP address reported: “it wasn't me”",
  "ip.forgotten": "IP address forgotten",
  "ip-check.on": "Check of new IP addresses turned on",
  "ip-check.off": "Check of new IP addresses turned off",
  "passkey.added": "Passkey added",
  "passkey.removed": "Passkey removed",
  "authenticator.on": "Authenticator turned on",
  "authenticator.off": "Authenticator turned off",
  "authenticator.later": "Authenticator put off at sign-up",
  "authenticator.not-asked": "No longer asked to set up an authenticator",
  "device.kept": "A device kept signed in longer",
  "device.unkept": "A device back to the usual week",
  "backup-codes.new": "New backup codes",
  "person.invited": "Person invited",
  "person.role": "Role changed",
  "person.removed": "Removed from a team",
  "person.banned": "Person banned",
  "person.unbanned": "Person unbanned",
  "task.added": "Task added",
  "task.suggested": "Task suggested",
  "task.decided": "Decision",
  "task.answered": "Answer to the team",
  "direction.answered": "Direction proposal answered",
  "direction.asked": "Direction proposal asked for",
  "request.sent": "Request sent",
  "team.paused": "Team paused",
  "team.resumed": "Team resumed",
  "team.budget": "Budget set",
  "team.subscriptions": "Subscriptions chosen",
  "team.mac": "Mac of a team asked",
  "team.agreement": "Working agreement changed",
  "team.retired": "Team taken off the site",
  "team.restored": "Team put back on the site",
  "team.rotate": "Planner restarted",
  "team.env": "Environment restarted",
  "team.upgrade": "Factory upgraded",
  "team.wake": "Team woken",
  "team.unregister": "Team deleted",
  "team.interrupt": "Team stopped and its work interrupted",
  "team.allow": "Commit allowed to check less",
  "team.check": "A check of the team's own given",
  "team.map": "Who does each hand-off changed",
  "team.action": "Action on the team",
  "secret.set": "Secret set for a team (sealed to its Mac)",
  "project.asked": "Project asked for",
  "project.withdrawn": "Project withdrawn",
  "project.stopped": "Project's start stopped",
  "decision.reviewed": "Decision reviewed",
  "principle.withdrawn": "Principle withdrawn",
  "notifications.changed": "Notification settings changed",
  "notifications.test": "Test email sent",
  "machine.linked": "Machine linked",
  "machine.refused": "Machine refused",
  "machine.token": "Machine's token issued",
  "machine.refused-token": "A machine's token refused",
  "machine.unlinked": "Machine unlinked",
  "organisation.made": "Organisation set up",
  "organisation.renamed": "Organisation renamed",
  "organisation.team": "Team moved between organisations",
  "organisation.person": "Someone's place in an organisation",
  "organisation.group": "Group changed",
  "organisation.role": "Role changed",
  "organisation.right": "Who holds a right changed",
  "organisation.rule": "Organisation's locked rule changed",
  "organisation.domain": "Organisation's domain changed",
  "organisation.sign-on": "Organisation's sign-in changed",
  "organisation.directory": "Organisation's directory changed",
  "organisation.link": "Said whether an organisation's sign-in may open their account",
  "trail.checked": "Audit trail checked",
  "trail.exported": "Audit trail exported",
  "organisation.retention": "What an organisation keeps changed",
  "organisation.budget": "Group's budget changed",
  "data.exported": "Copy of what's kept taken",
  "person.erased": "Person erased",
  "organisation.deleted": "Organisation deleted",
  "approval.asked": "Asked for a second person's yes",
  "approval.given": "Agreed as the second person",
  "approval.dropped": "Refused or took back an ask for two people",
  "api-token.made": "API token made",
  "api-token.revoked": "API token revoked",
  "api-token.refused": "API token refused",
};

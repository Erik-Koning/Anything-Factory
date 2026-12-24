// The tokens an admin makes for programs that reach their teams over the API (server/api-v1.ts), in the accounts
// database: only a hash of each, with what it may do, on which teams and until when (lib/connect/tokens.ts). Making one
// takes an authenticator code (app/account/tokens). A token never does more than its person may at that moment: each use
// reads them again, so a ban or a lost role ends what it reaches at once. Nor does it outlast their sign-in: where their
// organisation has its people sign in through it, a token stops a day after they last did, as a session of theirs does.
import { randomUUID } from "node:crypto";
import { type Grant, hashOf, makeToken, MAX_DAYS, type Scope, TOKEN } from "../../lib/connect/tokens.ts";
import { accessOf, type Viewer } from "./access.ts";
import { audit } from "./audit.ts";
import { config } from "./config.ts";
import { authDb } from "./db.ts";
import { organisationsNow } from "./organisations.ts";
import { memberships } from "./people.ts";
import { cameLately, requiringNow, signOnDue } from "./sign-on.ts";

export const MAX_TOKENS = 20;
// How long an expired one stays on its person's list.
const KEPT_DAYS = 30;

interface TokenDoc {
  _id: string;
  userId: string;
  name: string;
  hash: string;
  scopes: Scope[];
  teams: string[];
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  usedFrom: string | null;
}
export interface ApiToken extends Grant {
  id: string;
  createdAt: string;
  usedAt: string | null;
  usedFrom: string | null;
}
export interface Bearer {
  token: ApiToken;
  // Its person, as a session of theirs that owes nothing would be.
  person: Viewer & { name: string; email: string };
}

const collection = () => authDb().collection<TokenDoc>("api_tokens");
// What the page says when the site's database user may not use them (db.ts notGranted): a new installation's user is
// given all of it, one from before the API isn't.
export const tokensNotGranted = (): string =>
  `This site can't keep API tokens yet: its database user may not use api_tokens in ${config().authDatabase}. Whoever runs the site gives it find, insert, update and remove there, as web/README.md says under Atlas. Nothing else here needs it.`;
let indexed: Promise<unknown> | null = null;
export const ensureIndexes = (): Promise<unknown> =>
  (indexed ??= Promise.all([
    collection().createIndex({ hash: 1 }, { unique: true }),
    collection().createIndex({ userId: 1 }),
    collection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: KEPT_DAYS * 86_400 }),
  ]).catch(() => {}));

const shown = ({ _id, name, scopes, teams, createdAt, expiresAt, usedAt, usedFrom }: TokenDoc): ApiToken => ({
  id: _id,
  name,
  scopes,
  teams,
  createdAt: createdAt.toISOString(),
  expiresAt: expiresAt.toISOString(),
  usedAt: usedAt?.toISOString() ?? null,
  usedFrom,
});

export const tokensOf = async (userId: string): Promise<ApiToken[]> => (await collection().find({ userId }).sort({ createdAt: -1 }).toArray()).map(shown);

// Makes one, already checked (grantProblem): the token itself, which nothing keeps. Null when its person has MAX_TOKENS.
export async function makeApiToken(
  userId: string,
  ask: { name: string; scopes: Scope[]; teams: string[]; days: number },
  now = new Date()
): Promise<string | null> {
  await ensureIndexes();
  if ((await collection().countDocuments({ userId, expiresAt: { $gt: now } })) >= MAX_TOKENS) return null;
  const token = makeToken();
  await collection().insertOne({
    _id: randomUUID(),
    userId,
    name: ask.name,
    hash: hashOf(token),
    scopes: ask.scopes,
    teams: ask.teams,
    createdAt: now,
    expiresAt: new Date(now.getTime() + Math.min(ask.days, MAX_DAYS) * 86_400_000),
    usedAt: null,
    usedFrom: null,
  });
  return token;
}

// Revokes one of the person's own: its name, or null when there's none.
export async function revokeApiToken(userId: string, id: string): Promise<string | null> {
  return (await collection().findOneAndDelete({ _id: id, userId }))?.name ?? null;
}

async function personOf(userId: string): Promise<Bearer["person"] | null> {
  // Lazily, as machines.ts does: auth.ts reaches the modules this one is used beside.
  const { auth, isAdminRole } = await import("./auth.ts");
  const context = await auth().$context;
  const [user, rows, above] = await Promise.all([
    context.internalAdapter.findUserById(userId) as Promise<{ name: string; email: string; role?: string | null; banned?: boolean | null } | null>,
    memberships({ userId }),
    organisationsNow(),
  ]);
  if (!user || user.banned === true) return null;
  const admin = isAdminRole(user.role);
  const among = above.length && !admin ? await requiringNow() : [];
  const due = among.length ? signOnDue({ email: user.email, admin }, await cameLately(userId, among), among) : null;
  return {
    userId,
    name: user.name,
    email: user.email,
    admin,
    secondFactor: true,
    twoFactor: true,
    ipConfirmed: true,
    ipCheck: true,
    authenticatorDue: false,
    ...(due ? { signOnDue: due.name } : {}),
    ...accessOf(userId, rows, above),
  };
}

// Who a token is for, or null: not one, revoked, expired, or its person is gone or banned.
export async function bearerOfToken(token: string, ip: string | null, now = new Date()): Promise<Bearer | null> {
  if (!TOKEN.test(token)) return null;
  const doc = await collection().findOne({ hash: hashOf(token), expiresAt: { $gt: now } });
  const person = doc && (await personOf(doc.userId));
  if (!doc || !person) return null;
  // When it was last used, to the minute.
  if (!doc.usedAt || now.getTime() - doc.usedAt.getTime() > 60_000 || doc.usedFrom !== ip)
    await collection().updateOne({ _id: doc._id }, { $set: { usedAt: now, usedFrom: ip } });
  return { token: shown(doc), person };
}

export const auditToken = (
  person: { userId: string; email: string },
  entry: Pick<Parameters<typeof audit>[0], "action" | "outcome" | "team" | "organisation" | "target" | "detail">,
  from: { ip: string | null; userAgent: string | null }
): Promise<void> => audit({ ...entry, userId: person.userId, email: person.email, ...from });

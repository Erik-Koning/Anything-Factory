// The indexes Better Auth's MongoDB adapter doesn't make: every request finds its session by token, every sign-in its
// person by address, every passkey sign-in its credential, every rate limit its key. Without them each is a scan of
// the whole collection. Expired sessions and verifications (sign-in links, two-factor steps) go by MongoDB's own expiry
// too. Made once per process, in the background: a database user that may not make indexes leaves sign-in slower,
// never broken.
import type { Db, IndexDescription } from "mongodb";

export const AUTH_INDEXES: Record<string, IndexDescription[]> = {
  user: [{ key: { email: 1 }, unique: true }],
  session: [{ key: { token: 1 }, unique: true }, { key: { userId: 1 } }, { key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
  account: [{ key: { userId: 1 } }, { key: { providerId: 1, accountId: 1 } }],
  verification: [{ key: { identifier: 1 } }, { key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
  passkey: [{ key: { userId: 1 } }, { key: { credentialID: 1 }, unique: true }],
  twoFactor: [{ key: { userId: 1 } }],
  // Unique: two first requests at once make one record between them (the limiter retries the one that loses), so a
  // burst can't make many records that each count up to the limit.
  rateLimit: [{ key: { key: 1 }, unique: true }],
};

// The same for what an organisation's own sign-in and directory keep (sign-on.ts): made when one is first set up, so an
// installation without has none of these collections. Each unique one is what stops two requests at once from a
// directory making someone twice. (Someone the directory gave no id of its own has no externalIdKey.)
const one = (field: string): IndexDescription => ({ key: { [field]: 1 }, unique: true });
const oneIfAny = (field: string): IndexDescription => ({ ...one(field), partialFilterExpression: { [field]: { $type: "string" } } });
export const SIGN_ON_INDEXES: Record<string, IndexDescription[]> = {
  // A domain is proven by one organisation at most.
  sign_on: [oneIfAny("directory.digest"), { ...one("proven"), partialFilterExpression: { "proven.0": { $exists: true } } }],
  sign_on_people: [{ key: { userId: 1 } }, { key: { organisation: 1 } }],
  ssoProvider: [one("providerId")],
  scimConnectionBinding: [one("connectionKey")],
  scimSubject: [one("userId")],
  scimIdentityTombstone: [one("externalIdKey")],
  scimUser: [one("connectionUserKey"), one("userNameKey"), oneIfAny("externalIdKey"), { key: { userId: 1 } }],
  scimGroup: [{ key: { connectionId: 1 } }],
  scimGroupMember: [one("membershipKey"), { key: { groupId: 1 } }, { key: { scimUserId: 1 } }],
  scimProjectionGrant: [{ key: { userId: 1 } }],
};

const make = (db: Db, all: Record<string, IndexDescription[]>): Promise<void> =>
  Promise.all(
    Object.entries(all).map(([collection, indexes]) =>
      db
        .collection(collection)
        .createIndexes(indexes)
        .catch((error: unknown) => console.warn(`auth: indexes on ${collection} not made:`, (error as Error).message))
    )
  ).then(() => {});

let made: Promise<void> | null = null;
export const ensureAuthIndexes = (db: Db): Promise<void> => (made ??= make(db, AUTH_INDEXES));
export const ensureSignOnIndexes = (db: Db): Promise<void> => make(db, SIGN_ON_INDEXES);

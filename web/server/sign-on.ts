// How an organisation's people sign in: with the company's own identity provider (OpenID Connect or SAML, through
// Better Auth's SSO add-on), and who they are kept by its directory (SCIM, through its SCIM add-on). An organisation's
// settings are here, one document each in the accounts database's `sign_on`; the provider itself is Better Auth's
// `ssoProvider`. Off until an organisation sets it up: without one, nothing here is asked.
//
// What an organisation may say about an account goes as far as the domains it has proven are its own (a TXT record in
// their DNS), and never to the installation's admins: they sign in as they always have, whatever any provider or
// directory says, so the operator can't be locked out, nor signed in as. Nor does a provider vouch for more than its own
// organisation: someone who has a part elsewhere here too is signed in through it only once they've said it may, from a
// session they opened another way.
import { createHash, randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { cache } from "react";
import type { SCIMOptions } from "@better-auth/scim";
import type { SSOOptions } from "@better-auth/sso";
import { APIError } from "better-auth/api";
import { ObjectId } from "mongodb";
import { Refused } from "../../lib/tasks/model.ts";
import { hasRole, type Organisation } from "../../lib/tasks/organisation.ts";
import { audit } from "./audit.ts";
import { ensureSignOnIndexes } from "./auth-indexes.ts";
import { authDb, notGranted } from "./db.ts";
import { providerOf } from "./leftovers.ts";
import { changeOrganisation, dropPerson, organisationsNow } from "./organisations.ts";
import { directorySays, dropRoles, hasPartElsewhere, partElsewhere } from "./places.ts";
import { type Membership, memberships } from "./people.ts";

export interface OwnDomain {
  domain: string;
  // What the TXT record at `RECORD`.<domain> must say.
  token: string;
  verifiedAt: Date | null;
}
export interface SignOn {
  _id: string;
  domains: OwnDomain[];
  provider: { kind: "oidc" | "saml"; issuer: string; at: Date } | null;
  // Everyone with an address in the proven domains signs in through the provider, and no other way.
  required: boolean;
  // The role someone has on all the organisation's teams once they come in through the provider or the directory: null
  // leaves them in no organisation until an admin puts them there.
  joinAs: string | null;
  // The directory's groups that are this organisation's, by the group's short name here: the directory says who's in.
  groups: Record<string, string>;
  // The key the directory presents: only its digest is kept.
  directory: { digest: string; at: Date; usedAt: Date | null } | null;
  // Counted up with each change, so two at once don't undo each other; and the domains that are proven, which one index
  // keeps to one organisation each.
  version?: number;
  proven?: string[];
}

export const NONE = (id: string): SignOn => ({ _id: id, domains: [], provider: null, required: false, joinAs: null, groups: {}, directory: null });
const collection = () => authDb().collection<SignOn>("sign_on");
export const signOnOf = async (id: string): Promise<SignOn> => (await collection().findOne({ _id: id })) ?? NONE(id);

// The role whoever joins gets: null too when it's one the organisation has no more, since any other might allow more
// than its admin chose. Its Sign-on page says so (joinsBroken).
export const joinRole = (s: Pick<SignOn, "joinAs">, o: Pick<Organisation, "roles">): string | null =>
  s.joinAs !== null && hasRole(o, s.joinAs) ? s.joinAs : null;
export const joinsBroken = (s: Pick<SignOn, "joinAs">, o: Pick<Organisation, "roles">): boolean => s.joinAs !== null && !hasRole(o, s.joinAs);

// Makes `change` to an organisation's settings as they stand, tried again when someone else changed them first.
export async function changeSignOn(id: string, change: (draft: SignOn) => void): Promise<SignOn> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = await collection().findOne({ _id: id });
    const next = structuredClone(now ?? NONE(id));
    change(next);
    if (next.required && (!next.provider || !next.domains.some((d) => d.verifiedAt)))
      throw new Refused("Everyone must sign in through it: stop requiring that first, or nobody of yours could sign in.");
    next.version = (now?.version ?? 0) + 1;
    next.proven = provenDomains(next);
    const as = now?.version === undefined ? { version: { $exists: false } } : { version: now.version };
    try {
      if (!now) await collection().insertOne(next);
      if (!now || (await collection().replaceOne({ _id: id, ...as }, next)).matchedCount === 1) return next;
    } catch (error) {
      const { code, keyPattern } = error as { code?: number; keyPattern?: object };
      if (code !== 11000) throw error;
      if (Object.hasOwn(keyPattern ?? {}, "proven")) throw new Refused("One of its domains is another organisation's already.");
    }
  }
  throw new Refused("Someone else is changing how it signs in: try again.");
}

// --- Domains ----------------------------------------------------------------------------------------------------------

export const RECORD = "_anything-factory";
export const recordOf = (d: Pick<OwnDomain, "token">): string => `anything-factory=${d.token}`;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const domainOf = (email: string): string => email.slice(email.lastIndexOf("@") + 1).toLowerCase();
// The proven domains alone; an address in one of its subdomains is that subdomain's own to prove.
export const provenDomains = (s: Pick<SignOn, "domains">): string[] => s.domains.filter((d) => d.verifiedAt).map((d) => d.domain);
export const owns = (s: Pick<SignOn, "domains">, email: string): boolean => provenDomains(s).includes(domainOf(email));

export async function addDomain(id: string, typed: string): Promise<OwnDomain> {
  const domain = typed.trim().toLowerCase().replace(/^@/, "");
  if (!DOMAIN.test(domain)) throw new Refused("A domain, as in the addresses of your people: example.com.");
  const added: OwnDomain = { domain, token: randomBytes(18).toString("base64url"), verifiedAt: null };
  await changeSignOn(id, (s) => {
    if (s.domains.some((d) => d.domain === domain)) throw new Refused(`${domain} is here already.`);
    if (s.domains.length >= 20) throw new Refused("An organisation has at most 20 domains.");
    s.domains.push(added);
  });
  return added;
}

// Looks for the record that proves a domain is the organisation's. One domain is one organisation's at most.
export async function proveDomain(id: string, domain: string, lookUp: (name: string) => Promise<string[][]> = resolveTxt): Promise<void> {
  const own = (await signOnOf(id)).domains.find((d) => d.domain === domain);
  if (!own) throw new Refused("No such domain here.");
  const other = await collection().findOne({ _id: { $ne: id }, domains: { $elemMatch: { domain, verifiedAt: { $ne: null } } } });
  if (other) throw new Refused(`${domain} is another organisation's already.`);
  await ensureSignOnIndexes(authDb());
  const name = `${RECORD}.${domain}`;
  const records = await lookUp(name).catch(() => [] as string[][]);
  if (!records.some((parts) => parts.join("").trim() === recordOf(own)))
    throw new Refused(`There's no such record at ${name} yet. A new one can take an hour to show; try again then.`);
  await changeSignOn(id, (s) => {
    for (const d of s.domains) if (d.domain === domain) d.verifiedAt = new Date();
  });
}

// --- Who must sign in through their organisation -----------------------------------------------------------------------

// The organisations that require it, read once per request, and not at all where there's no organisation.
export const requiring = cache(requiringNow);
export async function requiringNow(): Promise<{ id: string; name: string; domains: string[] }[]> {
  const above = await organisationsNow();
  if (!above.length) return [];
  const all = await collection().find({ required: true }).toArray();
  return all.flatMap((s) => {
    const o = above.find((one) => one.id === s._id);
    return o ? [{ id: o.id, name: o.name, domains: provenDomains(s) }] : [];
  });
}
// The organisation whose own sign-in this session still owes, or null: `via` is the organisation the session came
// through. Never an installation's admin.
export function signOnDue(
  person: { email: string; admin: boolean },
  via: string | null | undefined,
  among: readonly { id: string; name: string; domains: string[] }[]
): { id: string; name: string } | null {
  if (person.admin) return null;
  const theirs = among.find((o) => o.domains.includes(domainOf(person.email)));
  return theirs && theirs.id !== via ? { id: theirs.id, name: theirs.name } : null;
}
// --- Who a provider may sign in -----------------------------------------------------------------------------------------

// What's kept of someone's sign-ins through an organisation: when they last came through it, and that they let it sign
// them in though they've a part elsewhere (`linked`: the provider it had then; another one asks them again).
interface Came {
  _id: string;
  userId: string;
  organisation: string;
  at?: Date;
  linked?: Date | null;
}
const came = () => authDb().collection<Came>("sign_on_people");
const cameId = (userId: string, organisation: string): string => `${userId}:${organisation}`;
export async function cameThrough(userId: string, organisation: string, at = new Date()): Promise<void> {
  await came().updateOne({ _id: cameId(userId, organisation) }, { $set: { userId, organisation, at } }, { upsert: true });
}
// The organisation whose own sign-in they came through in the last day, of `among`: as good as a session's, for what they
// do without a browser (api-tokens.ts).
export async function cameLately(userId: string, organisations: readonly { id: string }[], now = Date.now()): Promise<string | null> {
  const since = new Date(now - SIGN_ON_HOURS * 3_600_000);
  const row = organisations.length && (await came().findOne({ userId, organisation: { $in: organisations.map((o) => o.id) }, at: { $gt: since } }));
  return row ? row.organisation : null;
}
export async function letSignIn(userId: string, organisation: string, may: boolean): Promise<void> {
  const { provider } = await signOnOf(organisation);
  if (may && !provider) throw new Refused("That organisation has no sign-in of its own.");
  await came().updateOne(
    { _id: cameId(userId, organisation) },
    { $set: { userId, organisation, linked: may ? (provider?.at ?? null) : null } },
    { upsert: true }
  );
}
// Whether `organisation`'s provider may sign them in: it's the only place they've a part in here, or they said it may.
export async function vouchesFor(
  userId: string,
  organisation: string,
  { above, roles }: { above?: readonly Organisation[]; roles?: readonly Pick<Membership, "team">[] } = {}
): Promise<boolean> {
  const all = above ?? (await organisationsNow());
  const o = all.find((one) => one.id === organisation);
  if (!o) return false;
  if (!hasPartElsewhere(userId, o, all, roles ?? (await memberships({ userId })))) return true;
  const linked = (await came().findOne({ _id: cameId(userId, organisation) }))?.linked;
  return Boolean(linked) && linked?.getTime() === (await signOnOf(organisation)).provider?.at.getTime();
}
// The organisations whose sign-in could be this person's, by their address, for their account page: whether it may sign
// them in now, and whether they'd have to say so.
export async function signInsOf(person: { userId: string; email: string }): Promise<{ id: string; name: string; asks: boolean; linked: boolean }[]> {
  const above = await organisationsNow();
  if (!above.length) return [];
  const roles = await memberships({ userId: person.userId });
  const theirs = (
    await collection()
      .find({ provider: { $ne: null } })
      .toArray()
  ).filter((s) => owns(s, person.email));
  return Promise.all(
    theirs.flatMap((s) => {
      const o = above.find((one) => one.id === s._id);
      if (!o) return [];
      const asks = hasPartElsewhere(person.userId, o, above, roles);
      return [vouchesFor(person.userId, o.id, { above, roles }).then((linked) => ({ id: o.id, name: o.name, asks, linked }))];
    })
  );
}

// Whether the sign-in page offers a company's own. A database user from before there were any may not read them (web/README.md,
// Atlas): then there's none to offer, and everyone still signs in as they did.
export const anySignOn = async (): Promise<boolean> =>
  (await collection()
    .countDocuments({ provider: { $ne: null } }, { limit: 1 })
    .catch((error: unknown) => (notGranted(error) ? 0 : Promise.reject(error)))) > 0;

// A session from a company's sign-in lasts a day: without a directory to say who left, that's how long someone who was
// removed there could stay.
export const SIGN_ON_HOURS = 24;
export const signOnOver = (session: { signOn?: string | null; createdAt: Date | string }, now = Date.now()): boolean =>
  Boolean(session.signOn) && now - new Date(session.createdAt).getTime() > SIGN_ON_HOURS * 3_600_000;

// --- What Better Auth's two add-ons ask ---------------------------------------------------------------------------------

export { providerOf };
export const organisationOfProvider = (providerId: string): string => providerId.replace(/^org-/, "");
type UserRow = {
  id: string;
  email: string;
  role?: string | null;
  banned?: boolean | null;
  banReason?: string | null;
};
const isAdmin = (user: UserRow): boolean => (user.role ?? "").split(",").includes("admin");
export const BY_DIRECTORY = "directory";
// The organisation that owns an address says whose it is: that confirms it, if nobody had, and a password the account was
// made with before goes. In whichever transaction it's called in.
export async function itsOwners(userId: string): Promise<void> {
  // Lazily: auth.ts, which these two reach, starts with this file.
  const [{ auth }, { forgetUnproven }] = await Promise.all([import("./auth.ts"), import("./accounts.ts")]);
  const { internalAdapter } = await auth().$context;
  await forgetUnproven(userId);
  if (!(await internalAdapter.findUserById(userId))?.emailVerified) await internalAdapter.updateUser(userId, { emailVerified: true });
}

export const SIGN_ON_PROBLEMS: Record<string, string> = {
  not_this_domain: "Your company's sign-in answered with an address that isn't one of its own domains here. Ask whoever runs Anything Factory there.",
  operator_account: "That account runs this installation: it signs in with a passkey, or a password and its authenticator's code.",
  weak_signature: "Your organisation's sign-in signs its answers with SHA-1, which isn't safe any more: whoever runs it can choose SHA-256.",
  left_the_directory: "Your organisation's directory says you've left. Ask whoever runs it.",
  link_first:
    "You've a part elsewhere here too, so your organisation's sign-in opens your account only once you say it may. Sign in another way, then allow it on your account page.",
};

export function ssoOptions(): SSOOptions {
  return {
    // Better Auth asks each time whether the provider's domains are proven: kept as syncProvider writes it.
    domainVerification: { enabled: true },
    providersLimit: 1000,
    saml: { enableInResponseToValidation: true, allowIdpInitiated: false, requireTimestamps: true, algorithms: { onDeprecated: "reject" } },
    resolveUser: async (input, { database }) => {
      const settings = await signOnOf(organisationOfProvider(input.providerId));
      const email = input.providerUser.email.toLowerCase();
      if (!owns(settings, email)) return { action: "reject", code: "not_this_domain" };
      const found = await database.findOne<UserRow>({ model: "user", where: [{ field: "email", value: email }] });
      if (found && isAdmin(found)) return { action: "reject", code: "operator_account" };
      if (found?.banned) return { action: "reject", code: "left_the_directory" };
      if (!found) return { action: "continue" };
      if (!(await vouchesFor(found.id, organisationOfProvider(input.providerId)))) return { action: "reject", code: "link_first" };
      return { action: "link", userId: found.id, profile: "preserve" };
    },
    provisionUser: async ({ user, provider }) => {
      const id = organisationOfProvider(provider.providerId);
      const settings = await signOnOf(id);
      if (settings.joinAs)
        await changeOrganisation(id, (o) => {
          const role = joinRole(settings, o);
          if (role) o.people[user.id] ??= role;
        }).catch((error: unknown) => console.error(`sign-on: ${id}:`, error));
    },
    provisionUserOnEveryLogin: true,
    organizationProvisioning: { disabled: true },
  };
}

// Whether a SAML answer names a signature or digest weaker than SHA-256. The add-on is told to refuse those, and as of
// 1.7.20 looks only at an algorithm in the address, which an answer that's posted doesn't have.
export function weaklySigned(answer: string): boolean {
  const xml = Buffer.from(answer, "base64").toString("utf8");
  const named = [...xml.matchAll(/<(?:[\w-]+:)?(?:SignatureMethod|DigestMethod)\b[^>]*?\bAlgorithm\s*=\s*["']([^"']*)["']/g)].map((m) => m[1] ?? "");
  return named.some((algorithm) => !/[#-]sha(256|384|512)$/.test(algorithm));
}

export const directoryDigest = (key: string): string => createHash("sha256").update(key).digest("hex");
// A new key for the organisation's directory, shown the once; the one before it stops working.
export async function newDirectoryKey(id: string): Promise<string> {
  const key = `a6gd_${randomBytes(32).toString("base64url")}`;
  await ensureSignOnIndexes(authDb());
  await changeSignOn(id, (s) => {
    s.directory = { digest: directoryDigest(key), at: new Date(), usedAt: null };
  });
  return key;
}

export function scimOptions(): SCIMOptions {
  // Whose directory each change comes from, by the transaction it's made in: the add-on asks about someone's place in the
  // organisation, then about their account, and says of the second only where they still are.
  const from = new WeakMap<object, string>();
  return {
    connections: [],
    compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } },
    authentication: {
      verifyBearerToken: async ({ token }) => {
        const settings = token.startsWith("a6gd_") ? await collection().findOne({ "directory.digest": directoryDigest(token) }) : null;
        if (!settings?.directory) return null;
        const five = new Date(Date.now() - 5 * 60_000);
        if (!settings.directory.usedAt || settings.directory.usedAt < five)
          await collection().updateOne({ _id: settings._id, "directory.digest": settings.directory.digest }, { $set: { "directory.usedAt": new Date() } });
        return {
          connection: { id: providerOf(settings._id), provisioningDomainId: settings._id },
          credentialId: settings.directory.digest.slice(0, 16),
          scopes: ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"],
        };
      },
    },
    identity: {
      // A proven domain is what makes an address theirs to link; anything else is refused in words its admin reads in
      // the directory's own log.
      resolveUser: async ({ provisioningDomainId, resource }, { database }) => {
        const email = resource.primaryEmail.toLowerCase();
        if (!owns(await signOnOf(provisioningDomainId), email)) throw notTheirs(email);
        const found = await database.findOne<UserRow>({ model: "user", where: [{ field: "email", value: email }] });
        if (found && isAdmin(found)) throw new APIError("CONFLICT", { message: `${email} runs this installation, and no directory manages it.` });
        if (!found) return { action: "create" };
        await itsOwners(found.id);
        return { action: "link", userId: found.id, profile: "preserve" };
      },
      // Someone the directory turned off or deleted can't sign in any more, by any way in, and their Macs' keys stop
      // working (machines.ts asks the same mark); the add-on ends their sessions with it. Back in the directory, they
      // may again, unless an admin banned them here too. Only while their address is in a domain the organisation has
      // proven: one it lost since isn't its to shut out.
      reconcileUser: async ({ userId, active, sources }, { database }) => {
        const where = [{ field: "id", value: userId }];
        const user = await database.findOne<UserRow>({ model: "user", where });
        if (!user) return;
        const asking = from.get(database);
        await addressStays(user, asking ?? sources[0]?.provisioningDomainId);
        if (isAdmin(user)) return;
        const organisations = new Set([...sources.map((source) => source.provisioningDomainId), ...(asking ? [asking] : [])]);
        const settings = await Promise.all([...organisations].map((id) => signOnOf(id)));
        const theirs = settings.some((s) => owns(s, user.email));
        // The directory may change an address too, and only to another of its own.
        if (active && !theirs) throw notTheirs(user.email);
        if (!theirs) return;
        const off = !active && user.banned !== true;
        const on = active && user.banned === true && user.banReason === BY_DIRECTORY;
        if (!off && !on) return;
        await database.update({ model: "user", where, update: off ? { banned: true, banReason: BY_DIRECTORY } : { banned: false, banReason: null } });
        const said = off ? "their organisation's directory removed them" : "back in their organisation's directory";
        await audit({
          action: off ? "person.banned" : "person.unbanned",
          outcome: "ok",
          userId: null,
          email: null,
          ip: null,
          userAgent: null,
          target: user.email,
          organisation: asking ?? sources[0]?.provisioningDomainId ?? null,
          detail: said,
          trail: said,
        });
      },
    },
    projection: {
      roles: {
        map: async ({ provisioningDomainId, source }) => {
          const { groups } = await signOnOf(provisioningDomainId);
          const name = source.displayName.trim().toLowerCase();
          return Object.entries(groups).flatMap(([group, theirs]) => (theirs.trim().toLowerCase() === name ? [group] : []));
        },
        exists: async ({ provisioningDomainId, role }) => Object.hasOwn((await signOnOf(provisioningDomainId)).groups, role),
      },
      // The directory's word on who's in the organisation, and in which of the groups it's asked about. The other
      // groups are the organisation's own.
      reconcileUser: async ({ provisioningDomainId, userId, active, grants }, { database }) => {
        from.set(database, provisioningDomainId);
        const settings = await signOnOf(provisioningDomainId);
        const { groups } = settings;
        const inThese = new Set(active ? grants.map((g) => g.role) : []);
        const place = (draft: Organisation): void => {
          const role = joinRole(settings, draft);
          if (active && role) draft.people[userId] ??= role;
          for (const id of Object.keys(groups)) {
            const group = draft.groups[id];
            if (group) group.people = [...group.people.filter((p) => p !== userId), ...(inThese.has(id) ? [userId] : [])];
          }
        };
        const o = (await organisationsNow()).find((one) => one.id === provisioningDomainId);
        if (!o) return;
        await directorySays(o.id, active ? place : (draft) => dropPerson(draft, userId));
        // Out of it, they're out of its teams too, whoever gave them a role there.
        if (!active) await dropRoles(userId, o.teams);
      },
    },
  };
}
// A directory changes the address of an account it made, and whoever has the new address's mail can sign in by it: so not
// once that would open more than the directory's own organisation. `user` is as the directory's change would leave it, and
// what's read here, outside its transaction, as it was.
async function addressStays(user: UserRow, organisation: string | undefined): Promise<void> {
  const was = await authDb()
    .collection<{ email: string }>("user")
    .findOne({ _id: new ObjectId(user.id) });
  if (!was || was.email === user.email) return;
  const all = await organisationsNow();
  const o = all.find((one) => one.id === organisation);
  if (isAdmin(user) || !o || (await partElsewhere(user.id, o, all)))
    throw new APIError("CONFLICT", {
      message: `${was.email} has a part elsewhere here, so whoever runs the installation changes that address, not a directory.`,
    });
}
const notTheirs = (email: string): APIError =>
  new APIError("BAD_REQUEST", { message: `${email} isn't in a domain this organisation has proven is its own (its Sign-on page).` });

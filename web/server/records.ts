// What the installation holds of an organisation and of a person: a copy of it, and its deletion. The task graphs keep
// people by ids alone, and so does the audit trail (trail.ts), so taking away someone's account and the name on their
// record of each team is what erases them, and the trail still checks out. The callers check who may (viewer.ts) and
// ask for a code; scripts and tests call these as they are.
import { type Collection, type Filter, ObjectId } from "mongodb";
import type { Organisation } from "../../lib/tasks/organisation.ts";
import type { Account } from "./accounts.ts";
import { mayChange, type Viewer } from "./access.ts";
import { config } from "./config.ts";
import { authDb, graphDb } from "./db.ts";
import { Refused, teamDoc } from "./factory.ts";
import { dropWhatWasUnder } from "./leftovers.ts";
import { changeOrganisation, dropOrganisation, dropPerson, organisationsNow, peopleOf, tryChange } from "./organisations.ts";
import { memberships } from "./people.ts";
import { partElsewhere } from "./places.ts";
import { owns, signOnOf } from "./sign-on.ts";
import { NAMED_BY_PEOPLE, organisationChain, sharedTrail, trailOf, trailWritten } from "./trail.ts";
import { quietSince } from "./views.ts";

type Row = Record<string, unknown> & { _id: string };
type Where = Record<string, unknown>;
// A collection of either database, asked by whatever its documents have: Better Auth's ids aren't text, the app's are.
const over = (docs: Collection<Row>) => ({
  find: (where: Where, projection: Record<string, 0 | 1> = {}) => docs.find(where as Filter<Row>, { projection }),
  one: (where: Where) => docs.findOne(where as Filter<Row>),
  change: (where: Where, change: { $set: Where; $inc?: { version: number } }) => docs.updateMany(where as Filter<Row>, change as never),
  drop: async (where: Where): Promise<number> => (await docs.deleteMany(where as Filter<Row>)).deletedCount,
});
const accounts = (name: string) => over(authDb().collection<Row>(name));
const graph = (name: string) => over(graphDb().collection<Row>(name));
// An account's id as Better Auth's collections have it, and as the app's own do.
const idsOf = (userId: string): unknown[] => (ObjectId.isValid(userId) ? [userId, new ObjectId(userId)] : [userId]);

// A team's records in the task graphs' database, one collection each, every document with its team; not the secrets
// sealed for its Mac, which nobody can read here.
const TEAM_RECORDS = ["tasks", "requests", "stakeholders", "cycles", "controls", "decisions", "usage", "machines"] as const;

// --- A person ----------------------------------------------------------------------------------------------------------

// Whether `viewer` answers in `o` for the whole of someone's account (their sign-ins, sessions, machines and tokens, and
// erasing it): the installation's admin does; an organisation only for an address in a domain it has proven, of someone who
// has no part elsewhere here, and never for whoever runs the installation. What `o` itself holds of someone is its own.
export async function answersFor(
  viewer: Pick<Viewer, "admin">,
  person: Pick<Account, "id" | "email" | "admin">,
  o: Organisation,
  all: readonly Organisation[]
): Promise<boolean> {
  return viewer.admin || (!person.admin && owns(await signOnOf(o.id), person.email) && !(await partElsewhere(person.id, o, all)));
}
// Why `viewer` may not erase someone from `o`'s page, or null. `answers`: answersFor.
export function eraseProblem(viewer: Viewer, person: Pick<Account, "id" | "email" | "admin">, o: Organisation, answers: boolean): string | null {
  if (person.id === viewer.userId) return "You can't erase yourself: another admin does.";
  if (person.admin) return `${person.email} runs this installation: create-admin on the operator's machine takes that away first.`;
  if (!mayChange(viewer, o, person.id)) return `${person.email} may do more here than you, so only an admin of the organisation erases them.`;
  if (!answers)
    return `${person.email} isn't ${o.name}'s alone (an address in a domain it has proven, with no part elsewhere here), so only the installation's admin erases the account. You can take them out of ${o.name}.`;
  return null;
}

// Everything kept of a person, for them to have: never a password's hash, a key or a token. Without `whole` (who asks
// doesn't answer for their account: answersFor) only what this organisation holds of them: their role, their groups and
// what they did there, not where from.
export async function personRecords(person: Account, o: Organisation, whole: boolean): Promise<Record<string, unknown>> {
  const ids = idsOf(person.id);
  const theirs = async (name: string, projection: Record<string, 1>): Promise<Row[]> =>
    accounts(name)
      .find({ userId: { $in: ids } }, { _id: 0, ...projection })
      .toArray();
  const organisations = (await organisationsNow()).filter((one) => (whole || one.id === o.id) && peopleOf(one).includes(person.id));
  const roles = (await memberships({ userId: person.id })).filter((m) => whole || o.teams.includes(m.team));
  const teams = [...new Set([...roles.map((m) => m.team), ...organisations.flatMap((one) => one.teams)])].sort();
  const onTeams = await Promise.all(
    teams.map(async (team) => {
      const records = await graph("stakeholders")
        .find({ team, $or: [{ userId: person.id }, { email: person.email }] }, { _id: 0, key: 0 })
        .toArray();
      const from = records.map((r) => r["id"]);
      const requests = from.length
        ? await graph("requests")
            .find({ team, from: { $in: from } }, { _id: 0 })
            .toArray()
        : [];
      return { team, records, requests };
    })
  );
  const events = await accounts("audit")
    .find(
      {
        $or: [{ userId: person.id }, { email: person.email }],
        ...(whole ? {} : { $and: [{ $or: [{ organisation: o.id }, { team: { $in: o.teams } }] }] }),
      },
      { _id: 0, sessionId: 0, expiresAt: 0, ...(whole ? {} : { ip: 0, userAgent: 0 }) }
    )
    .sort({ at: 1 })
    .toArray();
  return {
    of: person.email,
    at: new Date().toISOString(),
    account: { id: person.id, name: person.name, email: person.email, banned: person.banned },
    organisations: organisations.map((one) => ({
      id: one.id,
      name: one.name,
      role: one.people[person.id] ?? null,
      groups: Object.values(one.groups).flatMap((g) => (g.people.includes(person.id) ? [g.name] : [])),
    })),
    teams: roles.map(({ team, role, label, at }) => ({ team, role, label, at })),
    onTeams: onTeams.filter((t) => t.records.length),
    ...(whole
      ? {
          signsInWith: await theirs("account", { providerId: 1, createdAt: 1 }),
          passkeys: await theirs("passkey", { name: 1, createdAt: 1 }),
          sessions: await theirs("session", { createdAt: 1, expiresAt: 1, ipAddress: 1, userAgent: 1 }),
          addresses: await theirs("known_ips", { ip: 1, via: 1, confirmedAt: 1, lastSeenAt: 1 }),
          machines: await theirs("machines", { name: 1, createdAt: 1, lastSeenAt: 1 }),
          tokens: await theirs("api_tokens", { name: 1, scopes: 1, teams: 1, createdAt: 1, expiresAt: 1, usedAt: 1, usedFrom: 1 }),
          notifications: await theirs("notification_prefs", { modes: 1, muted: 1, reminder: 1, timeZone: 1, digestHour: 1 }),
          directory: await theirs("scimUser", { userName: 1, primaryEmail: 1, displayName: 1, serializedAttributes: 1 }),
        }
      : {}),
    events,
  };
}

export interface Erased {
  // What couldn't be removed, in words, for whoever asked to see to.
  left: string[];
}
// Erases a person: their account and all it holds, their part in every organisation and team, and their name and
// address on each team's record. What they wrote stays, as someone since erased; the trail keeps their account's id,
// which says nothing without the account.
export async function erasePerson(person: Account, but: string | null = null): Promise<Erased> {
  // First what may be refused: an organisation's right they're the last to hold. Every one is asked before any is changed,
  // so nothing has gone by then. `but`: an organisation that's being deleted with them.
  const theirs = (await organisationsNow()).filter((o) => o.id !== but && peopleOf(o).includes(person.id));
  for (const o of theirs) await tryChange(o.id, (draft) => dropPerson(draft, person.id));
  for (const o of theirs) await changeOrganisation(o.id, (draft) => dropPerson(draft, person.id));
  await trailWritten();
  const ids = idsOf(person.id);
  const left: string[] = [];
  const try_ = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      console.error(`erasing a person: ${what}:`, (error as Error).message);
      left.push(what);
    }
  };
  const drop = (name: string, filter: Record<string, unknown> = { userId: { $in: ids } }) => try_(`their ${name}`, () => accounts(name).drop(filter));
  // Their ways in first, so nothing of theirs is made again behind it.
  for (const name of ["session", "account", "passkey", "twoFactor", "machine_links", "machines", "api_tokens"]) await drop(name);
  const directory = await accounts("scimUser")
    .find({ userId: { $in: ids } }, { _id: 1 })
    .toArray();
  if (directory.length) await drop("scimGroupMember", { scimUserId: { $in: directory.flatMap((d) => [d._id, String(d._id)]) } });
  for (const name of ["scimProjectionGrant", "scimUser", "scimSubject", "scimIdentityTombstone"]) await drop(name);
  for (const name of ["memberships", "sign_on_people", "known_ips", "ip_challenges", "notification_prefs", "notification_queue"]) await drop(name);
  for (const name of ["code_attempts", "request_counts", "notification_tests"]) await drop(name, { _id: { $regex: `^${person.id}(?![A-Za-z0-9])` } });
  await drop("magic_link_sends", { _id: person.email });
  await drop("verification", { $or: [{ identifier: person.email }, { value: { $regex: person.email.replace(/[^A-Za-z0-9]/g, "\\$&") } }] });
  await drop("approvals", { by: person.id });
  await try_("their name on their teams' records", () =>
    graph("stakeholders").change(
      { $or: [{ userId: person.id }, { email: person.email }] },
      { $set: { name: "Someone since erased", email: "", key: null, userId: null }, $inc: { version: 1 } }
    )
  );
  // The app's database user may only add to the audit log (web/README.md): where it can't change it, each event goes
  // when its time is up.
  try {
    await accounts("audit").change({ $or: [{ userId: person.id }, { email: person.email }] }, { $set: { email: null, ip: null, userAgent: null } });
    await accounts("audit").change({ target: person.email }, { $set: { target: null } });
    // What they named themselves may say who they are: a token, a passkey, a device.
    const address = person.email.replace(/[^A-Za-z0-9]/g, "\\$&");
    await accounts("audit").change(
      {
        $or: [
          { userId: person.id, action: { $regex: NAMED_BY_PEOPLE.source } },
          { userId: person.id, detail: { $regex: "^with the API token" } },
        ],
      },
      { $set: { target: null, detail: null } }
    );
    await accounts("audit").change({ detail: { $regex: address, $options: "i" } }, { $set: { detail: null } });
  } catch {
    left.push(`their address in the installation's audit log, whose events go after ${config().auditDays} days`);
  }
  await try_("their account", () => accounts("user").drop({ _id: { $in: ids } }));
  return { left };
}

// --- An organisation -----------------------------------------------------------------------------------------------------

// Everything an organisation has here, a line each: itself, its people, its own sign-in without its secret, and its
// teams' records. Its trails are their own files (its Audit trail page).
export async function* organisationRecords(o: Organisation, people: ReadonlyMap<string, Account>): AsyncGenerator<string> {
  const line = (collection: string, doc: unknown): string => JSON.stringify({ collection, doc });
  yield line("organisations", o);
  for (const id of peopleOf(o)) {
    const person = people.get(id);
    yield line("people", person ? { id, name: person.name, email: person.email, role: o.people[id] ?? null } : { id, name: null, email: null });
  }
  const signOn = await accounts("sign_on").one({ _id: o.id });
  if (signOn) {
    const { directory, ...rest } = signOn;
    yield line("sign_on", { ...rest, directory: directory ? { at: (directory as { at?: unknown }).at ?? null } : null });
  }
  for (const team of o.teams) {
    const settings = await graph("teams").one({ _id: team });
    if (settings) yield line("teams", settings);
    for (const { userId, role, label, at } of await memberships({ team })) yield line("memberships", { team, userId, role, label, at });
    for (const name of TEAM_RECORDS)
      for await (const { _id, ...doc } of graph(name).find({ team }, { key: 0 })) yield line(name, name === "usage" ? { id: _id, ...doc } : doc);
  }
}

// The teams of `o` a Mac still runs: their records would come back with its next report.
export async function stillRun(o: Organisation): Promise<string[]> {
  const docs = await Promise.all(o.teams.map((team) => teamDoc(team)));
  return o.teams.filter((_, i) => {
    const doc = docs[i];
    return doc && !quietSince(doc);
  });
}

export interface Deleted extends Erased {
  // Its trail's last entry, for the audit log: an export of the trail is checked against it afterwards.
  trail: string | null;
}
// Deletes an organisation: its roles, groups, rules, its own sign-in and its trail. With `records`, everything its teams
// have here and the accounts of its people who have no part elsewhere; without, its teams are in none, as before it. The
// organisation itself goes last, once all of it has: stopped half way, it's still there, and deleting it again finishes.
export async function deleteOrganisation(o: Organisation, records: boolean): Promise<Deleted> {
  if (records) {
    const running = await stillRun(o);
    if (running.length)
      throw new Refused(`A Mac still runs ${running.join(", ")}, and would write it all again. Unregister it there first, or keep the teams' records.`);
  }
  const left: string[] = [];
  const stuck: string[] = [];
  const try_ = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      console.error(`deleting organisation ${o.id}: ${what}:`, (error as Error).message);
      stuck.push(what);
    }
  };
  await trailWritten();
  const end = await trailOf(organisationChain(o.id)).head();
  const trail = end ? `its trail ended at entry ${end.seq}, ${end.hash}` : null;
  if (records) {
    const all = await organisationsNow();
    const { accountsOf } = await import("./accounts.ts");
    for (const [id, account] of await accountsOf(peopleOf(o)))
      if (!account.admin && !(await partElsewhere(id, o, all)))
        left.push(...(await erasePerson(account, o.id)).left.map((what) => what.replace(/^their/, "its people's")));
    for (const team of o.teams) {
      for (const name of [...TEAM_RECORDS, "sealed"]) await try_(`${team}'s ${name}`, () => graph(name).drop({ team }));
      await try_(`${team}'s counters`, () => graph("counters").drop({ _id: { $regex: `^${team}:` } }));
      await try_(`${team}'s settings`, () => graph("teams").drop({ _id: team }));
      // Which machine led it, and the form its data was in: a new team of that name begins without either.
      await try_(`${team}'s lease`, () => graph("leads").drop({ _id: team }));
      await try_(`${team}'s data version`, () => graph("data").drop({ _id: team }));
      for (const name of ["memberships", "notification_queue", "approvals"]) await try_(`${team}'s ${name}`, () => accounts(name).drop({ team }));
      // Part of its trail may be another organisation's, from when it was there: the chain stays whole for them.
      if (await sharedTrail(team, o.id, all)) left.push(`${team}'s audit trail, part of which another organisation keeps`);
      else
        await try_(`${team}'s audit trail`, async () => {
          await graph("trail").drop({ chain: team });
          await graph("trail_heads").drop({ _id: team });
          for (const name of ["trail_seen", "trail_parts"]) await accounts(name).drop({ _id: team });
        });
    }
  }
  stuck.push(...(await dropWhatWasUnder(o.id)));
  if (stuck.length)
    throw new Refused(
      `Not finished: ${[...new Set(stuck)].join("; ")} couldn't be deleted. ${o.name} is still here: delete it again to finish.${trail ? ` Its trail: ${trail}.` : ""}`
    );
  await dropOrganisation(o, !records);
  return { left: [...new Set(left)], trail };
}

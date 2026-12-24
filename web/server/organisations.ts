// The organisations above the teams (lib/tasks/organisation.ts), in the task graphs' database, where each team's Mac
// reads its own: which teams, groups, roles, rights and locked rules. Whoever calls this has checked who's asking
// (viewer.ts allowedIn); what may be stored is the factory's own check (organisation.ts changed).
import { cache } from "react";
import { Refused } from "../../lib/tasks/model.ts";
import { type MongoClientLike, organisationDocs, standing } from "../../lib/tasks/mongo.ts";
import {
  ADMIN_ROLE,
  changed,
  newOrganisation,
  type Organisation,
  organisationFrom,
  organisationOf,
  organisationProblem,
} from "../../lib/tasks/organisation.ts";
import { documentProof } from "../../lib/tasks/signed.ts";
import { digest, organisationChain, trailEvent } from "../../lib/tasks/trail.ts";
import { config } from "./config.ts";
import { controlSigningKey } from "./control-key.ts";
import { graphDb, mongo } from "./db.ts";
import { dropWhatWasUnder } from "./leftovers.ts";
import { endPart, NOBODY, organisationsChanged, sawOrganisations, toTrail, trailOf, trailWritten } from "./trail.ts";

export type { Organisation } from "../../lib/tasks/organisation.ts";

type Stored = Record<string, unknown> & { _id: string };
const collection = () => graphDb().collection<Stored>("organisations");
// A team is in one organisation at most: two moves of it at once can't leave it in both.
const ensureIndexes = (): Promise<unknown> =>
  collection()
    .createIndex({ teams: 1 }, { unique: true, partialFilterExpression: { "teams.0": { $exists: true } } })
    .catch((error: unknown) => console.warn("organisations: index not made:", (error as Error).message));
export { ensureIndexes as ensureOrganisationIndexes };

// Every organisation, read afresh: for what runs outside a request (the notifier, a machine's report). A database user
// that may not read them has none, as before there were any; but where the site has seen one, that would open to everyone
// what an organisation holds shut, so nothing is answered until the user may read them again.
export async function organisationsNow(): Promise<Organisation[]> {
  const docs = await organisationDocs((mongo() as unknown as MongoClientLike).db(config().a6gDatabase));
  if (docs) return standing(docs);
  if (await sawOrganisations())
    throw new Error(
      "This app's database user may no longer read the collection organisations: grant it again (web/README.md). Until then who may do what can't be told."
    );
  return [];
}
// The same, read once per request.
export const organisations = cache(organisationsNow);
export const organisation = async (id: string): Promise<Organisation | null> => (await organisations()).find((o) => o.id === id) ?? null;
export const organisationOfTeam = async (team: string): Promise<Organisation | null> => organisationOf(await organisations(), team);

// As it's kept: signed, version and all, so a Mac that takes only what this app signed takes this and nothing older.
function signed(doc: Stored): Stored {
  return { ...doc, proof: documentProof(doc, controlSigningKey()) };
}
const stored = ({ proof: _before, ...o }: Organisation): Stored => signed({ _id: o.id, ...o });

export async function createOrganisation(id: string, name: string): Promise<Organisation> {
  // Its version goes on from any that had the name before, which a team's Mac may still know.
  const made = { ...newOrganisation(id, name), version: Math.floor(Date.now() / 1000) };
  const problem = organisationProblem(made);
  if (problem) throw new Refused(problem);
  const taken = new Refused(`There's an organisation ${id} already.`);
  if ((await organisationsNow()).some((o) => o.id === id)) throw taken;
  // One of this name may have been deleted half way: nothing of its sign-in, directory or trail is this one's.
  const left = await dropWhatWasUnder(id);
  if (left.length) throw new Refused(`An organisation ${id} was here before, and ${left.join(", ")} of it couldn't be deleted: try again.`);
  await ensureIndexes();
  try {
    await collection().replaceOne({ _id: id, gone: true }, stored(made), { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw taken;
    throw error;
  }
  kept(null, made);
  return made;
}
// Its document's hash before and after, in its trail (trail.ts): who changed it is the entry beside it.
function kept(was: Organisation | null, now: Organisation): void {
  organisationsChanged();
  const hash = ({ proof: _proof, ...o }: Organisation): string => digest(o);
  const change = { does: was ? "organisation.changed" : "organisation.kept", before: was && hash(was), after: hash(now) };
  const event = trailEvent({ who: "code:site", where: "site", target: `organisation ${now.id}`, ...change });
  toTrail(async () => [{ chain: organisationChain(now.id), event }]);
}

type Change = (draft: Organisation) => void;
const LIVE = { gone: { $ne: true } };
const next = (now: Organisation, change: Change, byDirectory = false): Organisation => ({
  ...changed(now, change, undefined, { byDirectory }),
  version: now.version + 1,
});

// Makes `change` to an organisation as it stands now, tried again when someone else changed it first. A change its
// directory makes is never refused for leaving a right with too few to hold it: the right is shut then (places.ts says so).
export async function changeOrganisation(id: string, change: Change, { byDirectory = false } = {}): Promise<Organisation> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = organisationFrom(await collection().findOne({ _id: id, ...LIVE }));
    if (!now) throw new Refused("No such organisation.");
    const made = next(now, change, byDirectory);
    if ((await collection().replaceOne({ _id: id, version: now.version }, stored(made))).matchedCount === 1) {
      kept(now, made);
      return made;
    }
  }
  throw new Refused("Someone else is changing this organisation: try again.");
}
// Whether `change` would be taken, with nothing changed: for what's done to several things, and to all of them or none.
export async function tryChange(id: string, change: Change): Promise<void> {
  const now = organisationFrom(await collection().findOne({ _id: id, ...LIVE }));
  if (now) next(now, change);
}

// Puts a team in an organisation, or in none. A team is in one at most: it leaves the one it was in, with that one's
// groups, in the same moment as it joins the other, or not at all. What its trail says up to now stays with the one it
// leaves (trail.ts).
export async function moveTeam(team: string, to: string | null): Promise<void> {
  await ensureIndexes();
  await trailWritten();
  const end = await trailOf(team).head();
  let moved: [Organisation, Organisation][] = [];
  await mongo().withSession((session) =>
    session.withTransaction(async () => {
      moved = [];
      const all = (await collection().find(LIVE, { session }).toArray()).flatMap((doc) => organisationFrom(doc) ?? []);
      const target = all.find((o) => o.id === to);
      if (to !== null && !target) throw new Refused("No such organisation.");
      const leaves = all.filter((o) => o.id !== to && o.teams.includes(team));
      for (const o of leaves) moved.push([o, next(o, (draft) => dropTeam(draft, team))]);
      if (target && !target.teams.includes(team)) moved.push([target, next(target, (draft) => void (draft.teams = [...draft.teams, team].sort()))]);
      for (const [was, now] of moved) await collection().replaceOne({ _id: was.id, version: was.version }, stored(now), { session });
      await endPart(team, leaves[0]?.id ?? null, end, session);
    })
  );
  for (const [was, now] of moved) kept(was, now);
}
function dropTeam(draft: Organisation, team: string): void {
  draft.teams = draft.teams.filter((t) => t !== team);
  for (const group of Object.values(draft.groups)) {
    group.teams = group.teams.filter((t) => t !== team);
    // A budget is over its teams: with none left it holds nothing, and would refuse the last one's leaving.
    if (!group.teams.length) group.budget = null;
  }
}

// Takes an organisation away. While its teams go on (`leaveNote`), a note stays that it's gone, signed as it was: a Mac
// that takes only what this app signed lets go of its rules by that alone. What their trails say up to now is nobody's
// after, whichever organisation they join.
export async function dropOrganisation(o: Organisation, leaveNote: boolean): Promise<void> {
  const ends = await Promise.all(o.teams.map(async (team) => [team, await trailOf(team).head()] as const));
  await mongo().withSession((session) =>
    session.withTransaction(async () => {
      for (const [team, end] of ends) if (end) await endPart(team, NOBODY, end, session);
      if (leaveNote) await collection().replaceOne({ _id: o.id }, signed({ _id: o.id, gone: true, version: o.version + 1 }), { session });
      else await collection().deleteOne({ _id: o.id }, { session });
    })
  );
  organisationsChanged();
}

// Takes a person out of an organisation: their role, their groups, and any right they held by name. A right left with
// too few to use it is refused in words, as any change is.
export function dropPerson(draft: Organisation, userId: string): void {
  delete draft.people[userId];
  for (const group of Object.values(draft.groups)) group.people = group.people.filter((p) => p !== userId);
  for (const rule of Object.values(draft.rights)) rule.people = rule.people.filter((p) => p !== userId);
}

// The people an organisation has anything to do with, by their account's id.
export const peopleOf = (o: Organisation): string[] => [
  ...new Set([...Object.keys(o.people), ...Object.values(o.groups).flatMap((g) => g.people), ...Object.values(o.rights).flatMap((r) => r.people)]),
];
export { ADMIN_ROLE };

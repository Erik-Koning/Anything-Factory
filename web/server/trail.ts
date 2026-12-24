// The site's part of the audit trail (lib/tasks/trail.ts): what people do here to a team that keeps one goes in the
// team's, beside what its machines write, and what's an organisation's own and no team's goes in the organisation's. An
// installation with no organisation, whose teams don't ask for one, writes none of it.
//
// Nobody waits for it: an entry is put in after what it records, one at a time, tried again when the database doesn't
// answer, and one that can't be put in is said in the log and, by its number, in the trail. It holds ids only; whose they
// are is the accounts' (a person's address in the audit log, server/audit.ts, isn't copied here).
import type { ClientSession } from "mongodb";
import { type MongoClientLike, trailOver } from "../../lib/tasks/mongo.ts";
import { OPERATOR } from "../../lib/tasks/model.ts";
import { organisationOf, type Organisation } from "../../lib/tasks/organisation.ts";
import type { Store } from "../../lib/tasks/store.ts";
import {
  checkTrail,
  letGo,
  everyEntry,
  organisationChain,
  recorded,
  trailCheck,
  type TrailEntry,
  type TrailEvent,
  trailEvent,
  type TrailHead,
  type TrailReport,
  type TrailStore,
} from "../../lib/tasks/trail.ts";
import type { AuditEntry } from "./audit.ts";
import { config } from "./config.ts";
import { authDb, graphDb, mongo, underWay } from "./db.ts";
import { organisationsNow, peopleOf } from "./organisations.ts";

export type { TrailEntry, TrailReport } from "../../lib/tasks/trail.ts";
export { closeOf, csvHead, csvLine, everyEntry, organisationChain, reportWords } from "../../lib/tasks/trail.ts";

export const trailOf = (chain: string): TrailStore => trailOver((mongo() as unknown as MongoClientLike).db(config().a6gDatabase), chain);

// --- Whether one is kept ---------------------------------------------------------------------------------------------

// The organisations as they were a few seconds ago: asked for with every change made here.
const FRESH_MS = 5000;
let read: { at: number; client: unknown; organisations: Promise<Organisation[]> } | null = null;
function organisationsLately(): Promise<Organisation[]> {
  if (!read || read.client !== mongo() || Date.now() - read.at > FRESH_MS) {
    const organisations = organisationsNow();
    read = { at: Date.now(), client: mongo(), organisations };
    organisations.catch(() => (read = null));
  }
  return read.organisations;
}
// An organisation was just made or changed here.
export const organisationsChanged = (): void => void (read = null);

export async function keepsTrail(team: string): Promise<boolean> {
  if (organisationOf(await organisationsLately(), team)) return true;
  const doc = await graphDb()
    .collection<{ _id: string }>("teams")
    .findOne({ _id: team }, { projection: { trail: 1 } });
  return (doc as { trail?: unknown } | null)?.trail === true;
}

// --- Putting it in ---------------------------------------------------------------------------------------------------

const TRIES_MS = [0, 1000, 5000, 15_000];
const MOST_WAITING = 5000;
let last: Promise<void> = Promise.resolve();
let waiting = 0;
const missed = new Map<string, number>();

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms).unref());
async function put(chain: string, event: TrailEvent): Promise<void> {
  const trail = trailOf(chain);
  for (const [i, wait] of TRIES_MS.entries()) {
    if (wait) await pause(wait);
    try {
      const n = missed.get(chain) ?? 0;
      const events = n ? [trailEvent({ who: "code:site", where: "site", does: "trail.missed", detail: `${n}` }), event] : [event];
      // Tried again after it may have gone in all the same: once is enough.
      const entries = i && (await trail.has(event.id)) ? [] : await trail.append(events);
      missed.delete(chain);
      const entry = entries.at(-1);
      if (entry) await see(chain, entry);
      return;
    } catch (error) {
      if (i < TRIES_MS.length - 1) continue;
      missed.set(chain, (missed.get(chain) ?? 0) + 1);
      console.error("audit trail: not recorded:", chain, event.does, (error as Error).message);
    }
  }
}
// Puts what `make` says in `chain`, once everything before it is in; nothing when it says nothing. Never waited for, and
// never throws.
export function toTrail(make: () => Promise<{ chain: string; event: TrailEvent }[]>): void {
  if (waiting >= MOST_WAITING) return console.error("audit trail: too much is waiting to go in; one more isn't recorded");
  waiting++;
  last = last
    .then(async () => {
      for (const { chain, event } of await make()) await put(chain, event);
    })
    .catch((error: unknown) => console.error("audit trail: not recorded:", (error as Error).message))
    .finally(() => void waiting--);
}
// Once all that was done so far is in.
export const trailWritten = (): Promise<void> => last;
underWay.push(trailWritten);

// --- What goes in ----------------------------------------------------------------------------------------------------

// What a target may say of itself: a team, a task, an ask's or an organisation's id. An address is said by the account's
// id, and anything a person named (a passkey, a device, a token) not at all.
const PLAIN = /^[\w.:#/-]{1,80}$/;
export const NAMED_BY_PEOPLE = /^(passkey|device|machine|notifications|backup-codes|authenticator|api-token)/;
async function targetOf({ action, target }: Pick<AuditEntry, "action" | "target">): Promise<string | null> {
  if (!target || NAMED_BY_PEOPLE.test(action)) return null;
  if (!target.includes("@")) return PLAIN.test(target) ? target : null;
  return accountOf(target);
}
async function accountOf(address: string): Promise<string> {
  const account = await authDb()
    .collection("user")
    .findOne({ email: address.toLowerCase() }, { projection: { _id: 1 } });
  return account ? `person:${String(account._id)}` : "person:unknown";
}
// What changed, as the action says it for the trail; an address that's in it all the same is said by the account's id.
async function detailOf(said: string | null | undefined): Promise<string | null> {
  let text = said ?? "";
  for (const address of new Set(text.match(/[^\s@,;:<>()"“”]+@[^\s@,;:<>()"“”]+/g))) text = text.replaceAll(address, await accountOf(address));
  return text || null;
}
// What someone did here, as the audit log has it, in the trail of the team it was done to, of the organisation it was
// done in, or of those the person is in for what's theirs alone (a sign-in). Only what went through: what was refused is
// the audit log's, so nobody writes in the trail of a team they've no part in.
export function siteDid(entry: AuditEntry, at: Date): void {
  // An organisation that's deleted has no trail any more, and it's no other's news.
  if (entry.outcome !== "ok" || entry.action === "organisation.deleted") return;
  toTrail(async () => {
    const organisations = await organisationsLately();
    const chains = new Set<string>();
    if (entry.team) {
      if (await keepsTrail(entry.team)) chains.add(entry.team);
    } else if (entry.organisation) chains.add(organisationChain(entry.organisation));
    else for (const o of organisations) if (entry.userId && peopleOf(o).includes(entry.userId)) chains.add(organisationChain(o.id));
    // A team moved between organisations is news in both.
    if (entry.action === "organisation.team" && entry.organisation) chains.add(organisationChain(entry.organisation));
    if (!chains.size) return [];
    const event = {
      at: at.toISOString(),
      who: entry.userId ? `person:${entry.userId}` : "person:unknown",
      where: "site",
      does: entry.action,
      target: await targetOf(entry),
      detail: await detailOf(entry.trail),
    };
    return [...chains].map((chain) => ({ chain, event: trailEvent(event) }));
  });
}

// A team's store as the site uses it, with each write to its graph in the team's trail, where it keeps one. "web:s3" is
// the person's record on the team, which says whose account it is.
export function trailed(team: string, store: Store): Store {
  const keeps = (): Promise<boolean> => keepsTrail(team).catch(() => false);
  return recorded(
    store,
    (written) => {
      const at = new Date().toISOString();
      toTrail(async () => {
        if (!(await keepsTrail(team))) return [];
        const known = async (id: string | null): Promise<string | null> => {
          const stakeholder = /^web:(s\d+)$/.exec(id ?? "")?.[1];
          return stakeholder ? `person:${(await store.stakeholders.get(stakeholder))?.userId ?? stakeholder}` : id;
        };
        const event = { ...written, who: (await known(written.who)) ?? OPERATOR, for: await known(written.for), where: "site" };
        return [{ chain: team, event: trailEvent(event, at) }];
      });
    },
    keeps
  );
}

// --- Whose part of it is whose -----------------------------------------------------------------------------------------

// A team's trail is one chain, whichever organisation it's in over the years. What was written while a team was in one
// stays that one's to read, check, copy and let go of, after it has moved on; the organisation it's in now has what came
// after. Kept with the accounts, a document a team that has ever left one: `ended`, the parts that are over, in order.
export interface Part {
  organisation: string;
  from: number;
  to: number;
  // The hash of the entry before its first, and of its last.
  after: string;
  hash: string;
  until: Date;
}
const parts = () => authDb().collection<{ _id: string; ended?: Part[] }>("trail_parts");
const partsOf = async (team: string): Promise<Part[]> => (await parts().findOne({ _id: team }))?.ended ?? [];
// A team leaves `organisation` (null: it was in none, and what's in its trail goes with it), whose part of its trail ends
// at `end`. Written with the move itself, and always: it's also what stops two moves of one team at once.
export async function endPart(team: string, organisation: string | null, end: TrailHead | null, session: ClientSession): Promise<void> {
  const last = (await parts().findOne({ _id: team }, { session }))?.ended?.at(-1);
  const ends = organisation !== null && end !== null && end.seq > (last?.to ?? 0);
  const part = ends ? { organisation, from: (last?.to ?? 0) + 1, to: end.seq, after: last?.hash ?? "", hash: end.hash, until: new Date() } : null;
  await parts().updateOne({ _id: team }, { ...(part ? { $push: { ended: part } } : {}), $set: { movedAt: new Date() } }, { upsert: true, session });
}

// What an organisation may read of a chain: from one entry to another, or on to the end.
export interface Reach {
  chain: string;
  // The entry before its first, when that's another organisation's.
  start: TrailHead | null;
  end: TrailHead | null;
}
const wholeOf = (chain: string): Reach => ({ chain, start: null, end: null });
// `of`: "" for the organisation's own trail, a team's name for that of a team it has now, and "<team>@<entry>" for the
// part it kept of a team's that left, by its last entry. Null when it isn't this organisation's.
export async function reachOf(o: Organisation, of: string): Promise<Reach | null> {
  if (of === "") return wholeOf(organisationChain(o.id));
  const [team = "", upTo] = of.split("@");
  const ended = await partsOf(team);
  if (upTo !== undefined) {
    const part = ended.find((p) => p.organisation === o.id && String(p.to) === upTo);
    return part ? { chain: team, start: part.from > 1 ? { seq: part.from - 1, hash: part.after } : null, end: { seq: part.to, hash: part.hash } } : null;
  }
  if (!o.teams.includes(team)) return null;
  const last = ended.at(-1);
  return { chain: team, start: last ? { seq: last.to, hash: last.hash } : null, end: null };
}
// The organisation that had it is being deleted: its parts are nobody's from then on, and never a later one's of its name.
export const forgetParts = async (organisation: string): Promise<void> =>
  void (await parts().updateMany(
    { "ended.organisation": organisation },
    { $set: { "ended.$[theirs].organisation": NOBODY } },
    { arrayFilters: [{ "theirs.organisation": organisation }] }
  ));
export const NOBODY = "";
// Whether another organisation there still is has a part of a team's trail.
export const sharedTrail = async (team: string, but: string, all: readonly Organisation[]): Promise<boolean> =>
  (await partsOf(team)).some((p) => p.organisation !== but && all.some((o) => o.id === p.organisation));
// The parts it kept of the trails of teams that left it, as `of` names them.
export async function partsKept(o: Organisation): Promise<{ of: string; team: string; until: Date }[]> {
  const teams = await parts().find({ "ended.organisation": o.id }).sort({ _id: 1 }).toArray();
  return teams.flatMap(({ _id: team, ended }) =>
    (ended ?? []).flatMap((p) => (p.organisation === o.id ? [{ of: `${team}@${p.to}`, team, until: p.until }] : []))
  );
}
export async function* entriesIn({ chain, start, end }: Reach): AsyncGenerator<TrailEntry> {
  for await (const entry of everyEntry(trailOf(chain), (start?.seq ?? 0) + 1)) {
    if (end && entry.seq > end.seq) return;
    yield entry;
  }
}

// --- Checking it -----------------------------------------------------------------------------------------------------

// The last entry the site saw of each trail, kept with the accounts, which no machine's connection reaches: a trail cut
// short or written anew in the task graphs' database is found by it. `went`: how far the site let go of it; `broken`: an
// entry that had gone, or was another, when the site next looked, which stays said however much is written after.
type Seen = { _id: string; went?: TrailHead; broken?: TrailHead } & TrailHead;
const seen = () => authDb().collection<Seen>("trail_seen");
export const sawOrganisations = async (): Promise<boolean> => (await seen().findOne({ _id: { $regex: "^organisation:" } })) !== null;

// `entry` is the last one now. The one remembered until now must still be there, unless it was let go of.
async function see(chain: string, { seq, hash }: TrailHead): Promise<void> {
  const known = await seen().findOne({ _id: chain });
  let broken: TrailHead | null = null;
  if (known && known.seq <= seq && known.seq > (known.went?.seq ?? 0)) {
    const there = known.seq === seq ? { hash } : (await trailOf(chain).read(known.seq, known.seq))[0];
    if (there?.hash !== known.hash) broken = { seq: known.seq, hash: known.hash };
  }
  if (broken) {
    console.error(`audit trail: ${chain}: entry ${broken.seq} isn't the one the site saw there`);
    await seen().updateOne({ _id: chain, broken: { $exists: false } }, { $set: { broken } });
  }
  try {
    await seen().updateOne({ _id: chain, seq: { $lt: seq } }, { $set: { seq, hash } }, { upsert: true });
  } catch (error) {
    // Another process saw a later one.
    if ((error as { code?: number }).code !== 11000) throw error;
  }
}
// Checks what `reach` takes in, of a chain that's checked whole: what's wrong in another organisation's part of it is
// theirs to hear.
export async function checkSiteTrail(reach: string | Reach): Promise<TrailReport> {
  const { chain, start, end } = typeof reach === "string" ? wholeOf(reach) : reach;
  const known = await seen().findOne({ _id: chain });
  const trail = trailOf(chain);
  const heads = [known, known?.broken].flatMap((head) => (head ? [{ head: { seq: head.seq, hash: head.hash }, whose: "the site" }] : []));
  const whole = await checkTrail(chain, trail, heads, known?.went ?? null);
  const head = await trail.head();
  if (!whole.problems.length && head) await see(chain, head);
  const gone = known?.broken && known.broken.seq <= (known.went?.seq ?? 0) ? known.broken : null;
  if (gone) whole.problems.push({ kind: "changed", seq: gone.seq, says: `entry ${gone.seq}, since let go, wasn't the one the site had seen there` });
  if (!start && !end) return whole;
  // Where it begins: after the last entry let go of, or after the last of the part before it.
  const before = [start, known?.went].reduce<TrailHead | null>((a, b) => (b && b.seq > (a?.seq ?? 0) ? b : a), null);
  const check = trailCheck(chain, end ? [{ head: end, whose: "the site" }] : [], { startsAt: before, went: before });
  for await (const entry of entriesIn({ chain, start, end })) check.take(entry);
  const report = check.end();
  const within = ({ seq }: { seq: number }): boolean => seq > (start?.seq ?? 0) && seq <= (end?.seq ?? Infinity);
  const said = new Set(report.problems.map((p) => p.says));
  return { ...report, problems: [...report.problems, ...whole.problems.filter((p) => within(p) && !said.has(p.says))] };
}

// --- Letting go of it ------------------------------------------------------------------------------------------------

// Once a day, by one container: what's older than an organisation keeps goes from its trail and its teams', and the trail
// says so. How far is kept with the accounts, so a machine that writes the same words in a trail hides nothing. Each part
// of a team's trail goes by the days of the organisation it was written in, the oldest first.
export async function letGoOnce(now = new Date()): Promise<number> {
  let gone = 0;
  const today = now.toISOString().slice(0, 10);
  const days = authDb().collection<{ _id: string; day: string }>("trail_let_go");
  const all = await organisationsNow();
  const keeps = (id: string): string | null => {
    const kept = all.find((o) => o.id === id)?.retention.trailDays;
    return kept ? new Date(now.getTime() - kept * 86_400_000).toISOString() : null;
  };
  for (const o of all) {
    if (!o.retention.trailDays) continue;
    try {
      await days.updateOne({ _id: o.id, day: { $ne: today } }, { $set: { day: today } }, { upsert: true });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) continue;
      throw error;
    }
    const note = {
      who: "code:site",
      for: organisationChain(o.id),
      where: "site",
      detail: `older than ${o.retention.trailDays} days`,
      before: null,
      commit: null,
      map: null,
    };
    for (const chain of [organisationChain(o.id), ...new Set([...o.teams, ...(await partsKept(o)).map((p) => p.team)])]) {
      const trail = trailOf(chain);
      const ended = await partsOf(chain);
      const mine = keeps(o.id);
      const before = (seq: number): string | null => {
        const part = ended.find((p) => seq <= p.to);
        // A part of an organisation that has gone since goes as the rest does.
        if (part) return all.some((one) => one.id === part.organisation) ? keeps(part.organisation) : mine;
        return chain === organisationChain(o.id) || o.teams.includes(chain) ? mine : null;
      };
      // What was seen last is looked for before anything goes.
      const head = await trail.head();
      if (head) await see(chain, head);
      gone += await letGo(trail, before, note, async (went) => void (await seen().updateOne({ _id: chain }, { $set: { went } })));
      const end = await trail.head();
      if (end) await see(chain, end);
    }
  }
  return gone;
}
const keeper = globalThis as typeof globalThis & { a6gTrail?: ReturnType<typeof setInterval> };
export function startTrailKeeper(): void {
  if (keeper.a6gTrail) return;
  const run = (): void =>
    void letGoOnce().then(
      (gone) => void (gone && console.info(`[trail] let go of ${gone} entries past what their organisation keeps`)),
      (error: unknown) => console.error(`[trail] ${(error as Error).message}`)
    );
  keeper.a6gTrail = setInterval(run, 3_600_000);
  keeper.a6gTrail.unref?.();
}

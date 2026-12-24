// Which of the asks in a team's store this machine acts on. The store takes writes from more than the web app: every
// machine that runs the team's work holds its credentials. So what an ask says of itself is checked here, by every
// command that reads the asks, before any of them is applied:
// - where the team's organisation says who holds a right (lib/tasks/organisation.ts), an ask that takes it must carry
//   the yes of whoever holds it, two people's where it says two. The web app checked that; this doesn't take its word.
// - where this machine takes only signed asks (lib/signed-asks.ts), it must be the web app's, by its signature, or made
//   here. So must an approval, and each version of the organisation's document.
// Without that, whoever holds the database's credentials can write a holder's yes, or another rule: nothing here can tell.
// What isn't acted on is left out of what the readers get. The lead's watchdog says so, once each (tellRefused), and
// keeps which they were: a rule that changes later never lets one through.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { controlKey, signedOnly } from "./app.ts";
import { machineName } from "./machine.ts";
import { keepOrganisation, keptCopy } from "./organisation.ts";
import { readRegistry } from "./paths.ts";
import { approvalDistrust, approvedHere, distrust, forgetTrusted, isAsk, type Trust, trustMade, trustOf, vanished } from "./signed-asks.ts";
import { actedControl, type Control } from "./tasks/controls.ts";
import { OPERATOR, type Task, WITHHELD } from "./tasks/model.ts";
import { approvalRefusal, needOf, type Organisation, organisationFrom, organisationOf, rightRefusal, WORKED_ON } from "./tasks/organisation.ts";
import { documentProvenBy, signatureMark, type Stored } from "./tasks/signed.ts";
import { Refused, type Store } from "./tasks/store.ts";
import { digest } from "./tasks/trail.ts";
import { readJson, writeJson } from "./util.ts";

export interface RefusedControl {
  control: Control;
  why: string;
}

// The asks refused so far, by id, with why: the run folder's, which only the watchdog writes.
const refusedFile = (run: string): string => join(run, "controls-refused.json");
// The newest version of each organisation's document this machine has taken, on one that takes only signed ones: an older
// one put back isn't taken again.
const versionsFile = (run: string): string => join(run, "organisations-seen.json");
const refusedBefore = (run: string): Record<string, string> => readJson<Record<string, string>>(refusedFile(run), {});

// The asks to act on, and those not to, each with why. An ask is judged by the rule of the moment it was made: not by
// what it says that moment was, when an ask acted on before it is later (they're numbered as they're made). One that isn't
// acted on, or that says it's from a day to come, moves nothing for those after it. `gone`: those this machine acted on
// that have gone from the store, which stand as if they hadn't (lib/signed-asks.ts).
export function sift(
  controls: Control[],
  organisation: Organisation | null,
  before: Record<string, string> = {},
  trust: Trust | null = null,
  now = new Date().toISOString()
): Sifted {
  const kept: Control[] = [];
  const refused: RefusedControl[] = [];
  const gone = vanished(controls, trust);
  let latest = "";
  for (const control of gone.length ? inOrder([...controls, ...gone]) : controls) {
    const moment = [latest, control.at > now ? now : control.at].reduce((a, b) => (a > b ? a : b));
    const need = needOf(control);
    const why =
      before[control.id] ??
      distrust(control, trust, latest) ??
      (need && rightRefusal(organisation, need.right, control.approvals, moment, { one: need.one }));
    if (why) refused.push({ control, why });
    else {
      kept.push(control);
      latest = moment;
      // Its proof is used: a copy further on in this same look is one too.
      if (trust?.known && control.proof && !trust.known.proofs.has(signatureMark(control.proof)))
        trust.known.proofs.set(signatureMark(control.proof), control.id);
    }
  }
  return { kept, refused, gone };
}
export interface Sifted {
  kept: Control[];
  refused: RefusedControl[];
  gone: Control[];
}
const inOrder = (controls: Control[]): Control[] => {
  const number = (c: Control): number => Number(c.id.replace(/^k/, "")) || 0;
  return controls.sort((a, b) => number(a) - number(b));
};

// The team's organisation as this machine takes it. `said`: why that isn't what the database has now, for the log.
export interface Rules {
  organisation: Organisation | null;
  said: string | null;
  // The newest versions taken, with these; null on a machine that takes any.
  seen: Record<string, number> | null;
}
const idOf = (doc: Stored): string => String(doc["_id"] ?? doc["id"]);
const versionOf = (doc: Stored): number => (typeof doc["version"] === "number" ? doc["version"] : 1);
const readOne = (doc: Stored): Organisation | null => organisationFrom({ ...doc, id: idOf(doc) });

// A team that was in an organisation leaves it only by the web app's word: its document, signed and no older than the one
// this machine took, that no longer lists the team, or that says the organisation was deleted. Otherwise the last copy
// holds: `kept`. `seen` null: this machine's first look since it was told to take only signed ones, which takes what's
// there as it stands.
export function provenRules(
  docs: readonly Stored[],
  { team, kept, seen, key }: { team: string; kept: Organisation | null; seen: Record<string, number> | null; key: string | null }
): Rules {
  const newest = Object.fromEntries(docs.map((doc) => [idOf(doc), versionOf(doc)]));
  const listing = docs.filter((doc) => readOne(doc)?.teams.includes(team));
  if (!seen) return { organisation: listing[0] ? readOne(listing[0]) : null, said: null, seen: newest };
  const wrong = (doc: Stored): string | null =>
    !documentProvenBy(doc, key)
      ? "what the database has isn't signed by the web app this Mac is linked to"
      : versionOf(doc) < (seen[idOf(doc)] ?? 0)
        ? "the database has an older version of them"
        : null;
  const good = docs.filter((doc) => wrong(doc) === null);
  const taken = { ...seen, ...Object.fromEntries(good.map((doc) => [idOf(doc), versionOf(doc)])) };
  const own = kept && docs.find((doc) => idOf(doc) === kept.id);
  if (kept) {
    const why = own ? wrong(own) : "its document is gone from the database";
    if (why) return { organisation: kept, said: `${kept.name}'s rules hold as this Mac last took them: ${why}`, seen: taken };
    if (own && listing.includes(own)) return { organisation: readOne(own), said: null, seen: taken };
  }
  const next = listing.find((doc) => good.includes(doc));
  return {
    organisation: next ? readOne(next) : null,
    said: next || !listing.length ? null : `${listing.map(idOf).join(", ")} lists this team, and its rules aren't taken: ${wrong(listing[0] as Stored)}`,
    seen: taken,
  };
}

async function rulesNow(store: Store, team: string | undefined, run: string): Promise<Rules> {
  if (!store.organisationDocs) return { organisation: await store.organisation(), said: null, seen: null };
  const docs = await store.organisationDocs();
  const kept = keptCopy(run);
  // A right nobody checks and a lock nobody holds a team to are worse than old ones.
  if (!docs)
    return {
      organisation: kept,
      said: kept && `${kept.name}'s rules hold as this Mac last read them: its database user may no longer read the organisations`,
      seen: null,
    };
  const trust = trustOf(team, run);
  if (team && trust) return provenRules(docs, { team, kept, seen: readJson<Record<string, number>>(versionsFile(run)), key: trust.key });
  return {
    organisation:
      team === undefined
        ? await store.organisation()
        : organisationOf(
            docs.flatMap((doc) => readOne(doc) ?? []),
            team
          ),
    said: null,
    seen: null,
  };
}

// Why this machine's copy of the rules isn't the database's latest word, and when that was last said.
const staleFile = (run: string): string => join(run, "organisation-stale.json");
const SAY_AGAIN_MS = 6 * 3_600_000;
export const rulesStale = (run: string): string | null => readJson<{ said?: string }>(staleFile(run), {}).said ?? null;

// The watchdog's part: keeps the organisation where the guard, the settings and the next look read it. Resolves to a line
// for the log, or null when there's nothing to say, or it was said a while ago.
export async function keepRules(store: Store, run: string, now = Date.now()): Promise<string | null> {
  if (store.kind !== "mongo") return null;
  const { organisation, said, seen } = store.rules ? await store.rules() : { organisation: await store.organisation(), said: null, seen: null };
  keepOrganisation(run, organisation);
  if (seen) writeJson(versionsFile(run), seen);
  else if (!signedOnly()) rmSync(versionsFile(run), { force: true });
  const before = readJson<{ said?: string; at?: number }>(staleFile(run), {});
  if (!said) {
    rmSync(staleFile(run), { force: true });
    return null;
  }
  if (before.said === said && now - (before.at ?? 0) < SAY_AGAIN_MS) return null;
  writeJson(staleFile(run), { said, at: now });
  return said;
}

// The same for a machine that takes the lead over, where it takes only signed asks: the document must be the web app's
// from the first, since this machine never saw which the lead before it had taken. `keep`: it leads from here on.
// Resolves to why it can't, or null.
export async function takeRules(store: Store, run: string, team: string, keep: boolean): Promise<string | null> {
  if (!signedOnly() || !store.organisationDocs) return null;
  const docs = await store.organisationDocs();
  if (!docs) return null;
  const seen = readJson<Record<string, number>>(versionsFile(run), {});
  const now = provenRules(docs, { team, kept: keptCopy(run), seen, key: controlKey() });
  if (now.said) return `its organisation's rules can't be taken (${now.said}): save the organisation on the web app, which signs it`;
  if (keep) {
    keepOrganisation(run, now.organisation);
    writeJson(versionsFile(run), now.seen);
  }
  return null;
}

// Everything this machine keeps of a team's asks, approvals and organisation, forgotten: for one that's restored from a
// backup or taken off this machine, whose numbers may be another ask's next time.
export function forgetTeam(run: string): void {
  forgetTrusted(run);
  for (const file of [versionsFile(run), staleFile(run), refusedFile(run), goneFile(run)]) if (existsSync(file)) rmSync(file);
}

const bare = <T extends object>(task: T): T => {
  const { [WITHHELD]: _why, ...rest } = task as T & { [WITHHELD]?: string };
  return rest as unknown as T;
};

// The team's store, its asks sifted, and its organisation as this machine takes it (lib/organisation.ts). An ask made
// here, at the terminal, that takes someone's yes is refused as it's made: who's at the terminal isn't something this
// machine can tell. A task whose approval doesn't stand, by the organisation's rules or for want of the web app's word
// where this machine asks for it, says so (model.ts WITHHELD): whatever starts work on an approved task reads that. Files
// on this Mac are the operator's alone.
export function trusting(store: Store, folder: string, team?: string): Store {
  if (store.kind !== "mongo") return store;
  // A registered team's own run folder, whichever a command was given: the watchdog keeps what's trusted there.
  const run = (team && readRegistry(team)?.run) || folder;
  const rules = (): Promise<Rules> => rulesNow(store, team, run);
  const organisation = async (): Promise<Organisation | null> => (await rules()).organisation;
  const sifted = async (trust = trustOf(team, run)): Promise<Sifted> => {
    const [controls, now] = await Promise.all([store.controls.all(), organisation()]);
    return sift(controls, now, refusedBefore(run), trust);
  };
  const weighed = async <T extends Task | null>(tasks: T[]): Promise<T[]> => {
    if (!tasks.some((t) => t && WORKED_ON.includes(t.status))) return tasks;
    const [now, trust] = [await organisation(), trustOf(team, run)];
    return tasks.map((t) => {
      if (!t || !WORKED_ON.includes(t.status)) return t;
      const why = approvalDistrust(t, trust) ?? approvalRefusal(now, t);
      return why ? { ...t, [WITHHELD]: why } : t;
    });
  };
  const one = async <T extends Task | null>(task: T): Promise<T> => (await weighed([task]))[0] as T;
  // An approval given on this machine: one the task hadn't, as the store has it, not one that was only read there.
  const given = async (task: Omit<Task, "id" | "version"> & Partial<Pick<Task, "id" | "version">>): Promise<boolean> => {
    if (!task.approval || !signedOnly()) return false;
    const was = task.id === undefined ? null : await store.tasks.get(task.id);
    return digest(was?.approval ?? null) !== digest(task.approval);
  };
  return {
    ...store,
    sifted,
    rules,
    organisation,
    tasks: {
      all: async () => weighed(await store.tasks.all()),
      get: async (id) => one(await store.tasks.get(id)),
      create: async (fields) => {
        const made = await store.tasks.create(bare(fields));
        if (await given(fields)) approvedHere(run, made);
        return one(made);
      },
      createAs: async (id, fields) => {
        const made = await store.tasks.createAs(id, bare(fields));
        if (made && (await given(fields))) approvedHere(run, made);
        return one(made);
      },
      replace: async (doc) => {
        const here = await given(doc);
        const written = await store.tasks.replace(bare(doc));
        if (written && here) approvedHere(run, written);
        return one(written);
      },
    },
    controls: {
      ...store.controls,
      all: async () => (await sifted()).kept,
      create: async (control) => {
        const need = needOf(control);
        const why = need && rightRefusal(await organisation(), need.right, control.approvals, control.at, { one: need.one });
        if (why) throw new Refused(why);
        // Another machine leads the team and takes only what's signed: said here, where it's asked.
        if (control.by === OPERATOR && isAsk(control) && !trustOf(team, run) && (await store.team())?.status?.signedOnly)
          throw new Refused("this team's lead takes only signed asks: ask on the web app, or at the lead's own terminal");
        const made = await store.controls.create(control);
        trustMade(run, made);
        return made;
      },
    },
  };
}

// The watchdog's part: says each ask it doesn't act on, once, in the team's log and, for one whose answer the web app
// waits for, there. And each it goes on holding to though it's gone from the store. Resolves to the log's lines.
export async function tellRefused(run: string, team: string, store: Store, refused: RefusedControl[], gone: Control[] = []): Promise<string[]> {
  return [...tellGone(run, gone), ...(await tellNew(run, team, store, refused))];
}
const goneFile = (run: string): string => join(run, "controls-gone.json");
function tellGone(run: string, gone: Control[]): string[] {
  const before = readJson<string[]>(goneFile(run), []);
  const fresh = gone.filter(({ id }) => !before.includes(id));
  if (fresh.length) writeJson(goneFile(run), [...before, ...fresh.map(({ id }) => id)]);
  return fresh.map(
    (c) => `${c.id} (${c.kind}, asked by ${c.by}) has gone from the task graph, where nothing takes an ask out: this Mac still holds to it`
  );
}
async function tellNew(run: string, team: string, store: Store, refused: RefusedControl[]): Promise<string[]> {
  const before = refusedBefore(run);
  const fresh = refused.filter(({ control }) => !Object.hasOwn(before, control.id));
  if (!fresh.length) return [];
  writeJson(refusedFile(run), { ...before, ...Object.fromEntries(fresh.map(({ control, why }) => [control.id, why])) });
  const asked = fresh.filter(({ control }) => control.kind === "action" || control.kind === "secret");
  // One the lead before this machine answered has its answer.
  const answered = new Set(asked.length ? (await store.controls.all()).flatMap((c) => (c.acted ? [c.acted.of] : [])) : []);
  for (const { control, why } of asked)
    if (!answered.has(control.id))
      await store.controls.create(actedControl(team, machineName(), { of: control.id, outcome: "failed", said: `It wasn't done: ${why}.` }));
  return fresh.map(({ control, why }) => `didn't act on ${control.id} (${control.action ?? control.kind}, asked by ${control.by}): ${why}`);
}

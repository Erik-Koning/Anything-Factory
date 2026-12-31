// Where a team's task graph lives: one document per task, request, stakeholder, closed cycle, control and decision. The file store
// (files.ts) keeps them in the team's run folder; the Mongo store (mongo.ts) in a database several machines share.
// Both replace a document only if it's still at the version the writer read, so two members claiming at once can't
// both win.
import type { Team } from "../config.ts";
import type { Organisation } from "./organisation.ts";
import { type Cycle, type Doc, type FeatureRequest, Refused, type Stakeholder, type Task } from "./model.ts";
import type { MachinesStore } from "./on-team.ts";
import type { UsageDay } from "./spend.ts";
import type { Control } from "./controls.ts";
import type { Trust } from "../signed-asks.ts";
import type { DecisionRecord } from "./decisions.ts";
import type { DataStore } from "./data.ts";
import type { LeadStore } from "./lead.ts";
import type { SealedStore } from "./sealed.ts";
import type { TeamDoc, TeamSettings, TeamState } from "./teams.ts";
import type { TrailStore } from "./trail.ts";

export interface Collection<T extends Doc> {
  all(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  // Assigns the next id (tasks: 1, 2, …; requests: r1, …) and version 1.
  create(fields: Omit<T, "id" | "version">): Promise<T>;
  // The same with a given id (an imported ticket keeps its number), or null when that id is taken. Later creates
  // number after it.
  createAs(id: string, fields: Omit<T, "id" | "version">): Promise<T | null>;
  // Writes `doc` if the stored one is still at doc.version, as version + 1; resolves to what was written, or null when
  // someone changed it first (or it's gone).
  replace(doc: T): Promise<T | null>;
}

export interface Store {
  kind: "files" | "mongo";
  tasks: Collection<Task>;
  requests: Collection<FeatureRequest>;
  stakeholders: Collection<Stakeholder>;
  cycles: Collection<Cycle>;
  // The operator's pauses, resumes, budgets, agreements and reviews, oldest first (controls.ts); only ever created,
  // never replaced.
  controls: Collection<Control>;
  // On a machine, the controls again with those it doesn't act on, and why (lib/control-trust.ts): `controls` leaves
  // those out. `gone`: those it still holds to that are no longer there. Only what openStore opens has it. `trust`: what
  // to hold them to, for a machine that takes over the lead.
  sifted?(trust?: Trust): Promise<{ kept: Control[]; refused: { control: Control; why: string }[]; gone: Control[] }>;
  // What the team decided in the operator's place, oldest first (decisions.ts): d1, d2, …
  decisions: Collection<DecisionRecord>;
  // What the team used, by day and machine (lib/usage.ts): each machine replaces its own documents; readers add them up.
  usage: {
    publish(days: UsageDay[]): Promise<void>;
    since(day: string): Promise<UsageDay[]>;
    // What several teams used, where one database holds them: a department's budget counts all of its teams'.
    of?(teams: readonly string[], since: string): Promise<UsageDay[]>;
  };
  // The secrets the operator set on the web app, sealed to the team's lead, until it stores them (sealed.ts): ciphertext
  // only. A file store has no web app, so it has none.
  sealed?: SealedStore;
  // The team's audit trail (trail.ts), and where one database holds several, any other by its chain's name.
  trail: TrailStore;
  trailOf?(chain: string): TrailStore;
  // The organisation the team is in (organisation.ts), or null when it's in none: read afresh each time, since it says
  // who may approve what and which rules hold.
  organisation(): Promise<Organisation | null>;
  // Every organisation's document as it's stored, for the machine that checks them (lib/control-trust.ts), or null when
  // the database's user may not read them; and what that machine takes the team's to be, with why when it's not the
  // database's latest word. The first is the shared store's, the second what openStore opens.
  organisationDocs?(): Promise<Record<string, unknown>[] | null>;
  rules?(): Promise<{ organisation: Organisation | null; said: string | null; seen: Record<string, number> | null }>;
  // The form its data is in (lib/data.ts).
  data: DataStore;
  // Which machine leads the team (lead.ts), for a store several machines share.
  lead?: LeadStore;
  // The machines it runs on (on-team.ts), for a store several machines share.
  machines?: MachinesStore;
  // The team's settings and state for the web app (teams.ts); a file store has no web app, so it keeps neither.
  publish(settings: TeamSettings): Promise<void>;
  report(state: TeamState): Promise<void>;
  team(): Promise<TeamDoc | null>;
  close(): Promise<void>;
}

export { Refused } from "./model.ts";

// Applies `change` to the document `id`, reading it again and retrying when someone else changed it first. `change`
// throws a Refused to stop. `read`: the document as the caller read it just now, tried first without reading it again
// (its version stops a write over a newer one, which is then read and tried again like any other).
export async function update<T extends Doc>(collection: Collection<T>, id: string, change: (doc: T) => T, read?: T): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const doc = attempt === 0 && read?.id === id ? read : await collection.get(id);
    if (!doc) throw new Refused(`no ${id}`);
    const written = await collection.replace(change(doc));
    if (written) return written;
    await new Promise((done) => setTimeout(done, 20 + Math.random() * 80));
  }
  throw new Refused(`${id} kept changing while this tried to change it; try again`);
}

// The team's store: Mongo when team.json says so, otherwise files in the run folder. The CLI's alone: the web app
// imports this module for update() and never calls openStore, so a bundler leaves the Keychain, the run folder and
// migrations out of its build (the ignore comments; Node reads past them).
export async function openStore(team: Pick<Team, "name" | "tasks">, run: string): Promise<Store> {
  // What's written through it goes in the audit trail, on a team that keeps one (lib/trail.ts).
  const { withTrail } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "../trail.ts");
  if (team.tasks.store === "mongo") {
    const { mongoStore } = await import("./mongo.ts");
    const { readUri, uriTrouble } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./mongoUri.ts");
    const { keptTasks } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./kept.ts");
    const { trusting } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "../control-trust.ts");
    const { fenced } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "../lead.ts");
    const uri = readUri();
    const trouble = uri ? null : uriTrouble();
    if (trouble) throw new Error(trouble);
    const store = await ours(await mongoStore(team, uri, keptTasks(run)));
    return withTrail(trusting(fenced(store, team, run), run, team.name), team, run);
  }
  // A file store whose graph was moved to Mongo is never written again: team.json says where it lives now.
  const { movedTo } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./migrate.ts");
  const moved = movedTo(run);
  if (moved)
    throw new Refused(
      `this team's task graph moved to ${moved.to}${moved.at ? ` on ${moved.at.slice(0, 10)}` : ""} (a6g task migrate): set team.json tasks.store to "${moved.to}"`
    );
  const { fileStore } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./files.ts");
  return withTrail(await ours(fileStore(run, team.name)), team, run);
}
// The store, unless a later factory moved its data to a form this one would misread (lib/data.ts).
async function ours(store: Store): Promise<Store> {
  const { FACTORY_DATA, markOf, readable } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "../data.ts");
  try {
    readable(await markOf(store.data), FACTORY_DATA, "this one");
    return store;
  } catch (error) {
    await store.close();
    throw error;
  }
}

// One machine leads a team at a time (lib/lead.ts), and here it changes: the watchdog's word each minute that this one
// still does, a machine standing by that takes over, and the one before it standing down when it's back.
//
// Taking over makes the lead before harmless before this one does anything a lead does. It may only be asleep, with a
// merge half way, and nothing it's told reaches it. So, in order:
//   1. The lease in the store: a number one higher, written only if the old one is still what was read.
//   2. The remote: an empty commit on the integration branch. The old lead's push no longer goes forward from what's
//      there, so the remote refuses it. On a team that merges through its repository's host, its open pull requests lose
//      their branches, so a merge it asks for late has nothing to merge.
//   3. The store: every open task is written again as it is, one version on. A write the old lead had half made names
//      the version before, and fails.
//   4. What the operator last said (paused, the budget, the agreement), read again from the store, without acting a
//      second time on what the old lead did. Where only signed asks are taken, only what a signature proves.
//   5. The tasks whose branch the old lead merged and hadn't closed.
// Stopped at any point, the next minute goes on: each step can be done twice.
//
// Production doesn't come along: a release stays with the machine that put it live (lib/release-elsewhere.ts).
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { loadTeam, type Team, throughHost } from "./config.ts";
import { namesOf } from "./branches.ts";
import { allowanceOf } from "./commands/harness.ts";
import { connectionsOf, isKind, type KindId, KINDS } from "./connect/connections.ts";
import { catchUp, mergedInto, withdrawLandings } from "./connect/land.ts";
import { controlKey, signedOnly } from "./app.ts";
import { applyControls, applied, firstUse, keepAgreement, markApplied, readHold, writeLimits } from "./holds.ts";
import {
  actAsLead,
  asksWhoLeads,
  dropCopy,
  fence,
  firstLease,
  inForce,
  isReady,
  keepCopy,
  leaseCopy,
  leased,
  mayLead,
  neverLeased,
  notLeading,
} from "./lead.ts";
import { isThisMachine, machineId, machineName, sameMachine } from "./machine.ts";
import { readRegistry, type RegistryEntry, registryFile, stateDir } from "./paths.ts";
import { runner } from "./runner.ts";
import { adoptSubscriptions, retirePlanner, subscriptionsMissing } from "./steer.ts";
import { elsewhereWords, keepElsewhere } from "./release-elsewhere.ts";
import { secretNames } from "./release/run.ts";
import { takeRules } from "./control-trust.ts";
import { trustAsNew, trustTaken } from "./signed-asks.ts";
import { agreementOf, type Control, holdOf, type HoldState, limitsOf } from "./tasks/controls.ts";
import type { Lease, Turn } from "./tasks/lead.ts";
import { branchRef, fetchRemote, gitSaid, refreshCheckout, remoteOf, type Rules, strangeRules } from "./tasks/machines.ts";
import { oneMachine, type TeamMachine, whoLeads } from "./tasks/on-team.ts";
import { closeMerged } from "./tasks/ops.ts";
import { signatureMark } from "./tasks/signed.ts";
import { OPERATOR } from "./tasks/model.ts";
import { openStore, type Store } from "./tasks/store.ts";
import type { LeadsOwn, TeamState } from "./tasks/teams.ts";
import { asCode, noteTrail } from "./trail.ts";
import { inShort, writeJson } from "./util.ts";

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
const first = inShort;
const mine = (entry: RegistryEntry): Promise<Store> =>
  openStore({ name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, entry.run);

// How long the lead has been silent before the operator hears of it, where nothing takes over on its own.
const SILENT_MIN = 15;
// How often they hear of one that lasts.
const AGAIN_MIN = 360;
// A control from before this isn't acted on by a machine that only now leads, answered or not.
const OLD_MS = 86_400_000;

// --- The checkout ----------------------------------------------------------------------------------------------------

// Keeps commits of this checkout's that nothing else has, under a branch of their own: its name, or why it couldn't.
export function setAside(home: string, team: Pick<Team, "branchPrefix">, commit: string, number: number): { kept: string } | { why: string } {
  const name = `${team.branchPrefix}/left-${machineName()}-${number}`;
  let kept = name;
  for (let n = 2; git(home, "rev-parse", "--verify", "--quiet", `refs/heads/${kept}`).status === 0; n++) kept = `${name}-${n}`;
  const named = git(home, "branch", kept, commit);
  return named.status === 0 ? { kept } : { why: `what only this checkout has couldn't be kept as ${kept}: ${gitSaid(named)}` };
}

// The team's checkout as the remote has it. Commits only this machine has (a merge that never got out, the planner's
// own files) are kept under a branch, never thrown away: what was kept, or why the checkout stays as it is.
export function letGo(home: string, team: Rules & Pick<Team, "branchPrefix">, number: number): { kept: string | null } | { why: string } {
  const theirs = fetchRemote(home, remoteOf(team), team.branch);
  if (!theirs) return { why: `${team.branch} couldn't be fetched from ${remoteOf(team)}` };
  const on = git(home, "rev-parse", "--abbrev-ref", "HEAD");
  if (on.status !== 0) return { why: `its checkout can't be read: ${gitSaid(on)}` };
  if (on.stdout.trim() !== team.branch) return { why: `its checkout is on ${on.stdout.trim()}, not ${team.branch}` };
  const strange = strangeRules(home, team, theirs, "HEAD");
  if (strange) return { why: strange };
  if (git(home, "merge-base", "--is-ancestor", "HEAD", theirs).status === 0) {
    const forward = git(home, "merge", "--ff-only", "--quiet", theirs);
    return forward.status === 0 ? { kept: null } : { why: `its checkout couldn't move to the remote's ${team.branch}: ${gitSaid(forward)}` };
  }
  const aside = setAside(home, team, "HEAD", number);
  if ("why" in aside) return aside;
  const back = git(home, "reset", "--keep", "--quiet", theirs);
  return back.status === 0 ? aside : { why: `its checkout couldn't go back to the remote's ${team.branch}: ${gitSaid(back)}` };
}

// The checkout as the repository's host has it, for a team that merges there: brought up as a worker's is, so what changes
// the team's own rules waits for the operator here. Resolves to why it couldn't, or null.
async function fromHost(home: string, team: Team): Promise<string | null> {
  const strange = refreshCheckout(home, team);
  if (strange) return strange;
  const caught = await catchUp(home, team, { allowed: allowanceOf(team, stateDir(home), team.branch)?.sha ?? null, task: null });
  return "problem" in caught ? caught.problem : null;
}

// Whether this machine could lead at all, asked before it takes the lease from anyone: its checkout can be read, holds
// nothing uncommitted, and can push. Resolves to why not, or to what only its own checkout had, kept aside.
async function canLead(home: string, team: Team, number: number): Promise<{ kept: string | null } | { why: string }> {
  const dirty = git(home, "status", "--porcelain", "--untracked-files=no");
  if (dirty.status !== 0) return { why: `its checkout can't be read from here (${gitSaid(dirty)}); one in Documents, Desktop or Downloads can't be` };
  if (dirty.stdout.trim()) return { why: `its checkout has uncommitted changes (${home}); commit or discard them` };
  if (throughHost(team)) {
    const why = await fromHost(home, team);
    return why ? { why } : { kept: null };
  }
  // The push first, of what's there already, so a machine that can't make one moves nothing.
  const theirs = fetchRemote(home, remoteOf(team), team.branch);
  if (!theirs) return { why: `${team.branch} couldn't be fetched from ${remoteOf(team)}` };
  const push = git(home, "push", "--dry-run", "--quiet", remoteOf(team), `${theirs}:refs/heads/${team.branch}`);
  if (push.status !== 0) return { why: `it can't push ${team.branch} to ${remoteOf(team)}: ${gitSaid(push)}` };
  return letGo(home, team, number);
}

// The empty commit that makes the old lead's push fail. A push of the old lead's that got there first is taken in, and
// the commit goes on top of it.
function markRemote(home: string, team: Team, lease: Lease): string | null {
  const remote = remoteOf(team);
  const mark = `Anything-Factory-Lead: ${lease.number} ${lease.machine}`;
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const theirs = fetchRemote(home, remote, team.branch);
    if (!theirs) return `${team.branch} couldn't be fetched from ${remote}`;
    let tip = theirs;
    if (!git(home, "log", "-1", "--format=%B", theirs).stdout.includes(mark)) {
      const said = `${lease.machine} leads the team now\n\nNothing changes here: a merge the machine before it had half made can't be pushed over this.\n\n${mark}\n`;
      const made = git(home, "commit-tree", `${theirs}^{tree}`, "-p", theirs, "-m", said);
      if (made.status !== 0) return `the commit that marks the change couldn't be made: ${gitSaid(made)}`;
      tip = made.stdout.trim();
      const pushed = git(home, "push", "--quiet", remote, `${tip}:refs/heads/${team.branch}`);
      if (pushed.status !== 0) {
        why = gitSaid(pushed);
        continue;
      }
    }
    const forward = git(home, "merge", "--ff-only", "--quiet", tip);
    return forward.status === 0 ? null : `its checkout couldn't move to ${remote}'s ${team.branch}: ${gitSaid(forward)}`;
  }
  return `the commit that marks the change couldn't be pushed: ${why}`;
}

// --- The store -------------------------------------------------------------------------------------------------------

// Every open task and request one version on, as it is. One that moved meanwhile has a newer version already.
async function moveVersions(store: Store): Promise<void> {
  const tasks = (await store.tasks.all()).filter((t) => t.status !== "done" && t.status !== "rejected").map((t) => () => store.tasks.replace(t));
  const requests = (await store.requests.all())
    .filter((r) => r.status === "new" || r.status === "researching")
    .map((r) => () => store.requests.replace(r));
  const writes = [...tasks, ...requests];
  for (let from = 0; from < writes.length; from += 10) await Promise.all(writes.slice(from, from + 10).map((write) => write()));
}

// Whether this machine may take the asks from the lead before it: taking only signed ones goes with the team, not with a
// machine, so one that takes any doesn't follow one that doesn't. Why not, or null.
export function asksUnfit(leadsSignedOnly: boolean): string | null {
  if (leadsSignedOnly && !signedOnly()) return "the team's lead takes only signed asks, and this machine takes any: a6g connect app --signed here first";
  if (signedOnly() && !controlKey())
    return "it takes only signed asks, and has no key of the web app's yet to check them with: a6g connect app links it, and its next report fetches the key";
  return null;
}
// The same of all it would lead by, the organisation's rules too.
const unfitToTake = async (entry: Pick<RegistryEntry, "name" | "run">, store: Store): Promise<string | null> =>
  asksUnfit((await store.team())?.status?.signedOnly === true) ?? (await takeRules(store, entry.run, entry.name, false));
const numberOf = (id: string): number => Number(id.slice(1));
// What the operator asked, as this machine may take it when it takes over. Where it takes only signed asks, those are
// the ones a signature proves and those it had looked at itself when it led before; what was asked at the old lead's own
// terminal, or before it was signed only, nothing here can tell from a forged one. `unproven`: which standing orders
// would be others with those in, in words, for the operator to give again.
export async function askedOf(store: Store, run: string): Promise<{ controls: Control[]; unproven: string[] }> {
  const trust = trustAsNew(run);
  const sifted = trust ? await store.sifted?.(trust) : undefined;
  if (!sifted) return { controls: await store.controls.all(), unproven: [] };
  const { kept, refused } = sifted;
  const all = [...kept, ...refused.map((r) => r.control)].sort((a, b) => numberOf(a.id) - numberOf(b.id));
  const differ = (of: (list: Control[]) => unknown): boolean => JSON.stringify(of(all)) !== JSON.stringify(of(kept));
  const unproven = [
    differ((list) => holdOf(list)?.control) ? "a pause or a resume" : "",
    differ(limitsOf) ? "the budget" : "",
    differ((list) => agreementOf(list).agreement) ? "the working agreement" : "",
  ].filter(Boolean);
  return { controls: kept, unproven };
}
// A team the old lead had paused stays so where nothing signed proves the pause, or says it's over: starting work again
// is the operator's to ask for.
function stayPaused(run: string, controls: Control[], status: TeamState | null): boolean {
  const { state, hold } = status ?? {};
  if ((state !== "paused" && state !== "pausing") || !hold || holdOf(controls)) return false;
  if (controls.some((c) => c.kind === "resume" && numberOf(c.id) > numberOf(hold.control))) return false;
  const at = new Date().toISOString();
  const kept: HoldState = {
    ...{ control: hold.control, scope: "now", tasks: [], journeys: [], since: at, by: OPERATOR, note: "" },
    ...{ settledAt: at, left: [], stuck: [], report: null, carried: true },
  };
  writeJson(join(run, "hold.json"), kept);
  writeFileSync(join(run, "paused"), at);
  return true;
}

// Its choices of subscription were made for the machine that led: what stands of them here is adoptSubscriptions' to say.
// One made since that machine was last heard from (`heard`) nobody has done yet, and one made for a machine by itself is
// that machine's whoever leads.
const chosenThere = (controls: Control[], heard: string | null): Control[] =>
  controls.filter((c) => c.kind === "subscriptions" && !c.subscriptions?.machine && heard !== null && c.at <= heard);

// The same for a machine that a6g register makes the lead where another was (`from`, or whichever is on record), on a team
// with no machine to stand by. Resolves to what the operator should know of it, or null.
export async function subscriptionsAtRegister(team: Pick<Team, "name" | "tasks">, run: string, from: string | null): Promise<string | null> {
  if (team.tasks.store !== "mongo") return null;
  const store = await openStore(team, run);
  try {
    const status = (await store.team())?.status;
    if (!status) return null;
    const others = ((await store.machines?.all()) ?? []).filter((m) => m.machine !== machineId());
    const done = applied(run);
    markApplied(
      run,
      chosenThere(await store.controls.all(), status.at).flatMap(({ id }) => (done(id) ? [] : [id]))
    );
    return adoptSubscriptions(team.name, from ?? whoLeads({ lead: null }, others)?.name ?? null, status.subscriptions);
  } finally {
    await store.close();
  }
}

// The operator's controls as they stand, in this machine's run folder. The old lead said what there was to say of each,
// and did what they asked: only one it never answered is still to be done.
export function adoptControls(
  entry: Pick<RegistryEntry, "run" | "operator" | "models">,
  controls: Control[],
  { state, at: heard }: { state: string | null; at: string | null },
  now = Date.now()
): void {
  const { run } = entry;
  const done = applied(run);
  applyControls(run, controls, { technical: entry.operator?.technical !== false, council: Boolean(entry.models?.["councillor"]) });
  const answered = new Set(controls.flatMap((c) => (c.kind === "acted" && c.acted ? [c.acted.of] : [])));
  const over = [
    ...controls.filter((c) => (c.kind === "action" || c.kind === "secret") && (answered.has(c.id) || now - Date.parse(c.at) > OLD_MS)),
    ...chosenThere(controls, heard),
  ];
  markApplied(
    run,
    over.map((c) => c.id).filter((id) => !done(id))
  );
  // What this machine noted of them while it stood by, or when it led before, gives way to these.
  writeLimits(run, limitsOf(controls));
  keepAgreement(run, controls);
  // A signed ask acts once, wherever it did (lib/tasks/signed.ts): a copy of one of these doesn't act again here.
  for (const c of over) if (c.sig) firstUse(run, signatureMark(c.sig));
  // A pause after the work under way, which had settled there: the team is paused, and the report went out then.
  const hold = holdOf(controls);
  if (hold?.scope === "now" && !existsSync(join(run, "paused"))) {
    const kept = readHold(run);
    writeJson(join(run, "hold.json"), { left: [], stuck: [], report: null, ...(kept ?? hold), settledAt: hold.since });
    writeFileSync(join(run, "paused"), hold.since);
  }
  // Finished, or with nothing to do, as the old lead last reported it.
  for (const flag of ["complete", "idle"]) {
    if (state === flag) writeFileSync(join(run, flag), `${new Date(now).toISOString()}\n`);
    else rmSync(join(run, flag), { force: true });
  }
}

// Tasks in review whose branch is in the integration branch already: the old lead merged and pushed them, and stopped
// before it closed them. A group's others close with their lead as the merge queue has it, going by what the branch's
// commits name; whatever stays open is said, since the merge that would have said it is gone.
async function closeWhatMerged(home: string, team: Team, store: Store): Promise<{ closed: string[]; skipped: string[] }> {
  const { journeyProofFor } = await import("./commands/e2e.ts");
  const closed: string[] = [];
  const skipped: string[] = [];
  for (const task of await store.tasks.all()) {
    if (task.status !== "review" || !task.branch) continue;
    const from = branchRef(home, team, task.branch);
    const tip = from.ok ? git(home, "rev-parse", "--verify", "--quiet", `${from.ref}^{commit}`).stdout.trim() : "";
    const found = tip ? mergedInto(home, `refs/heads/${team.branch}`, tip) : null;
    // Its own merge, by the name that has or else the commit it was handed in at: a branch made at another's merged
    // commit has built nothing.
    if (!found || (found.as ? found.as !== task.branch : task.sha !== tip)) continue;
    const result = await closeMerged(store, [task.id], {
      branch: task.branch,
      sha: found.sha.slice(0, 7),
      tip,
      journeyProof: journeyProofFor(home, team),
      names: namesOf(home, { sha: found.sha, tip }),
    });
    closed.push(...result.closed);
    skipped.push(...result.skipped);
  }
  return { closed, skipped };
}

// --- Taking over -----------------------------------------------------------------------------------------------------

export interface TakenOver {
  lease: Lease;
  closed: string[];
  // What merged there and stays open here, and why.
  skipped: string[];
  // What only this checkout had, kept aside under this branch.
  kept: string | null;
  unproven: string[];
  staysPaused: boolean;
  // Which subscriptions its members run on now, where that needs saying.
  subscriptions: string | null;
  // Which release is live, where another machine put it.
  release: string | null;
}
export type Taken = TakenOver | { why: string };
const keptWords = (home: string, kept: string): string =>
  `Commits only this machine's checkout had are no longer in it: they're in ${home} as the branch ${kept}, and nobody else has them. Merge it back if the team should have them.`;

// This machine takes the lead from whichever has it. `was`: the lease as read when that was decided; one that changed
// since stops it. Asked for by a person, a lead that was heard from meanwhile, which it is each minute, is taken over from
// all the same.
export async function takeLead(entry: RegistryEntry, store: Store, was: Lease, by: Lease["by"]): Promise<Taken> {
  const me = machineName();
  if (!store.lead || !mayLead(entry.tasks).some((m) => isThisMachine(m, entry.name)))
    return { why: `${me} isn't one of the machines that may lead ${entry.name} (team.json tasks.lead and tasks.standby; a6g register after a change)` };
  const unfit = await unfitToTake(entry, store);
  if (unfit) return { why: unfit };
  let able: { kept: string | null } | { why: string };
  try {
    able = await canLead(entry.home, loadTeam(entry.home, { strict: false }), was.number);
  } catch (error) {
    able = { why: `its checkout can't be read from here (${first(error)})` };
  }
  if ("why" in able) return able;
  const aside = able.kept ? ` ${keptWords(entry.home, able.kept)}` : "";
  const at = new Date().toISOString();
  const over = (from: Lease): Lease => ({
    ...{ number: from.number + 1, machine: me, beat: 1, at, since: at, by, from: from.machine },
    ...(from.turns ? { turns: from.turns } : {}),
  });
  let lease = over(was);
  let from = was;
  for (let tries = 0; !(await store.lead.swap(lease, from)); tries++) {
    const now: Lease | null = by === "command" && tries < 5 ? await store.lead.read() : null;
    if (!now || now.ended || now.number !== was.number || now.machine !== was.machine)
      return { why: `the lead changed or was heard from in the same moment; look again.${aside}` };
    from = now;
    lease = over(now);
  }
  keepCopy(entry.run, lease, false);
  noteTrail(entry, entry.run, { does: "lead.taken", target: `lease ${lease.number}`, detail: `from machine:${was.machine}` });
  const taken = await finishTakeover(entry, store, lease);
  return "why" in taken ? { why: `${taken.why}.${aside}`.replace(/\.$/, "") } : { ...taken, kept: able.kept };
}

// Everything between holding the lease and leading. Until it's through, this machine holds the lead and does nothing with
// it, and the lease says what it waits for. What it writes is the factory's doing, not whoever asked for it.
const finishTakeover = (entry: RegistryEntry, open: Store, lease: Lease): Promise<Taken> =>
  asCode("takeover", async () => {
    let taken: Taken;
    try {
      taken = await takenOver(entry, open, lease);
    } catch (error) {
      taken = { why: first(error) };
    }
    const waits = "why" in taken ? taken.why.slice(0, 300) : null;
    if (waits !== (lease.waits ?? null)) {
      const { waits: _was, ...rest } = lease;
      const next: Lease = { ...rest, beat: lease.beat + 1, ...(waits ? { waits } : {}) };
      // Said beside the rest: another machine's beat, or none, changes nothing of what was done.
      if (await open.lead?.swap(next, lease).catch(() => false)) keepCopy(entry.run, next, waits === null);
    }
    return taken;
  });
async function takenOver(entry: RegistryEntry, open: Store, lease: Lease): Promise<Taken> {
  const store = fence(open, lease.number, entry.name);
  // As it is in the checkout now that it's the remote's.
  const team = loadTeam(entry.home, { strict: false });
  let why: string | null;
  if (throughHost(team)) why = (await withdrawLandings(entry.home, team)) ?? (await fromHost(entry.home, team));
  else why = markRemote(entry.home, team, lease);
  why ??= await takeRules(store, entry.run, entry.name, true);
  if (why) return { why };
  await moveVersions(store);
  const status = (await store.team())?.status ?? null;
  const { controls, unproven } = await askedOf(store, entry.run);
  adoptControls(entry, controls, { state: status?.state ?? null, at: status?.at ?? null });
  const subscriptions = adoptSubscriptions(entry.name, lease.from, status?.subscriptions);
  const staysPaused = stayPaused(entry.run, controls, status);
  const there = keepElsewhere(entry, status?.release);
  const { closed, skipped } = await closeWhatMerged(entry.home, team, store);
  // What was taken is what's known from here on: the watchdog's first look as the lead takes nothing else as it stands.
  trustTaken(entry.run, controls);
  setWorker(entry, false);
  keepCopy(entry.run, lease, true);
  return { lease, closed, skipped, kept: null, unproven, staysPaused, subscriptions, release: there?.id ? `${elsewhereWords(there)}.` : null };
}

// What the operator should know of a takeover, besides that it happened.
const takenWords = (entry: RegistryEntry, { closed, skipped, kept, unproven, staysPaused, subscriptions, release }: TakenOver): string[] =>
  [
    closed.length ? `Merged there and closed here: ${closed.map((id) => `#${id}`).join(", ")}.` : "",
    skipped.length ? `Merged there and still open: ${skipped.join("; ")}.` : "",
    kept ? keptWords(entry.home, kept) : "",
    staysPaused ? `It stays paused, as it was: a6g resume ${entry.name} starts it.` : "",
    unproven.length
      ? `Nothing signed proves ${unproven.join(", or ")} that's in the store, so ${unproven.length === 1 ? "it wasn't" : "they weren't"} taken: if you asked for ${unproven.length === 1 ? "it" : "them"}, do so again, on the web app or here.`
      : "",
    subscriptions ?? "",
    release ?? "",
  ].filter(Boolean);

// The registry says what this machine does for the team now, which every command here goes by.
function setWorker(entry: RegistryEntry, worker: boolean): void {
  const now = readRegistry(entry.name) ?? entry;
  const { worker: _was, ...rest } = now;
  writeJson(registryFile(entry.name), worker ? { ...rest, worker: true, standsBy: now.standsBy ?? "waits" } : rest);
}

// Another machine leads: this one's planner stops, and what only this checkout has is kept aside. What the operator
// should know of, or null. That it's a worker now is written last, so one that's cut short is done again.
function standDown(entry: RegistryEntry, lease: Lease, number: number, log: (text: string) => void): string | null {
  const planner = retirePlanner(entry.run);
  if (planner)
    log(
      `planner ${planner} ${
        runner.message(
          planner,
          `${lease.machine} leads this team now (lease ${lease.number}), with a planner of its own. Stand down: start no members, queue no merges, change no tasks or documents, and message nobody; the factory refuses it from here. Members of yours still at work finish, and hand in through the task graph. When a report of theirs reaches you, end your turn without acting on it.`
        )
          ? "was told to stand down"
          : "is retired; it couldn't be told"
      }`
    );
  for (const file of ["unpushed.json", "dispatch.json"]) rmSync(join(entry.run, file), { force: true });
  let left: string | null = null;
  try {
    const result = letGo(entry.home, loadTeam(entry.home, { strict: false }), number);
    if ("why" in result) left = `${machineName()} stopped leading ${entry.name}, and ${result.why}. Put that right before it leads again.`;
    else if (result.kept)
      left = `${machineName()} stopped leading ${entry.name} with commits that never reached the remote: they're in ${entry.home} as the branch ${result.kept}. ${lease.machine} doesn't have them; the tasks they were for are still open.`;
  } catch (error) {
    left = `${machineName()} stopped leading ${entry.name}, and its checkout couldn't be put back to the remote's (${first(error)}).`;
  }
  setWorker(entry, true);
  return left;
}

// The dispatcher, before each thing it does (lib/dispatcher.ts): why this machine no longer leads as it did when the look
// began, or null.
export async function leadGone(entry: Pick<RegistryEntry, "name" | "run">, team: Pick<Team, "tasks">, store: Store): Promise<string | null> {
  if (!store.lead || !asksWhoLeads(team.tasks, entry.run)) return null;
  const never = neverLeased(team.tasks, entry.run);
  let lease: Lease | null;
  try {
    lease = await store.lead.read();
  } catch (error) {
    if (never) return null;
    throw error;
  }
  const number = leaseCopy(entry.run)?.lease.number ?? 0;
  return number || inForce(lease) || !leased(team.tasks) ? notLeading(lease, number, entry.name) : "no machine leads the team yet";
}

// --- Schedules' turns ------------------------------------------------------------------------------------------------

// Which turns were taken is in each machine's own ledger (lib/dispatcher.ts), which the next lead doesn't have. So on a
// team with a lease they're noted beside it too, before they're begun: one that's cut off half way is this machine's to
// go on with, and nobody's to begin again.
const TURNS_KEPT = 3;
const withoutTurn = (key: string): string => [...key.split(":").slice(0, 2), key.split(":").at(-1)].join(":");
// The last few of each, since two machines near a turn's end may not agree which one it is.
export const keepTurns = (turns: Turn[]): Turn[] =>
  turns.filter((turn, i) => turns.slice(i + 1).filter((later) => withoutTurn(later.key) === withoutTurn(turn.key)).length < TURNS_KEPT);
type Lead = Pick<RegistryEntry, "name" | "run">;
// Those another machine took.
export async function turnsElsewhere(entry: Lead, team: Pick<Team, "tasks">, store: Store): Promise<Turn[]> {
  if (!store.lead || !leaseCopy(entry.run) || !asksWhoLeads(team.tasks, entry.run)) return [];
  return ((await store.lead.read())?.turns ?? []).filter((turn) => !isThisMachine(turn.machine, entry.name));
}
// Whether a turn is this machine's to take, noted as such.
export async function takeTurn(entry: Lead, team: Pick<Team, "tasks">, store: Store, key: string): Promise<boolean> {
  if (!store.lead || !leaseCopy(entry.run) || !asksWhoLeads(team.tasks, entry.run)) return true;
  // The watchdog's beat may come between.
  for (let attempt = 0; attempt < 5; attempt++) {
    const lease = inForce(await store.lead.read());
    if (!lease) return true;
    if (!isThisMachine(lease.machine, entry.name)) return false;
    const taken = lease.turns?.find((turn) => turn.key === key);
    if (taken) return isThisMachine(taken.machine, entry.name);
    const at = new Date().toISOString();
    const turns = keepTurns([...(lease.turns ?? []), { key, at, machine: machineName() }]);
    if (await store.lead.swap({ ...lease, beat: lease.beat + 1, at, turns }, lease)) return true;
  }
  return false;
}

// How long the store must have been unreadable before the operator hears of it.
const UNREAD_MIN = 15;
const unreadFile = (run: string): string => join(run, ".lead-unread-since");

interface Says {
  log(text: string): void;
  alert(kind: string, text: string): Promise<void>;
  once(name: string, minutes: number): boolean;
}
// The watchdog, first in each of its runs for a team on several machines: this machine's word that it still leads, or a
// look at whether the one that does was heard from. Resolves to the team's entry as it stands on this machine, or null
// when that can't be told, and then nothing of the lead's work is done.
export async function keepLead(entry: RegistryEntry, { log, alert, once }: Says): Promise<RegistryEntry | null> {
  if (!asksWhoLeads(entry.tasks, entry.run)) return entry;
  const tasks = entry.tasks as NonNullable<RegistryEntry["tasks"]>;
  const never = neverLeased(tasks, entry.run);
  const me = machineName();
  const may = mayLead(tasks).some((m) => isThisMachine(m, entry.name));
  const again = (): RegistryEntry => readRegistry(entry.name) ?? entry;
  // With no lease to go by, a store that can't be read stops nothing that it didn't before.
  const unread = async (error: unknown): Promise<void> => {
    const mark = unreadFile(entry.run);
    if (!existsSync(mark)) writeFileSync(mark, "");
    if (once("lead-unread", 60)) log(`couldn't settle who leads the team (${first(error)}), so nothing of the lead's work is done here`);
    const minutes = Math.round((Date.now() - statSync(mark).mtimeMs) / 60_000);
    if (minutes >= UNREAD_MIN && once("lead-unread-told", AGAIN_MIN))
      await alert(
        "lead-unread",
        `${entry.name}'s task store hasn't been read from ${me} for ${minutes} minutes (${first(error)}), so it isn't known which machine leads it${entry.worker ? ", and this one, which stands by, can't take over" : ": nothing merges, and nobody is ticked or started here, until it's back"}.`
      );
  };
  let store: Store;
  try {
    store = await mine(entry);
  } catch (error) {
    if (never) return entry;
    if (!entry.worker || may) await unread(error);
    return may || !entry.worker ? null : entry;
  }
  try {
    let lease: Lease | null;
    try {
      lease = await firstLease(store, { name: entry.name, tasks });
    } catch (error) {
      if (never) return entry;
      await unread(error);
      return null;
    }
    rmSync(unreadFile(entry.run), { force: true });
    if (!lease || !store.lead) {
      // Nobody stands by any more, and the lease was let go: tasks.lead leads as it did before there was one.
      if (!leased(tasks)) {
        dropCopy(entry.run);
        return entry;
      }
      if (once("lead-none", 60)) log(`no machine leads the team yet: a6g register it on ${tasks.lead}`);
      if (leaseCopy(entry.run)?.ready && once("lead-lost", AGAIN_MIN))
        await alert(
          "lead-lost",
          `${entry.name}'s lease is gone from its task store, so ${me} no longer leads it. ${tasks.lead} takes it again by itself while its watchdog runs. If ${tasks.lead} is gone for good, name another machine in tasks.lead and register it there.`
        );
      return entry.worker ? entry : null;
    }
    const was = leaseCopy(entry.run);
    if (isThisMachine(lease.machine, entry.name)) {
      // Taken off this machine while this ran (releaseLead): it isn't to be led again by a run that began before.
      if (!readRegistry(entry.name)) return null;
      const { released: _was, ...held } = lease;
      // Under the name it has now: a lease it took before it was renamed is still its own.
      const next: Lease = { ...held, machine: me, beat: lease.beat + 1, at: new Date().toISOString() };
      if (!(await store.lead.swap(next, lease))) return null;
      lease = next;
      const ready = isReady(lease, was);
      keepCopy(entry.run, lease, ready);
      if (!ready) {
        const done = await finishTakeover(entry, store, lease);
        if ("why" in done) {
          if (once(`lead-stuck-${lease.number}`, AGAIN_MIN)) {
            log(`holds the lead and can't take over yet: ${done.why}`);
            await alert(
              `lead-stuck-${lease.number}`,
              `${me} holds the lead of ${entry.name} and can't take over: ${done.why}. Nothing merges until it can.`
            );
          }
          return null;
        }
        await tellTaken(entry, done, alert);
      } else if (entry.worker) setWorker(entry, false);
      actAsLead(entry.name, lease.number);
      return again();
    }
    const copy = keepCopy(entry.run, lease, false);
    // One that led, by a lease or before there was one, and hasn't stood down, or not to the end.
    const led = was !== null && isThisMachine(was.lease.machine, entry.name);
    if (led || !entry.worker) {
      log(`${lease.machine} leads the team now (lease ${lease.number}): this machine stands down`);
      const left = standDown(entry, lease, led ? was.lease.number : lease.number - 1, log);
      if (left) await alert(`lead-left-${lease.number}`, left);
    }
    if (!may || lease.released) return again();
    const silent = (Date.now() - Date.parse(copy.seen.since)) / 60_000;
    const after = tasks.takeOverAfterMin;
    if (after !== undefined && silent >= after) {
      const done = await takeLead(again(), store, lease, "lapsed");
      if ("why" in done) {
        if (once(`lead-silent-${lease.number}`, AGAIN_MIN)) {
          log(`${lease.machine} hasn't been heard from for ${Math.round(silent)} min, and this machine can't take over: ${done.why}`);
          await alert(
            `lead-silent-${lease.number}`,
            `${entry.name} has no lead: ${lease.machine} hasn't been heard from for ${Math.round(silent)} minutes, and ${me} can't take over: ${done.why}.`
          );
        }
        return again();
      }
      log(`took over the lead from ${lease.machine}, silent for ${Math.round(silent)} min (lease ${done.lease.number})`);
      await tellTaken(entry, done, alert, Math.round(silent));
      actAsLead(entry.name, done.lease.number);
      return again();
    }
    if (after === undefined && silent >= SILENT_MIN && once(`lead-silent-${lease.number}`, AGAIN_MIN))
      await alert(
        `lead-silent-${lease.number}`,
        `${entry.name} has no lead: ${lease.machine} hasn't been heard from for ${Math.round(silent)} minutes. ${me} stands by: a6g start ${entry.name} --take-over there makes it the lead.`
      );
    return again();
  } catch (error) {
    if (once("lead-failed", 60)) log(`couldn't settle who leads the team (${first(error)}), so nothing of the lead's work is done here`);
    return null;
  } finally {
    await store.close();
  }
}

// a6g start <team> --take-over: this machine takes the lead now, whether the one that has it is silent or not.
export async function takeOver(entry: RegistryEntry): Promise<{ ok: boolean; said: string }> {
  const me = machineName();
  const no = (why: string): { ok: boolean; said: string } => ({ ok: false, said: `${me} doesn't lead ${entry.name}: ${why}` });
  if (!leased(entry.tasks))
    return {
      ok: false,
      said: `${entry.name} names no machine to stand by (team.json tasks.standby), so there's no lead to take over; a6g register after a change`,
    };
  const store = await mine(entry);
  try {
    // On the machine tasks.lead names, the first lease too.
    const was = await firstLease(store, { name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> });
    if (!was) {
      const named = entry.tasks?.lead;
      return no(
        `there's no lease to take yet, and the first is ${named}'s: a6g register there, with tasks.standby in its team.json too, so that it knows it can lose the lead. If ${named} is gone for good, name ${me} in tasks.lead and register here`
      );
    }
    if (isThisMachine(was.machine, entry.name) && isReady(was, leaseCopy(entry.run))) {
      keepCopy(entry.run, was, true);
      return { ok: true, said: `${me} leads ${entry.name} already (lease ${was.number})` };
    }
    const done = await takeLead(entry, store, was, "command");
    if ("why" in done) return no(done.why);
    const before = isThisMachine(was.machine, entry.name)
      ? ""
      : `; ${was.machine} did, last heard from ${was.at.slice(0, 16).replace("T", " ")} UTC, and stands down within a minute if it's running`;
    return { ok: true, said: [`${me} leads ${entry.name} now (lease ${done.lease.number}${before}).`, ...takenWords(entry, done)].join(" ") };
  } finally {
    await store.close();
  }
}

async function tellTaken(entry: RegistryEntry, done: TakenOver, alert: (kind: string, text: string) => Promise<void>, silent?: number): Promise<void> {
  const { lease } = done;
  const from = sameMachine(lease.from, lease.machine, entry.name) ? null : lease.from;
  await alert(
    `lead-taken-${lease.number}`,
    [
      `${lease.machine} leads ${entry.name} now${from ? `, in place of ${from}` : ""}${silent ? `, which hadn't been heard from for ${silent} minutes` : ""}.`,
      ...takenWords(entry, done),
      "Reviews are kept on the machine that made them, so what was approved and not merged is reviewed again.",
      from ? `When ${from} is back it stands down by itself.` : "",
    ]
      .filter(Boolean)
      .join(" ")
  );
}

// The operator took the team off its lead (a6g unregister): nobody takes over on their own.
export async function releaseLead(entry: RegistryEntry, store: Store): Promise<void> {
  // The dispatcher may be noting a schedule's turn in the same moment (takeTurn), which leaves neither of them out.
  for (let attempt = 0; attempt < 5 && asksWhoLeads(entry.tasks, entry.run); attempt++) {
    const lease = inForce(await store.lead?.read());
    if (!lease || !isThisMachine(lease.machine, entry.name)) break;
    if (await store.lead?.swap({ ...lease, beat: lease.beat + 1, released: true }, lease)) break;
  }
  dropCopy(entry.run);
}

// --- When team.json names nobody to stand by any more ------------------------------------------------------------------

type Settled = Pick<Team, "name" | "tasks">;
// Why a6g register can't take a team without tasks.standby here yet, or null. While a lease is in force it says who leads,
// so the one that has it lets go first, and only where tasks.lead says it goes on leading.
export async function leaseInTheWay(team: Settled, run: string): Promise<string | null> {
  if (team.tasks.store !== "mongo" || leased(team.tasks)) return null;
  let lease: Lease | null;
  let machines: TeamMachine[];
  try {
    const store = await openStore(team, run);
    try {
      lease = inForce(await store.lead?.read());
      machines = (lease && (await store.machines?.all())) || [];
    } finally {
      await store.close();
    }
  } catch (error) {
    return leaseCopy(run) ? `its task store can't be read (${first(error)}), so it isn't known which machine leads it` : null;
  }
  if (!lease) {
    dropCopy(run);
    return null;
  }
  const { lead } = team.tasks;
  const has = `${isThisMachine(lease.machine, team.name) ? "this machine" : lease.machine} has its lease (${lease.number}), from when team.json named machines to stand by`;
  if (isThisMachine(lease.machine, team.name) && (lead === null || isThisMachine(lead, team.name)))
    return isReady(lease, leaseCopy(run)) ? null : `${has}, and hasn't finished taking over: a6g status ${team.name} says what it waits for`;
  if (lead !== null && oneMachine(lease.machine, lead, machines))
    return `${has}: a6g register there first, which lets it go, then a6g register --worker here`;
  return `${has}, and tasks.lead is ${lead ?? "nobody"}, so there would be two leads. Name ${lease.machine} in tasks.lead, or put tasks.standby back and run a6g start ${team.name} --take-over on ${lead ?? "the machine that's to lead"}; then a6g register on the one that leads, which lets the lease go, and a6g register --worker on the other`;
}
// Before it's registered, on the machine that tasks.lead names: a team it was taken off left no copy of the lease here
// (releaseLead), and without one it would take itself for the lead though another has taken over since.
export async function learnWhoLeads(team: Settled, run: string): Promise<void> {
  if (team.tasks.store !== "mongo" || !leased(team.tasks) || !isThisMachine(team.tasks.lead, team.name) || leaseCopy(run)) return;
  try {
    const store = await openStore(team, run);
    try {
      const lease = inForce(await store.lead?.read());
      if (!lease || isThisMachine(lease.machine, team.name)) return;
      mkdirSync(run, { recursive: true });
      keepCopy(run, lease, false);
    } finally {
      await store.close();
    }
  } catch {
    // Whoever leads is asked again before anything only the lead does (lib/lead.ts holdLead).
  }
}
// Then, once it's registered: the lease goes, and its number stays for the next. Resolves to what to say, or null.
export async function letLeaseGo(team: Settled, run: string): Promise<string | null> {
  if (team.tasks.store !== "mongo" || leased(team.tasks)) return null;
  const store = await openStore(team, run);
  try {
    // The watchdog's beat may come between.
    for (let attempt = 0; attempt < 5; attempt++) {
      const lease = inForce(await store.lead?.read());
      if (!lease || !isThisMachine(lease.machine, team.name)) return null;
      if (await store.lead?.swap({ ...lease, beat: lease.beat + 1, ended: true }, lease)) {
        dropCopy(run);
        noteTrail(team, run, { does: "lead.let-go", target: `lease ${lease.number}` });
        return `${machineName()} let go of the team's lease: it leads as tasks.lead, and no machine takes over`;
      }
    }
    return null;
  } finally {
    await store.close();
  }
}

// --- What a6g status says of it ------------------------------------------------------------------------------------------

export interface LeadLook {
  lease: Lease;
  // Minutes since it was last heard from, by this machine's own clock; 0 for this machine's own, and for one just heard.
  silentMin: number;
  // What the machine that holds it still waits for before it leads.
  waits: string | null;
  // Why this machine, which stands by, couldn't take over; and what it would have to be told again if it did.
  unable: string | null;
  unproven: string[];
  // What the lead has of its own that this machine hasn't, so a team it took over would be without: in words.
  lacks: string | null;
}
// What this machine keeps of its own for a team (lib/tasks/teams.ts LeadsOwn).
export const ownOf = (team: string, run: string): LeadsOwn => ({ connections: Object.keys(connectionsOf(team)).sort(), secrets: secretNames(run) });
function lacksOf(team: string, theirs: LeadsOwn | undefined, here: LeadsOwn, subscriptions: string[]): string | null {
  const connections = (theirs?.connections ?? []).filter((kind) => isKind(kind) && !here.connections.includes(kind));
  const secrets = (theirs?.secrets ?? []).filter((name) => !here.secrets.includes(name));
  const said = [
    ...connections.map((kind) => `the connection to ${KINDS[kind as KindId].title} (a6g connect ${kind} --team ${team})`),
    ...secrets.map((name) => `the releases' secret ${name} (a6g release secret ${name})`),
    ...subscriptions.map((name) => `the subscription ${name} (a6g subscriptions add ${name})`),
  ];
  return said.length ? said.join(", ") : null;
}
// Null for a team without a lease.
export async function lookAtLead(entry: Pick<RegistryEntry, "name" | "tasks" | "run">, store: Store): Promise<LeadLook | null> {
  if (!store.lead || !asksWhoLeads(entry.tasks, entry.run)) return null;
  const lease = inForce(await store.lead.read());
  if (!lease) return null;
  const copy = leaseCopy(entry.run);
  const mine = isThisMachine(lease.machine, entry.name);
  const same = copy?.lease.number === lease.number && copy.seen.beat === lease.beat;
  const next = !mine && mayLead(entry.tasks).some((m) => isThisMachine(m, entry.name));
  const unable = next ? await unfitToTake(entry, store) : null;
  const theirs = next ? (await store.team())?.status : null;
  return {
    lease,
    silentMin: !mine && same ? (Date.now() - Date.parse(copy.seen.since)) / 60_000 : 0,
    waits: mine ? (isReady(lease, copy) ? null : (lease.waits ?? "it hasn't finished taking over yet")) : (lease.waits ?? null),
    unable,
    unproven: next && !unable ? (await askedOf(store, entry.run)).unproven : [],
    lacks: next ? lacksOf(entry.name, theirs?.own, ownOf(entry.name, entry.run), subscriptionsMissing(entry.name, theirs?.subscriptions)) : null,
  };
}

// Who leads and when it was last heard from; null for a team without a lease.
export async function describeLead(entry: RegistryEntry): Promise<string | null> {
  if (!asksWhoLeads(entry.tasks, entry.run)) return null;
  const others = mayLead(entry.tasks);
  try {
    const store = await mine(entry);
    try {
      const look = await lookAtLead(entry, store);
      if (!look) return others.length ? `no machine leads it yet; ${others.join(", ")} may, and ${entry.tasks?.lead} is first` : null;
      const { lease, silentMin, waits, unable, unproven, lacks } = look;
      const how = waits
        ? ` holds the lead (lease ${lease.number}) and can't take over yet: ${waits}`
        : ` leads (lease ${lease.number})${lease.released ? ", taken off it by you" : silentMin > 5 ? `, not heard from for ${Math.round(silentMin)} min` : ""}`;
      const next = others.filter((m) => !sameMachine(m, lease.machine, entry.name)).join(", ") || "nobody";
      const when = entry.tasks?.takeOverAfterMin === undefined ? " by your command" : ` after ${entry.tasks.takeOverAfterMin} min`;
      const here = unable
        ? `. This machine can't yet: ${unable}`
        : unproven.length
          ? `. Nothing signed proves ${unproven.join(", or ")} it leads by, so this machine wouldn't take ${unproven.length === 1 ? "it" : "them"} over`
          : "";
      const without = lacks ? `. Leading, this machine would be without what ${lease.machine} has: ${lacks}` : "";
      return `${lease.machine}${how}; ${next} may take over${when}${here}${without}`;
    } finally {
      await store.close();
    }
  } catch (error) {
    return neverLeased(entry.tasks, entry.run) ? null : `who leads couldn't be read (${first(error)})`;
  }
}

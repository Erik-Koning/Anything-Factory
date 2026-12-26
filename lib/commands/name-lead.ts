// A team's lead, asked from the web app to let another Mac build for the team, or lead it (lib/macs.ts applyMacAsks runs
// this as a job, a6g act <team> <id>): sees to it that the team's rules say so, on the integration branch every Mac reads.
// For one that joins they name this machine as the lead (tasks.lead); for one that's to lead they name it as one that may
// (tasks.standby). Rules that do, and are pushed, need nothing. Otherwise it changes that one line of .a6g/team.json,
// commits it and pushes the branch, all of it under the merge lock, so no merge finds the checkout half changed and two asks
// at once take turns, and registers the team again. What keeps it from that is said with what to do, and leaves everything
// as it was.
//
// From the first of those on, the team is reviewed and merged as the remote has it, so the branches that were handed in here
// and wait for review are pushed before anything names a lead.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { loadTeam, type RawTeam, type Team } from "../config.ts";
import { Stop, tail } from "../carrying-out.ts";
import { firstLease } from "../lead.ts";
import { acquire } from "../lock.ts";
import { machineName } from "../machine.ts";
import { asSigned, keepNaming } from "../macs.ts";
import { pathWord, underHome } from "../orders.ts";
import { readRegistry, type RegistryEntry, teamFile } from "../paths.ts";
import { unproven } from "../signed-asks.ts";
import { type Control, macSaidControl } from "../tasks/controls.ts";
import { macFrom, macOf, macOpen, type MacProgress } from "../tasks/mac.ts";
import { fetchRemote, gitSaid, pushIntegration, remoteOf } from "../tasks/machines.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { a6g } from "./act.ts";

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

// team.json with its tasks as `change` has them, changing only that line where the file allows it (`tries`), so the commit is
// one line and the operator's formatting stays; otherwise written out whole.
function withTasks(text: string, change: RawTeam["tasks"], tries: (text: string) => string[]): string {
  const raw = JSON.parse(text) as RawTeam;
  const wanted = { ...raw, tasks: { ...raw.tasks, ...change } };
  for (const edited of tries(text))
    try {
      if (isDeepStrictEqual(JSON.parse(edited), wanted)) return edited;
    } catch {}
  return `${JSON.stringify(wanted, null, 2)}\n`;
}
export function withLead(text: string, lead: string): string {
  const set = `"lead": ${JSON.stringify(lead)}`;
  return withTasks(text, { lead }, (was) => [was.replace(/"lead"\s*:\s*null/, set), was.replace(/"store"\s*:\s*"mongo"/, `$&, ${set}`)]);
}
export function withStandby(text: string, name: string): string {
  const standby = [...((JSON.parse(text) as RawTeam).tasks?.standby ?? []), name];
  const set = `"standby": [${standby.map((each) => JSON.stringify(each)).join(", ")}]`;
  return withTasks(text, { standby }, (was) => [
    was.replace(/"standby"\s*:\s*\[[^\]]*\]/, set),
    was.replace(/("tasks"\s*:\s*\{[^}]*"lead"\s*:\s*"[^"]*")/, `$1, ${set}`),
  ]);
}

// What the rules are to say, and how that's put in.
interface Naming {
  // Whether rules with these tasks say it already.
  says: (tasks: RawTeam["tasks"]) => boolean;
  put: (text: string) => string;
  commit: string;
  // Said of rules that can't, and of ones that do but aren't pushed or registered.
  what: string;
}
const nameHere = (here: string): Naming => ({
  says: (tasks) => Boolean(tasks?.lead),
  put: (text) => withLead(text, here),
  commit: `Team: ${here} leads it, so another Mac can build for it, asked from the web app`,
  what: `name ${here} as its lead`,
});
// A machine is known by the name it has now, and by those it had.
const nameThere = (name: string, names: readonly string[]): Naming => ({
  says: (tasks) => [tasks?.lead, ...(tasks?.standby ?? [])].some((each) => typeof each === "string" && names.includes(each)),
  put: (text) => withStandby(text, name),
  commit: `Team: ${name} may lead it, asked from the web app`,
  what: `name ${name} as one that may lead`,
});

// Whether the rules on the remote's integration branch say it, as another Mac reads them.
function saidThere(team: Team, naming: Naming): boolean {
  const tip = fetchRemote(team.home, remoteOf(team), team.branch);
  if (!tip) return false;
  try {
    return naming.says((JSON.parse(git(team.home, "show", `${tip}:.a6g/team.json`).stdout) as RawTeam).tasks);
  } catch {
    return false;
  }
}

// The branches handed in here and not merged, which only this checkout has: pushed, so that they're reviewed and merged
// from the remote as every branch is from then on, and reworked on either Mac.
async function pushHandedIn(team: Team, store: Store, again: string): Promise<void> {
  for (const { id, branch, status } of await store.tasks.all()) {
    if (!branch || status === "done" || status === "rejected" || git(team.home, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status !== 0)
      continue;
    const pushed = git(team.home, "push", "--quiet", remoteOf(team), `refs/heads/${branch}:refs/heads/${branch}`);
    if (pushed.status !== 0)
      throw new Stop(
        `#${id}'s branch, ${branch}, couldn't be pushed to ${remoteOf(team)}, where the team's work is reviewed from once it's on several Macs.`,
        tail(gitSaid(pushed)),
        `Put that right in the team's checkout on ${machineName()} (${underHome(team.home)}). ${again}`
      );
  }
}

// A team's checkout is the merges' own: what's changed in it is changed under their lock.
const LOCK_MIN = 60;

// Puts it in the rules, and pushes them. Everything that would stop it is looked at first.
async function putIn(entry: RegistryEntry, team: Team, store: Store, naming: Naming): Promise<void> {
  const here = machineName();
  const home = underHome(team.home);
  const file = teamFile(team.home);
  const again = `Then ask again from the team's page.`;
  if (team.tasks.store !== "mongo") throw new Stop("The team's tasks aren't in MongoDB, where another Mac could reach them.", null, again);
  if (!team.push)
    throw new Stop(
      "The team pushes its work nowhere, so another Mac couldn't get it.",
      null,
      `On ${here}, give it a remote in ${underHome(file)} ("push": {"remote": "origin"}) and commit that on ${team.branch}. ${again} To take it in:`,
      `a6g register ${pathWord(team.home)}`
    );
  const look = (): void => {
    const at = git(team.home, "symbolic-ref", "--quiet", "--short", "HEAD").stdout.trim();
    if (at !== team.branch)
      throw new Stop(
        `The team's checkout on ${here} (${home}) is on ${at || "no branch"}, not on ${team.branch}.`,
        null,
        `Put it back on ${team.branch}. ${again}`
      );
    if (git(team.home, "status", "--porcelain").stdout.trim())
      throw new Stop(
        `The team's checkout on ${here} (${home}) has changes that aren't committed.`,
        null,
        `Commit them or put them away. ${again} To see them, on ${here}:`,
        `git -C ${pathWord(team.home)} status`
      );
  };
  // What can be said at once isn't said after an hour's merge.
  look();
  const release = await acquire(team.home, "merge", {
    waitMin: LOCK_MIN,
    holder: `a6g act ${entry.name}: the team's rules`,
    onWait: (text) => console.error(`act: ${text}`),
  });
  if (!release) throw new Stop(`Merges have kept the team's checkout on ${here} busy for an hour.`, null, again);
  try {
    look();
    const may = git(team.home, "push", "--quiet", "--dry-run", remoteOf(team), `refs/heads/${team.branch}:refs/heads/${team.branch}`);
    if (may.status !== 0) throw new Stop(`${here} can't push ${team.branch} to ${remoteOf(team)}.`, tail(gitSaid(may)), again);
    await pushHandedIn(team, store, again);
    // Another ask may have put it in while this one waited for its turn.
    const was = git(team.home, "rev-parse", "HEAD").stdout.trim();
    const before = readFileSync(file, "utf8");
    const changes = !naming.says((JSON.parse(before) as RawTeam).tasks);
    if (changes) {
      writeFileSync(file, naming.put(before));
      try {
        loadTeam(team.home);
      } catch (error) {
        writeFileSync(file, before);
        throw new Stop(
          `The team's rules can't ${naming.what} as they are.`,
          tail((error as Error).message),
          `Put that right in ${underHome(file)}. ${again}`
        );
      }
      const committed = git(team.home, "commit", "-q", "-m", naming.commit, "--", ".a6g/team.json");
      if (committed.status !== 0) {
        git(team.home, "reset", "--quiet", "--", ".a6g/team.json");
        writeFileSync(file, before);
        throw new Stop("That change of the team's rules couldn't be committed.", tail(gitSaid(committed)), again);
      }
    }
    const pushed = pushIntegration(team.home, loadTeam(team.home));
    if (!pushed.ok) {
      // Rules that only this machine has would hold up its merges, and no other Mac would have them.
      if (changes) git(team.home, "reset", "--quiet", "--keep", was);
      throw new Stop(`The team's rules couldn't be pushed to ${remoteOf(team)}, so they're as they were.`, pushed.said && tail(pushed.said), again);
    }
  } finally {
    release();
  }
  const registered = a6g(entry, ["register", entry.home]);
  if (registered.status !== 0)
    throw new Stop(
      `The team's rules ${naming.what} now, but it isn't registered with them.`,
      tail(registered.out),
      `On ${here}:`,
      `a6g register ${pathWord(team.home)}`
    );
  // What was handed in while the rules were on their way.
  await pushHandedIn(team, store, again);
}

export async function nameLead(entry: RegistryEntry, control: Control): Promise<number> {
  const here = machineName();
  const store = await openStore({ name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, entry.run);
  const say = (progress: Omit<MacProgress, "of">) => store.controls.create(macSaidControl(entry.name, here, { of: control.id, ...progress }));
  try {
    const ask = macFrom(control.mac);
    const forged = "problem" in ask ? ask.problem : unproven(control);
    if (forged || "problem" in ask) {
      console.error(`a6g: ${entry.name}: left ${control.id} alone: ${forged}`);
      return 1;
    }
    const state = macOf(asSigned(await store.controls.all()), ask.machine);
    if (state?.control.id !== control.id || !macOpen(state)) return 0;
    keepNaming(entry.name, control.id);
    const team = loadTeam(entry.home);
    let naming = nameHere(here);
    if (ask.do === "lead") {
      // By its record, which it keeps itself: the ask has its name as the web app knew it.
      const record = ((await store.machines?.all()) ?? []).find((m) => m.name === ask.name);
      if (!record) throw new Stop(`No machine of the team is called ${ask.name}.`, null, "Look at the team's Macs on its page, and ask again.");
      naming = nameThere(record.name, [record.name, ...record.formerly]);
    }
    const registered = readRegistry(entry.name)?.tasks;
    if (!(naming.says(team.tasks) && naming.says(registered) && saidThere(team, naming))) {
      await say({ step: "naming", problem: null });
      await putIn(entry, team, store, naming);
    } else if (ask.do === "join") return 0;
    // The first lease is the lead's own to take: until there's one, there's no lead to take over.
    if (ask.do === "lead") await firstLease(store, { name: entry.name, tasks: loadTeam(entry.home).tasks });
    await say({ step: "named", problem: null });
    console.info(`a6g: ${entry.name}'s rules ${naming.what}, on ${remoteOf(team)}`);
    return 0;
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop(`Something went wrong on ${here}.`, tail((error as Error).message));
    console.error(`a6g: ${entry.name}: ${stop.message}${stop.said ? ` (${stop.said})` : ""}`);
    await say({ step: "failed", stoppedAt: "naming", problem: stop.message, said: stop.said, fix: stop.fix, command: stop.command });
    return 1;
  } finally {
    await store.close();
  }
}

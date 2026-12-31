// A team's lead, asked from the web app to let another Mac build for the team, or lead it (lib/macs.ts applyMacAsks runs
// this as a job, a6g act <team> <id>): sees to it that the team's rules say so, on the integration branch every Mac reads.
// For one that joins they name this machine as the lead (tasks.lead); for one that's to lead they name it as one that may
// (tasks.standby). Rules that do, and are pushed, need nothing. Otherwise it makes a commit that changes that one line of
// .a6g/team.json, pushes it, takes it into the checkout and registers the team again, all of it but the last under the merge
// lock, so that two asks at once take turns with each other and with the merges. What keeps it from that is said with what to
// do, and leaves everything as it was.
//
// From the first of those on, the team is reviewed and merged as the remote has it, so the branches that were handed in here
// and wait for review are pushed before anything names a lead.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { took } from "../asks-taken.ts";
import { loadTeam, type RawTeam, type Team } from "../config.ts";
import { Stop, tail } from "../carrying-out.ts";
import { firstLease } from "../lead.ts";
import { acquire } from "../lock.ts";
import { machineName } from "../machine.ts";
import { asSigned, keepNaming, keepRulesPushing, rulesPushing } from "../macs.ts";
import { pathWord, underHome } from "../orders.ts";
import { readRegistry, type RegistryEntry, teamFile } from "../paths.ts";
import { unproven } from "../signed-asks.ts";
import { type Control, macSaidControl } from "../tasks/controls.ts";
import { macFrom, macOf, macOpen, type MacProgress, type MacState } from "../tasks/mac.ts";
import { fetchRemote, gitSaid, multiMachine, remoteOf } from "../tasks/machines.ts";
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
  const remote = remoteOf(team);
  for (const { id, branch, status } of await store.tasks.all()) {
    if (!branch || status === "done" || status === "rejected" || git(team.home, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status !== 0)
      continue;
    const pushed = git(team.home, "push", "--quiet", remote, `refs/heads/${branch}:refs/heads/${branch}`);
    if (pushed.status === 0) continue;
    // The remote's copy went on: another Mac reworked it. On a team on several Macs that copy is the one that counts anyway.
    const there = fetchRemote(team.home, remote, branch);
    if (there && (multiMachine(team) || holds(team.home, there, `refs/heads/${branch}`))) continue;
    throw new Stop(
      `#${id}'s branch, ${branch}, couldn't be pushed to ${remote}, where the team's work is reviewed from once it's on several Macs.`,
      tail(gitSaid(pushed)),
      `Put that right in the team's checkout on ${machineName()} (${underHome(team.home)}). ${again}`
    );
  }
}
const holds = (home: string, tip: string, commit: string): boolean => git(home, "merge-base", "--is-ancestor", commit, tip).status === 0;

const RULES = ".a6g/team.json";
// A commit on top of `head` with team.json as `text`, made without the checkout or its branch moving: until the remote has
// it, nothing here has changed. Signed where the repository signs its commits.
function commitOver(home: string, head: string, text: string, message: string): { commit: string } | { said: string } {
  const dir = mkdtempSync(join(tmpdir(), "a6g-rules-"));
  const at = { cwd: home, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: join(dir, "index") } } as const;
  try {
    let out = "";
    const step = (args: string[], input?: string): boolean => {
      const did = spawnSync("git", args, { ...at, ...(input === undefined ? {} : { input }) });
      out = did.status === 0 ? did.stdout.trim() : gitSaid(did);
      return did.status === 0;
    };
    if (!step(["ls-tree", head, "--", RULES])) return { said: out };
    const mode = out.split(" ")[0] || "100644";
    if (!step(["read-tree", head]) || !step(["hash-object", "-w", "--stdin", "--path", RULES], text)) return { said: out };
    if (!step(["update-index", "--cacheinfo", `${mode},${out},${RULES}`]) || !step(["write-tree"])) return { said: out };
    const tree = out;
    const signs = git(home, "config", "--type=bool", "commit.gpgsign").stdout.trim() === "true";
    return step(["commit-tree", tree, "-p", head, ...(signs ? ["-S"] : []), "-m", message]) ? { commit: out } : { said: out };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The rules' commit into the checkout, once the remote has it: one that never got there is let go of. The planner commits
// its own documents here without the merges' lock, so what it committed meanwhile stays, with this beside it.
function takeIn(entry: RegistryEntry, team: Team): void {
  const pushing = rulesPushing(entry.run);
  if (!pushing) return;
  const { home } = team;
  const { commit } = pushing;
  if (!holds(home, "HEAD", commit)) {
    const theirs = fetchRemote(home, remoteOf(team), team.branch);
    if (!theirs) throw new Stop(`${machineName()} can't read ${team.branch} from ${remoteOf(team)}.`);
    if (holds(home, theirs, commit)) {
      const merged = git(home, "merge", "--quiet", "--no-edit", commit);
      if (merged.status !== 0) {
        const said = gitSaid(merged);
        git(home, "merge", "--abort");
        throw new Stop(
          `The team's rules are changed on ${remoteOf(team)}, and the team's checkout on ${machineName()} (${underHome(home)}) couldn't take that in, so nothing merges until it does.`,
          tail(said),
          `Commit what's changed there, or put it away. It's tried again each minute.`
        );
      }
    }
  }
  keepRulesPushing(entry.run, null);
}

// A team's checkout is the merges' own: what's changed in it is changed under their lock.
const LOCK_MIN = 60;

async function locked<T>(entry: RegistryEntry, home: string, again: string | null, run: () => Promise<T>): Promise<T> {
  const release = await acquire(home, "merge", {
    waitMin: LOCK_MIN,
    // Seconds of work: before the merges that wait, whose line can take longer than this waits.
    first: true,
    holder: `a6g act ${entry.name}: the team's rules`,
    onWait: (text) => console.error(`act: ${text}`),
  });
  if (!release) throw new Stop(`Merges have kept the team's checkout on ${machineName()} busy for an hour.`, null, again);
  try {
    return await run();
  } finally {
    release();
  }
}
function register(entry: RegistryEntry, what: string): void {
  const registered = a6g(entry, ["register", entry.home]);
  if (registered.status !== 0)
    throw new Stop(
      `The team's rules ${what} now, but it isn't registered with them.`,
      tail(registered.out),
      `On ${machineName()}:`,
      `a6g register ${pathWord(entry.home)}`
    );
}

// Puts it in the rules, and pushes them. Everything that would stop it is looked at first, and the checkout takes the change
// in once the remote has it, so one that's refused, or a process that ends at any line, leaves the team as it was.
// `asked`: whether the ask still stands; it may be withdrawn while this waits for its turn.
async function putIn(
  entry: RegistryEntry,
  team: Team,
  store: Store,
  naming: Naming,
  { control, asked }: { control: string; asked: () => Promise<void> }
): Promise<void> {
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
  await locked(entry, team.home, again, async () => {
    look();
    await asked();
    const may = git(team.home, "push", "--quiet", "--dry-run", remoteOf(team), `refs/heads/${team.branch}:refs/heads/${team.branch}`);
    if (may.status !== 0) throw new Stop(`${here} can't push ${team.branch} to ${remoteOf(team)}.`, tail(gitSaid(may)), again);
    await pushHandedIn(team, store, again);
    const head = git(team.home, "rev-parse", "HEAD").stdout.trim();
    const before = git(team.home, "show", `${head}:${RULES}`).stdout;
    let commit = head;
    // Another ask may have put it in while this one waited for its turn.
    if (!naming.says((JSON.parse(before) as RawTeam).tasks)) {
      const text = naming.put(before);
      try {
        loadTeam(team.home, { text });
      } catch (error) {
        throw new Stop(
          `The team's rules can't ${naming.what} as they are.`,
          tail((error as Error).message),
          `Put that right in ${underHome(file)}. ${again}`
        );
      }
      const made = commitOver(team.home, head, text, naming.commit);
      if ("said" in made) throw new Stop("That change of the team's rules couldn't be committed.", tail(made.said), again);
      commit = made.commit;
    }
    await asked();
    if (commit !== head) keepRulesPushing(entry.run, { control, commit });
    const pushed = git(team.home, "push", "--quiet", remoteOf(team), `${commit}:refs/heads/${team.branch}`);
    if (pushed.status !== 0) {
      // Also one whose answer was lost: what the remote has says whether it got there.
      takeIn(entry, team);
      if (commit === head || !holds(team.home, "HEAD", commit))
        throw new Stop(`The team's rules couldn't be pushed to ${remoteOf(team)}, so they're as they were.`, tail(gitSaid(pushed)), again);
    } else takeIn(entry, team);
  });
  register(entry, naming.what);
  // What was handed in while the rules were on their way.
  await pushHandedIn(team, store, again);
}

// The ask was withdrawn, or another took its place, while this was at it.
class Withdrawn extends Error {}

export async function nameLead(entry: RegistryEntry, control: Control): Promise<number> {
  const here = machineName();
  const store = await openStore({ name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, entry.run);
  const say = (progress: Omit<MacProgress, "of">) => store.controls.create(macSaidControl(entry.name, here, { of: control.id, ...progress }));
  // Whatever it ends with is said before that's put down here: a job that couldn't say it is run again (applyMacAsks).
  const ended = (): void => took(control, "over", { part: "lead" });
  try {
    const ask = macFrom(control.mac);
    const forged = "problem" in ask ? ask.problem : unproven(control);
    if (forged || "problem" in ask) {
      ended();
      console.error(`a6g: ${entry.name}: left ${control.id} alone: ${forged}`);
      return 1;
    }
    const standing = async (): Promise<MacState | null> => {
      const now = macOf(asSigned(await store.controls.all()), ask.machine);
      return now?.control.id === control.id && macOpen(now) ? now : null;
    };
    const state = await standing();
    // One before this was cut short after its push. The team's merges wait for that, whatever became of the ask.
    if (rulesPushing(entry.run)) {
      keepNaming(entry.name, control.id);
      const team = loadTeam(entry.home);
      try {
        await locked(entry, team.home, null, async () => takeIn(entry, team));
        register(entry, "say who may lead it");
      } catch (error) {
        if (state) throw error;
        console.error(`a6g: ${entry.name}: ${(error as Error).message}`);
        return 1;
      }
      console.info(`a6g: ${entry.name}: the change of its rules is in ${underHome(team.home)} now`);
    }
    if (!state) {
      ended();
      return 0;
    }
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
      await putIn(entry, team, store, naming, {
        control: control.id,
        asked: async () => {
          if (!(await standing())) throw new Withdrawn("the ask doesn't stand any more");
        },
      });
    } else if (state.lead === "naming") {
      // Cut short after the rules had it: what was handed in meanwhile.
      await pushHandedIn(team, store, "Then ask again from the team's page.");
    } else if (ask.do === "join") {
      ended();
      return 0;
    }
    // The first lease is the lead's own to take: until there's one, there's no lead to take over.
    if (ask.do === "lead") await firstLease(store, { name: entry.name, tasks: loadTeam(entry.home).tasks });
    await say({ step: "named", problem: null });
    ended();
    console.info(`a6g: ${entry.name}'s rules ${naming.what}, on ${remoteOf(team)}`);
    return 0;
  } catch (error) {
    if (error instanceof Withdrawn) {
      ended();
      console.info(`a6g: ${entry.name}: left its rules as they were: ${error.message}`);
      return 0;
    }
    const stop = error instanceof Stop ? error : new Stop(`Something went wrong on ${here}.`, tail((error as Error).message));
    console.error(`a6g: ${entry.name}: ${stop.message}${stop.said ? ` (${stop.said})` : ""}`);
    await say({ step: "failed", stoppedAt: "naming", problem: stop.message, said: stop.said, fix: stop.fix, command: stop.command });
    ended();
    return 1;
  } finally {
    await store.close();
  }
}

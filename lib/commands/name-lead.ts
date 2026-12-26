// A team's lead, asked from the web app to let another Mac build for the team (lib/macs.ts applyMacAsks runs this as a job,
// a6g act <team> <id>): sees to it that the team's rules name this machine as the lead, on the integration branch every
// Mac clones. Rules that do, and are pushed, need nothing. Otherwise it puts tasks.lead in .a6g/team.json, commits it
// under the merge lock, as an upgrade's pin is, pushes the branch and those that wait for review there, since from then on
// they're reviewed as the remote has them, and registers the team again. What keeps it from that is said with what to do,
// before anything changes.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { loadTeam, type RawTeam, type Team } from "../config.ts";
import { Stop, tail } from "../carrying-out.ts";
import { machineName } from "../machine.ts";
import { pathWord, underHome } from "../orders.ts";
import { type RegistryEntry, teamFile } from "../paths.ts";
import { unproven } from "../signed-asks.ts";
import { type Control, macSaidControl } from "../tasks/controls.ts";
import { macFrom, macOf, macOpen, type MacProgress } from "../tasks/mac.ts";
import { fetchRemote, gitSaid, pushIntegration, remoteOf } from "../tasks/machines.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { a6g, commitOwn } from "./act.ts";

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

// team.json with `lead` in its tasks, changing only that where the file allows it, so the commit is one line and the
// operator's formatting stays; otherwise written out whole.
export function withLead(text: string, lead: string): string {
  const raw = JSON.parse(text) as RawTeam;
  const wanted = { ...raw, tasks: { ...raw.tasks, lead } };
  const set = `"lead": ${JSON.stringify(lead)}`;
  for (const edited of [text.replace(/"lead"\s*:\s*null/, set), text.replace(/"store"\s*:\s*"mongo"/, `$&, ${set}`)])
    try {
      if (isDeepStrictEqual(JSON.parse(edited), wanted)) return edited;
    } catch {}
  return `${JSON.stringify(wanted, null, 2)}\n`;
}

// Whether the rules on the remote's integration branch name a lead, as another Mac reads them.
function namedThere(team: Team): boolean {
  const tip = fetchRemote(team.home, remoteOf(team), team.branch);
  if (!tip) return false;
  try {
    return Boolean((JSON.parse(git(team.home, "show", `${tip}:.a6g/team.json`).stdout) as RawTeam).tasks?.lead);
  } catch {
    return false;
  }
}

// The branches handed in here and not merged, which only this checkout has: pushed, so that they're reviewed and merged
// from the remote as every branch is from then on, and reworked on either Mac.
async function pushHandedIn(team: Team, store: Store): Promise<void> {
  for (const { id, branch, status } of await store.tasks.all()) {
    if (!branch || status === "done" || status === "rejected" || git(team.home, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status !== 0)
      continue;
    const pushed = git(team.home, "push", "--quiet", remoteOf(team), `refs/heads/${branch}:refs/heads/${branch}`);
    if (pushed.status !== 0) throw new Stop(`#${id}'s branch, ${branch}, couldn't be pushed to ${remoteOf(team)}.`, gitSaid(pushed));
  }
}

// Names this machine in the rules and pushes them. Everything that would stop it is looked at first.
async function putIn(entry: RegistryEntry, team: Team, store: Store): Promise<void> {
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
  const may = git(team.home, "push", "--quiet", "--dry-run", remoteOf(team), `refs/heads/${team.branch}:refs/heads/${team.branch}`);
  if (may.status !== 0) throw new Stop(`${here} can't push ${team.branch} to ${remoteOf(team)}.`, tail(gitSaid(may)), again);

  const before = readFileSync(file, "utf8");
  let next: Team = team;
  if (team.tasks.lead === null) {
    writeFileSync(file, withLead(before, here));
    try {
      next = loadTeam(team.home);
    } catch (error) {
      writeFileSync(file, before);
      throw new Stop(
        `The team's rules can't name ${here} as its lead as they are.`,
        tail((error as Error).message),
        `Put that right in ${underHome(file)}. ${again}`
      );
    }
    const committed = commitOwn(entry, ".a6g/team.json", `Team: ${here} leads it, so another Mac can build for it, asked from the web app`);
    if (committed.status !== 0) {
      git(team.home, "reset", "--quiet", "--", ".a6g/team.json");
      writeFileSync(file, before);
      throw new Stop("Naming the lead in the team's rules couldn't be committed.", tail(committed.out), again);
    }
  }
  await pushHandedIn(next, store);
  const pushed = pushIntegration(team.home, next);
  if (!pushed.ok) throw new Stop(`${here} is named as the lead in the team's rules, but they aren't pushed.`, pushed.said && tail(pushed.said), again);
  const registered = a6g(entry, ["register", entry.home]);
  if (registered.status !== 0)
    throw new Stop(
      `The team's rules name ${here} as its lead now, but it isn't registered with them.`,
      tail(registered.out),
      `On ${here}:`,
      `a6g register ${pathWord(team.home)}`
    );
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
    const state = macOf(await store.controls.all(), ask.machine);
    if (state?.control.id !== control.id || !macOpen(state)) return 0;
    const team = loadTeam(entry.home);
    if (team.tasks.lead !== null && namedThere(team)) return 0;
    await say({ step: "naming", problem: null });
    await putIn(entry, team, store);
    await say({ step: "named", problem: null });
    console.info(`a6g: ${entry.name}'s rules name ${here} as its lead, on ${remoteOf(team)}`);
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

// The organisation a team is in, on this machine (lib/tasks/organisation.ts says what one is).
//
// A team whose tasks are in MongoDB reads it from there, where the web app writes it. The guard and the settings can't
// open the store on every call, so the lead's watchdog keeps a copy in the team's run folder, as it does the working
// agreement: ~/.a6g/runs/<team>/organisation.json. A team whose tasks are files on this Mac has the operator's own file,
// ~/.a6g/organisation.json, for the rules they lock. Agents write neither: both are the machine's (lib/guard.ts).
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { A6G_HOME, defaultRunDir, readRegistry } from "./paths.ts";
import { type Organisation, organisationFrom, organisationOf, organisationProblem } from "./tasks/organisation.ts";
import { Refused } from "./tasks/model.ts";
import { readJson, writeJson } from "./util.ts";

export const OWN_ORGANISATION = join(A6G_HOME, "organisation.json");
const keptFile = (run: string): string => join(run, "organisation.json");

// A group's budget is held against what each of its teams used, which this machine can only read of its own teams whose
// tasks are files here: one that left another out would let the group past its limit without a word.
function uncounted(organisation: Organisation): string | null {
  for (const [id, { teams, budget }] of Object.entries(organisation.groups)) {
    for (const team of budget ? teams : []) {
      const entry = readRegistry(team);
      if (entry && entry.tasks?.store !== "files")
        return `the group "${id}" has a budget, and ${team}'s tasks are ${entry.tasks ? "in MongoDB" : "GitHub issues"}, so what it spends can't be counted here: take it out of the group${entry.tasks ? ", or set the budget on the web app" : ""}`;
    }
  }
  return null;
}

// The operator's own file's organisation, when `team` is one of its teams. One that doesn't hold up is said, never
// passed over: a lock nobody holds a team to is worse than none.
export function ownOrganisation(team: string): Organisation | null {
  if (!existsSync(OWN_ORGANISATION)) return null;
  let raw: unknown;
  try {
    raw = readJson<unknown>(OWN_ORGANISATION, null);
  } catch (error) {
    throw new Refused(`${OWN_ORGANISATION} isn't valid JSON: ${(error as Error).message}`);
  }
  const organisation = organisationFrom(raw);
  const problem = organisation
    ? Object.keys(organisation.rights).length
      ? "rights given to named people need the web app, where people sign in: take them out"
      : (organisationProblem(organisation) ?? uncounted(organisation))
    : 'it needs an "id": a short name in lowercase letters, digits and dashes';
  if (!organisation || problem) throw new Refused(`${OWN_ORGANISATION}: ${problem}`);
  return organisationOf([organisation], team);
}

// Keeps the run folder's copy as the store has it; gone when the team is in none. Written only when it differs.
export function keepOrganisation(run: string, organisation: Organisation | null): void {
  if (!organisation) return rmSync(keptFile(run), { force: true });
  let kept: unknown = null;
  try {
    kept = readJson<unknown>(keptFile(run), null);
  } catch {}
  if (JSON.stringify(kept) !== JSON.stringify(organisation)) writeJson(keptFile(run), organisation);
}

// The run folder's copy, or null where there never was one.
export const keptCopy = (run: string): Organisation | null =>
  existsSync(keptFile(run)) ? organisationFrom(readJson<unknown>(keptFile(run), null)) : null;

// The organisation in force for `team` as this machine last heard, without opening the store.
export function keptOrganisation(team: string, run = process.env.A6G_RUN ?? defaultRunDir(team)): Organisation | null {
  if (existsSync(keptFile(run))) return keptCopy(run);
  return ownOrganisation(team);
}

// Reads the Macs a team runs on: the records in its store, each with the Mac linked here that it's of, found by the
// machine's own id. What's said of them, and what may be asked, is macs-view.ts's.
import "server-only";
import { cache } from "react";
import type { TeamDoc } from "../../lib/tasks/teams.ts";
import { hasSetup } from "../components/mac-standing.ts";
import { runsTeam } from "./access.ts";
import { storeFor } from "./factory.ts";
import type { OnTeam } from "./macs-view.ts";
import { linkedByOwnId, ownersOf } from "./machines.ts";

// Only a Mac linked to someone who runs the team counts as its machine: any person's report may name any team, and a
// machine's own id is no secret among a team's (server/machines.ts). A Mac linked before links carried that id goes by
// its name; one whose factory writes no record, by its report alone.
export const macsOn = cache(async (team: TeamDoc): Promise<OnTeam[]> => {
  const records = (await storeFor(team.name).machines?.all()) ?? [];
  const linked = await linkedByOwnId(
    team.name,
    records.map(({ machine }) => machine)
  );
  const owners = await ownersOf(linked.map(({ machine }) => machine));
  const theirs = linked.filter(({ machine }) => runsTeam(owners.get(machine.userId), team.name));
  const reports = ({ machine }: (typeof theirs)[number]): boolean => machine.teams.some((t) => t.name === team.name);
  const on = records.map((record): OnTeam => {
    const own =
      theirs.find(({ uid }) => uid === record.machine) ??
      theirs.find((one) => one.uid === null && reports(one) && [record.name, ...record.formerly].includes(one.machine.name));
    return { record, machine: own?.machine ?? null };
  });
  // A team knows its Macs by their names, so a name is one Mac's: the one its record is of, else the one heard from last.
  const names = new Set(records.map(({ name }) => name));
  for (const { machine } of theirs.filter(reports)) {
    // A factory that keeps records and has none here has left the team since its last report.
    if (names.has(machine.name) || on.some((one) => one.machine?.id === machine.id) || (records.length && hasSetup(machine.factory))) continue;
    names.add(machine.name);
    on.push({ record: null, machine });
  }
  return on;
});

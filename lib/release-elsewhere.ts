// Which release people have now, on a team whose lead may change (team.json tasks.standby). A release stays with the
// machine that put it live: its record, its keys and the commands that take it back are there, and moving them would
// hand production to a machine nobody gave it to; only its operator, there, takes it back from another
// (a6g release rollback --to). So the lead says in its report which one is live and where it was put
// there from (lib/tasks/teams.ts), and whichever leads next goes on saying it (lib/takeover.ts), until it puts one live
// itself.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { leased, mayLead } from "./lead.ts";
import { isThisMachine, machineName } from "./machine.ts";
import type { RegistryEntry } from "./paths.ts";
import { readLive, releases, thereNow } from "./release/record.ts";
import type { Store } from "./tasks/store.ts";
import type { TeamState } from "./tasks/teams.ts";
import { readJson, writeJson } from "./util.ts";

export type LiveRelease = NonNullable<TeamState["release"]>;
const file = (run: string): string => join(run, "release-elsewhere.json");
export const keptElsewhere = (run: string): LiveRelease | null => readJson<LiveRelease | null>(file(run), null);

// This machine's own: the last it put live, however that stands, or what it went back to.
export function ownRelease(home: string): LiveRelease | null {
  const [last, live] = [thereNow(releases(home)), readLive(home)];
  // One that's live again, since the one after it was taken back, is there from then on.
  const at = last && live?.commit === last.commit && live.at > (last.promotedAt as string) ? live.at : last?.promotedAt;
  if (last) return { id: last.id, commit: last.commit, at: at as string, state: last.state, machine: machineName() };
  return live && { id: live.release, commit: live.commit, at: live.at, state: "live", machine: machineName() };
}

// For the lead's report: the newer of its own and the one it took over with. None on a team that never named another
// machine to lead.
export function releaseNow(entry: Pick<RegistryEntry, "home" | "run" | "tasks">): LiveRelease | null {
  const kept = keptElsewhere(entry.run);
  if (!kept && !leased(entry.tasks)) return null;
  const own = ownRelease(entry.home);
  return own && (!kept || own.at > kept.at) ? own : kept;
}
export const releasedSince = (entry: Pick<RegistryEntry, "home" | "tasks">, since: number): boolean =>
  leased(entry.tasks) && Date.parse(ownRelease(entry.home)?.at ?? "") > since;
// Where nothing says which one is live, on a team whose lead may change: another may have stopped before it could say.
export function mayBeElsewhere(team: Pick<RegistryEntry, "name" | "tasks">): string {
  const others = mayLead(team.tasks).filter((machine) => !isThisMachine(machine, team.name));
  return others.length ? `; ${others.join(" or ")} may have put one live as the lead, and a6g release there says` : "";
}
// The same as any machine finds it: what this one knows, or what the lead reports, whichever is newer. Null where this
// machine put it live, or nothing says.
export async function liveElsewhere(
  entry: Pick<RegistryEntry, "name" | "home" | "run" | "tasks">,
  open: () => Promise<Store>
): Promise<LiveRelease | null> {
  const known = releaseNow(entry);
  let reported: LiveRelease | null = null;
  if (leased(entry.tasks))
    try {
      const store = await open();
      try {
        reported = (await store.team())?.status?.release ?? null;
      } finally {
        await store.close();
      }
    } catch {
      // Out of reach: what's known here is all there is.
    }
  const now = reported && (!known || reported.at > known.at) ? reported : known;
  return now && !isThisMachine(now.machine, entry.name) ? now : null;
}
// The machine that takes over, from the report of the one before.
export function keepElsewhere({ name, run }: Pick<RegistryEntry, "name" | "run">, there: LiveRelease | null | undefined): LiveRelease | null {
  if (there && !isThisMachine(there.machine, name)) writeJson(file(run), there);
  else if (there) rmSync(file(run), { force: true });
  return keptElsewhere(run);
}

export const elsewhereWords = ({ id, commit, machine, state }: LiveRelease): string =>
  `${id ? `Release ${id}` : "What's live"} (${commit.slice(0, 9)}) ${state === "live" ? "was put live" : `is ${state}, put there`} by ${machine}, which has the record of it: a6g release rollback takes it back there, or, if ${machine} is gone, a6g release rollback --to <commit> on the machine that leads`;

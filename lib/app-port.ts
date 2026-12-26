// What answers where the team's app does. A server left behind (by a worktree, by another project, by a restart that
// didn't reach it) answers the health check for the app that was meant to start, and members then test the old one.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { Team } from "./config.ts";
import { sameProcess, startOf } from "./lock.ts";
import { platform } from "./platform/index.ts";
import { runner } from "./runner.ts";
import { answers, git, localTime } from "./util.ts";

// A program that answers on one of the app's ports: `own`, whether it runs from the team's checkout, or from another
// worktree of its repository that isn't a member's (a team may serve its app from one of its own); null when its folder
// doesn't say whose it is (a container's engine, a proxy, a database).
export interface Holder {
  port: number;
  pid: number;
  name: string;
  folder: string;
  started: string | null;
  own: boolean | null;
}
// Only an address on this machine by itself: a name (app.localhost) is a proxy's, which answers for whatever is behind it.
const HERE = ["localhost", "127.0.0.1", "[::1]"];

const folderIs = (folder: string, home: string): boolean | null => {
  // A worktree that was removed under it.
  if (!existsSync(folder)) return folder.startsWith("/") ? false : null;
  const top = (from: string, ...args: string[]): string | null => {
    try {
      const said = git(from, "rev-parse", "--path-format=absolute", ...args);
      return said ? realpathSync(said) : null;
    } catch {
      return null;
    }
  };
  const checkout = top(folder, "--show-toplevel");
  if (checkout === null || checkout === realpathSync(homedir())) return null;
  if ([checkout, top(folder, "--show-superproject-working-tree")].includes(realpathSync(home))) return true;
  const members = runner.worktrees(home);
  if (existsSync(members) && checkout.startsWith(`${realpathSync(members)}/`)) return false;
  const repository = top(home, "--git-common-dir");
  return repository !== null && top(folder, "--git-common-dir") === repository;
};

export async function appHolders(team: Pick<Team, "environment">, home: string): Promise<Holder[]> {
  const found: Holder[] = [];
  for (const target of new Set(team.environment.health)) {
    const url = new URL(target.replace(/^any:/, ""));
    const port = Number(url.port);
    if (!port || !HERE.includes(url.hostname) || found.some((x) => x.port === port) || !(await answers(target))) continue;
    for (const { pid, name, folder } of platform.listeningOn(port))
      found.push({ port, pid, name, folder, started: startOf(pid), own: folderIs(folder, home) });
  }
  return found;
}

const described = ({ name, pid, folder, started }: Holder): string =>
  `${name} (process ${pid}, from ${folder}${started ? `, since ${localTime(new Date(`${started} UTC`))}` : ""})`;

// Why the app can't start: another program answers where it would. Null when none does.
export function heldByOther(holders: Holder[], sub: string): string | null {
  const other = holders.find(({ own }) => own === false);
  return (
    (other &&
      `port ${other.port} is answered by ${described(other)}, which isn't this team's app. Members would test that one, so the environment's script wasn't run. If it was left behind, stop it (kill ${other.pid}) and run a6g env ${sub} again; if somebody uses it, give this team's app another port.`) ??
    null
  );
}
// What a restart left as it was, of the programs that ran the team's app before it, or null.
export function leftRunning(before: Holder[]): string | null {
  const same = before.find(({ own, pid, started }) => own && started && sameProcess(pid, started));
  return (
    (same &&
      `port ${same.port} is still answered by ${described(same)}, which is from before the restart. Unless it reads each change by itself, members test what it was built from: stop it (kill ${same.pid}), then a6g env up.`) ??
    null
  );
}

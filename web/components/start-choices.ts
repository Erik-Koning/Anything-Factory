// What the form that asks a Mac to start a project (app/new/start-form.tsx) keeps of a choice made before: asked again
// after one stopped, on another Mac, or on one that was linked again. Pure: the page, its form, the action that sends the
// ask and the unit tests read it.
import { repoOf, type StartAsk } from "../../lib/tasks/start.ts";

// An ask that's over, by the team's name, the Mac it was for and the repository it named.
export interface Earlier {
  team: string;
  machine: string;
  repo: StartAsk["repo"];
}

// Whether `repo` on `machine` is what an earlier ask under `team`'s name had there. The Mac keeps what it made for each
// name (lib/orders.ts) and carries on with it, so it may be named again though the Mac doesn't offer it any more (the
// team's checkout is beside it) or has a folder of that name by now.
export const carriesOn = (earlier: readonly Earlier[], team: string, machine: string, repo: StartAsk["repo"]): boolean =>
  earlier.some((before) => {
    if (before.team !== team || before.machine !== machine) return false;
    if ("existing" in repo) return repoOf(before).name === repo.existing;
    if ("github" in repo) return "github" in before.repo && before.repo.github.toLowerCase() === repo.github.toLowerCase();
    return "create" in before.repo && before.repo.create === repo.create;
  });

// The Mac an ask was for, among those linked now: by its id here, or by its name when it was linked again as another and
// only one has that name.
export function theMac<T extends { id: string; name: string }>(linked: readonly T[], id: string, name: string): T | null {
  const same = linked.filter((mac) => mac.name === name);
  return linked.find((mac) => mac.id === id) ?? (same.length === 1 ? (same[0] ?? null) : null);
}

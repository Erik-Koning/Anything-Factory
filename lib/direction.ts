// What a team's direction proposals are judged against (lib/tasks/direction.ts DirectionState), from the team and its
// lead: the working agreement's setting and the team's mode, the ideas queue's minimum, the innovators at work and the
// last pass, the cycles closed, and since when it has been idle. The planner's context (plugin/hooks/context.ts) and
// a6g direction ask read it the same way.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIN_QUEUE, instancesOf, type Team } from "./config.ts";
import { lastFinishedOf, runningByInstance } from "./members.ts";
import { directionSetting } from "./tasks/agreement.ts";
import { agreementOf } from "./tasks/controls.ts";
import type { DirectionState } from "./tasks/direction.ts";
import type { Store } from "./tasks/store.ts";

// `running`: innovators at work, where the caller has counted them already (null: unknown); `budgetBound`: the pace has
// room only for the work under way.
export async function directionStateOf(
  team: Team,
  run: string,
  store: Store,
  { running, budgetBound = false }: { running?: number | null; budgetBound?: boolean } = {}
): Promise<DirectionState> {
  const innovator = team.roles["innovator"];
  const ids = innovator ? instancesOf(team, "innovator") : [];
  let atWork = running;
  if (atWork === undefined) {
    const counts = ids.length ? runningByInstance(run, ids) : null;
    atWork = counts ? ids.reduce((sum, id) => sum + (counts[id] ?? 0), 0) : null;
  }
  const idle = join(run, "idle");
  return {
    setting: directionSetting(agreementOf(await store.controls.all()).agreement, team.mode),
    mode: team.mode,
    min: innovator ? (innovator.minQueue ?? DEFAULT_MIN_QUEUE) : null,
    running: atWork,
    lastPass: innovator ? lastFinishedOf(team, run, "innovator") : null,
    budgetBound,
    cycles: await store.cycles.all(),
    idleSince: existsSync(idle) ? statSync(idle).mtime.toISOString() : null,
  };
}

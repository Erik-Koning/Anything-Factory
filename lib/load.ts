// How busy this machine is, for the guard's start of a member (lib/guard.ts) and code's (lib/dispatcher.ts): the last
// minute's load (processes ready to run, as os.loadavg counts them) against its cores. Several teams share one machine,
// each within its own limits, and a member started past what the machine can run only slows the rest into timeouts and
// flaky failures, whose re-runs load it more. The load takes a minute or two to show a member, so one started since then,
// by any team, is counted on top. A6G_MACHINE_LOAD stands in for the whole reading (tests).
import { cpus, loadavg } from "node:os";
import { startedLately } from "./t3.ts";

// Load per core past which no member starts.
export const BUSY_PER_CORE = 2;
// What a member brings once it builds and tests, in processes ready to run, and for how long after its start the load
// may not show it.
export const MEMBER_LOAD = 4;
const UNSEEN_MIN = 2;
// The roles whose members start whatever the load. They read, think and write on the board: no build and no test, and at
// most a look at the running app. An approver, an innovator or a business lead held back by the load of others' builds
// leaves the team with nothing decided to build next. A councillor's council waits only so long for its seats (lib/tasks/council.ts):
// held back while the machine is busy, a council would lapse with nobody on it exactly when its teams are busiest,
// and the question would reach the operator unweighed.
export const LIGHT_ROLES: readonly string[] = ["councillor", "approver", "innovator", "business-lead"];

// Why the machine is too busy to start one more member, or null.
export function machineBusy({ load = loadavg()[0] ?? 0, cores = cpus().length || 1 } = {}): string | null {
  const whole = process.env.A6G_MACHINE_LOAD;
  const now = whole === undefined ? load : Number(whole);
  // T3 Code's database that can't be read says nothing of any: the load alone decides, as it did.
  const unseen = whole === undefined ? (startedLately(UNSEEN_MIN, LIGHT_ROLES) ?? 0) : 0;
  if (!(now + unseen * MEMBER_LOAD > BUSY_PER_CORE * cores)) return null;
  const words = `its load is ${now.toFixed(0)} on ${cores} cores`;
  if (now > BUSY_PER_CORE * cores) return words;
  return `${words}, and what ${unseen === 1 ? "1 member" : `${unseen} members`} started in the last ${UNSEEN_MIN} minutes ${unseen === 1 ? "brings" : "bring"} doesn't show in it yet`;
}

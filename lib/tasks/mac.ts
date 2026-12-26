// An ask to one Mac about its part in a team, from the web app (docs/plans/several-macs.md): to build for it, to leave
// it, or to lead it. The ask is a control of kind `mac` in the team's own store, signed, and names the Mac by the web
// app's id for it. That Mac answers with controls of kind `mac-said`, one a step (lib/macs.ts); so does the team's lead,
// where the team's rules must name it before another Mac can build. Each Mac's newest ask is the one that counts: one
// made while an earlier one waits, or is being carried out, takes its place. One can be withdrawn (`mac-withdrawn`) until its
// Mac is at what can't be left half done, and cleared away once it has stopped.
//
// Shared by the CLI and the web app: pure.
import type { Control } from "./controls.ts";
import {
  BRANCH_NAME,
  githubRepoOf,
  MACHINE_ID,
  namesFolder,
  REPO_NAME,
  SILENT_MINUTES,
  START_EXPIRES_HOURS,
  START_LIMITS,
  START_SUBSCRIPTION,
  START_TEAM,
  type StartProgress,
} from "./start.ts";

export const MAC_DOES = ["join", "leave", "lead"] as const;
export type MacDoes = (typeof MAC_DOES)[number];

export interface MacAsk {
  do: MacDoes;
  // The linked Mac it's for, and what it's called, for people.
  machine: string;
  name: string;
  // To join: the repository on GitHub (owner/name) and its branch the team works on, as the web app showed them to
  // whoever asked, since the store that says so otherwise takes writes from every machine of the team; the subscriptions
  // it builds on, in order (none: its own login); and that the operator trusts the code of a repository whose owner isn't
  // the Mac's GitHub account to run there.
  repo?: string;
  branch?: string;
  use?: string[];
  trusted?: boolean;
  // To leave: whether those at work there finish first, or are stopped.
  stop?: "finish" | "now";
}

// The steps, in order. The lead says the first two, where the team's rules must name it (to join) or the Mac (to lead)
// first, and the Mac the rest; the last three end it.
export const MAC_STEPS = ["naming", "named", "picked-up", "waits", "repository", "register", "leaving", "leading", "done", "failed", "refused"] as const;
export type MacStep = (typeof MAC_STEPS)[number];
export type MacProgress = Omit<StartProgress, "step" | "stoppedAt"> & { step: MacStep; stoppedAt?: MacStep | null };
// Whether it was the lead that said it.
const leadsWord = ({ step, stoppedAt }: MacProgress): boolean => step === "naming" || step === "named" || stoppedAt === "naming";

// Where a Mac's newest ask stands: at its newest step; "waiting" until anything was said of it, and "expired" once the Mac
// has said nothing in START_EXPIRES_HOURS.
export interface MacState {
  control: Control;
  ask: MacAsk;
  step: MacStep | "waiting" | "expired";
  // The Mac's own last word on it, whatever the lead has said since: null until it says anything. And the lead's.
  own: MacStep | null;
  lead: MacStep | null;
  // Over without a last word: whoever was at it has said nothing for longer than the step takes.
  lost: boolean;
  // What withdrew it, unless the Mac had done it first.
  withdrawn: Control | null;
  stoppedAt: MacStep | null;
  problem: string | null;
  said: string | null;
  fix: string | null;
  // The command to run there, when it's one the factory gives (macCommand).
  command: string | null;
  notes: string[];
  asked: string;
  at: string;
}
export const macEnded = ({ step }: Pick<MacState, "step">): boolean => step === "done" || step === "failed" || step === "refused" || step === "expired";
export const macOpen = (state: Pick<MacState, "step" | "lost" | "withdrawn">): boolean => !macEnded(state) && !state.lost && !state.withdrawn;
// Whether it can be withdrawn: not while the Mac registers, takes the lead, stops those at work or, once nobody is, hands back
// what they had claimed (one that waits for them says so as its problem), which it finishes; and one that's over without
// being done, to clear it away.
export const macWithdraws = (state: MacState): boolean =>
  !state.withdrawn &&
  state.step !== "done" &&
  !(
    macOpen(state) &&
    (state.step === "register" || state.step === "leading" || (state.step === "leaving" && (state.ask.stop === "now" || state.problem === null)))
  );

// Until when a step may go without another word. A Mac waits for the lead at most as long as an ask waits for a Mac, and
// for those who finish their work there as long as that takes.
const silentAfter = (step: MacStep, asked: number, at: number, finishing: boolean): number =>
  step === "leaving" && finishing
    ? Infinity
    : (step === "waits" || step === "named" ? asked + START_EXPIRES_HOURS * 3_600_000 : at) + SILENT_MINUTES * 60_000;

// The command a machine gave to put right what stopped the ask, or null when it isn't one the factory gives
// (lib/commands/macs.ts, lib/commands/name-lead.ts, lib/macs.ts): as with a start's (start.ts startCommand), it's shown to
// be pasted at a terminal, and the task database it comes from takes writes from every machine of the team. A checkout is
// known by its name, as a start and a join make it.
export function macCommand(command: string | null | undefined, team: string, ask: MacAsk): string | null {
  if (!command || !START_TEAM.test(team) || "problem" in macFrom(ask)) return null;
  const on = `a6g projects ${ask.do} ${team}`;
  if (command === on || command === `a6g setup; ${on}`) return command;
  const checkout = `${githubRepoOf(ask.repo ?? "")?.name}-a6g`;
  const engine = / --docker [A-Za-z0-9][\w.+-]* && /.exec(command)?.[0] ?? " && ";
  const given = [
    ["a6g register ", ` --worker${engine}${on}`],
    ["a6g register ", ""],
    ["git -C ", " status"],
  ].some(
    ([begins = "", ends = ""]) =>
      command.startsWith(begins) && command.endsWith(ends) && namesFolder(command.slice(begins.length, command.length - ends.length), checkout)
  );
  return ask.do === "join" && given ? command : null;
}

// Each Mac's newest ask with where it stands, the newest first. Controls come oldest first, as the store lists them.
export function macsOf(controls: readonly Control[], now = Date.now()): MacState[] {
  const newest = new Map<string, Control & { mac: MacAsk }>();
  for (const control of controls) if (control.kind === "mac" && control.mac) newest.set(control.mac.machine, { ...control, mac: control.mac });
  return [...newest.values()]
    .map((control): MacState => {
      const words = controls.flatMap((c) => (c.kind === "mac-said" && c.macSaid?.of === control.id ? [{ at: c.at, by: c.by, ...c.macSaid }] : []));
      const last = words.at(-1);
      const own = words.findLast((word) => !leadsWord(word))?.step ?? null;
      const asked = Date.parse(control.at);
      const over = last !== undefined && macEnded(last);
      const step = !over && !own && now - asked > START_EXPIRES_HOURS * 3_600_000 ? "expired" : (last?.step ?? "waiting");
      return {
        control,
        ask: control.mac,
        step,
        own,
        lead: words.findLast(leadsWord)?.step ?? null,
        withdrawn: last?.step === "done" ? null : (controls.findLast((c) => c.kind === "mac-withdrawn" && c.of === control.id) ?? null),
        lost: last !== undefined && step === last.step && !over && now > silentAfter(last.step, asked, Date.parse(last.at), control.mac.stop === "finish"),
        stoppedAt: last?.stoppedAt ?? null,
        problem: last?.problem ?? null,
        said: last?.said ?? null,
        fix: last?.fix ?? null,
        command: macCommand(last?.command, control.team, control.mac),
        notes: words.flatMap(({ note }) => (note ? [note] : [])),
        asked: control.at,
        at: last?.at ?? control.at,
      };
    })
    .sort((a, b) => b.asked.localeCompare(a.asked));
}
export const macOf = (controls: readonly Control[], machine: string, now = Date.now()): MacState | null =>
  macsOf(controls, now).find(({ ask }) => ask.machine === machine) ?? null;

// When an ask was over without being done: as it stopped or was refused, a day after nobody picked it up, or when whoever
// was at it should have said something. Null for one that isn't over, was done, or was withdrawn.
export function macOverAt(state: MacState): string | null {
  if (state.withdrawn || state.step === "done" || macOpen(state)) return null;
  const asked = Date.parse(state.asked);
  if (state.step === "expired") return new Date(asked + START_EXPIRES_HOURS * 3_600_000).toISOString();
  return state.lost ? new Date(silentAfter(state.step as MacStep, asked, Date.parse(state.at), state.ask.stop === "finish")).toISOString() : state.at;
}

// Each step, as a page and a terminal say it.
const STEPS: Record<Exclude<MacStep, "done" | "leaving"> | "waiting" | "expired", string> = {
  waiting: "Waiting for the Mac to pick it up",
  naming: "Naming the lead in the team's rules",
  named: "The team's rules name its lead",
  "picked-up": "Getting ready",
  waits: "Waiting for the team's lead",
  repository: "Getting the team's code",
  register: "Registering the Mac with the team",
  leading: "Taking the lead",
  failed: "Stopped",
  refused: "Refused",
  expired: "Never picked up",
};
const TO_LEAD: Partial<typeof STEPS> = {
  naming: "Naming it in the team's rules",
  named: "The team's rules let it lead",
  waits: "Waiting to take the lead",
  register: "Taking in the team's rules",
};
const DONE: Record<MacDoes, string> = { join: "Builds for the team", leave: "Off the team", lead: "Leads the team" };
export const macStepWords = ({ ask, step }: { ask: MacAsk; step: MacState["step"] }): string =>
  step === "done"
    ? DONE[ask.do]
    : step === "leaving"
      ? `${ask.stop === "now" ? "Stopping" : "Waiting for"} those at work there`
      : ((ask.do === "lead" ? TO_LEAD[step] : undefined) ?? STEPS[step]);

// What an ask asks, after who it's asked of: "mini to build for the team".
export const macAskWords = ({ do: what, name, stop }: MacAsk): string =>
  what === "join"
    ? `${name} to build for the team`
    : what === "lead"
      ? `${name} to lead the team`
      : `${name} to leave the team${stop === "now" ? ", stopping those at work there" : " once those at work there have finished"}`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// The ask in `input`, rebuilt from the fields it may have, or what's wrong with it, in words. Both sides call it: the web
// app before it records one, and the Mac before it acts on one.
export function macFrom(input: unknown): MacAsk | { problem: string } {
  if (!isObject(input)) return { problem: "That isn't an ask about a Mac." };
  const { do: what, machine, name, repo, branch, use, trusted, stop } = input;
  if (!(MAC_DOES as readonly unknown[]).includes(what)) return { problem: "Say whether the Mac is to join the team, leave it or lead it." };
  if (typeof machine !== "string" || !MACHINE_ID.test(machine)) return { problem: "Choose the Mac." };
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) return { problem: "Choose the Mac." };
  const its = { machine, name };
  if (what === "lead") return { do: "lead", ...its };
  if (what === "leave") {
    if (stop !== "finish" && stop !== "now") return { problem: "Say whether those at work there finish first, or are stopped." };
    return { do: "leave", ...its, stop };
  }
  const on = typeof repo === "string" ? githubRepoOf(repo) : null;
  if (!on || !REPO_NAME.test(on.name)) return { problem: "Another Mac gets the team's code from GitHub, and this team's repository isn't there." };
  if (typeof branch !== "string" || !BRANCH_NAME.test(branch)) return { problem: "Say which branch the team works on." };
  if (
    use !== undefined &&
    (!Array.isArray(use) || use.length > START_LIMITS.use || use.some((sub) => typeof sub !== "string" || !START_SUBSCRIPTION.test(sub)))
  )
    return { problem: "Choose the subscriptions from the Mac's own." };
  if (trusted !== undefined && typeof trusted !== "boolean") return { problem: "Say whether you trust the repository's code." };
  return { do: "join", ...its, repo: on.full, branch, use: [...new Set((use ?? []) as string[])], ...(trusted === undefined ? {} : { trusted }) };
}

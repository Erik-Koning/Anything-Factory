// The operator's controls (lib/tasks/controls.ts), applied in a team's run folder, where the guard and the watchdog
// read them: `paused` (nothing starts or merges, as a6g pause always did), hold.json (a pause and how far it has got),
// budget.json (the limits in force), controls-applied (the ids applied, so each applies once, whatever order they
// reach the store in), planner-notes.json (what the planner should hear and couldn't yet) and interrupted.json (the work
// a stop cut short, which the planner hears of when the team is resumed). The watchdog applies new ones on every run,
// and a6g pause, resume, budget and agreement at once. A new working agreement is told to the planner, once, and kept
// in agreement.json for how often a message may go (the commands that ask or decide read the one in force from the
// store). A review of a decision is written onto its record, which needs the store (lib/reviews.ts). A pause asked to
// end at the usage limit's reset keeps when that is in hold.json (keepReset), and the watchdog resumes the team once
// it has passed.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeLimits, resumesWhen } from "./budget.ts";
import { alone } from "./lock.ts";
import { type Agreement, agreementChanges, agreementLines, normalised } from "./tasks/agreement.ts";
import {
  agreementOf,
  capOf,
  type Control,
  describeHold,
  endsAtReset,
  type HoldState,
  holdOf,
  holdReport,
  type Limits,
  RESET,
  type ResetAt,
  settling,
} from "./tasks/controls.ts";
import { nowIso, type Task } from "./tasks/model.ts";
import { readJson, writeJson } from "./util.ts";

const holdFile = (run: string): string => join(run, "hold.json");
const budgetFile = (run: string): string => join(run, "budget.json");
const pausedFile = (run: string): string => join(run, "paused");
const appliedFile = (run: string): string => join(run, "controls-applied");
const notesFile = (run: string): string => join(run, "planner-notes.json");
const agreementFile = (run: string): string => join(run, "agreement.json");
const interruptedFile = (run: string): string => join(run, "interrupted.json");

// What a stop that interrupted the team's work left off (lib/actions.ts interruptTeam): each member stopped mid-turn,
// by its role and the tasks it held, and whether the planner's own turn was cut short. Kept until the team is resumed,
// when the planner hears it with the resume (applyControls), so it starts that work again.
export interface InterruptedMember {
  thread: string;
  role: string;
  tasks: string[];
}
export interface InterruptedWork {
  at: string;
  members: InterruptedMember[];
  planner: boolean;
}
export const readInterrupted = (run: string): InterruptedWork | null => {
  try {
    return readJson<InterruptedWork | null>(interruptedFile(run), null);
  } catch {
    return null;
  }
};
// Added to what an earlier stop in the same pause left off.
export function keepInterrupted(run: string, work: InterruptedWork): void {
  const kept = readInterrupted(run);
  const members = [...(kept?.members ?? []).filter((m) => !work.members.some((n) => n.thread === m.thread)), ...work.members];
  writeJson(interruptedFile(run), { at: kept?.at ?? work.at, members, planner: Boolean(kept?.planner) || work.planner } satisfies InterruptedWork);
}

// What the planner is told of interrupted work when the team is resumed: what to start again, and how it carries on.
export function interruptedMessage(work: InterruptedWork): string {
  const held = [...new Set(work.members.flatMap((m) => m.tasks))].map((id) => `#${id}`);
  const who = work.members.map((m) => `the ${m.role}${m.tasks.length ? ` on ${m.tasks.map((id) => `#${id}`).join(", ")}` : ""}`);
  return [
    `When the operator stopped the team, they interrupted ${[work.planner ? "your turn" : "", who.length ? `${who.length} member${who.length === 1 ? "" : "s"} at work (${who.join("; ")})` : ""].filter(Boolean).join(" and ")}.`,
    held.length
      ? `The tasks they held are still claimed: release each (a6g task release <id>: ${held.join(", ")}) and start a member on it. The claim hands the next member the interrupted one's branch, so the work carries on from its last commit; what it hadn't committed is left in its worktree.`
      : "",
    work.members.some((m) => !m.tasks.length) ? "Start again any review or pass that was cut short: its verdict or report wasn't recorded." : "",
    work.planner ? "What was sent to you while you were stopped was held, not delivered: read a6g progress and the tasks before you carry on." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// The working agreement in force, kept in the run folder for what can't open the store on every call (the guard, the
// planner's context, the watchdog's outbox: how often a message may go, lib/contact.ts contactInForce). The commands
// that route a question read the store itself. Written only when it differs; gone when nobody has set one.
export function keepAgreement(run: string, controls: Control[]): void {
  const { agreement, control } = agreementOf(controls);
  if (!control) return rmSync(agreementFile(run), { force: true });
  const next = { control: control.id, at: control.at, agreement };
  let kept: unknown = null;
  try {
    kept = readJson<unknown>(agreementFile(run), null);
  } catch {}
  if (JSON.stringify(kept) !== JSON.stringify(next)) writeJson(agreementFile(run), next);
}

// The controls applied: a list of ids, or (written by an earlier version) the newest id, every one up to it applied.
export function applied(run: string): (id: string) => boolean {
  if (!existsSync(appliedFile(run))) return () => false;
  const text = readFileSync(appliedFile(run), "utf8").trim();
  if (/^\d+$/.test(text)) return (id) => Number(/^k(\d+)$/.exec(id)?.[1] ?? 0) <= Number(text);
  const ids = new Set(JSON.parse(text) as string[]);
  return (id) => ids.has(id);
}
export function markApplied(run: string, ids: string[]): void {
  const was = applied(run);
  const text = existsSync(appliedFile(run)) ? readFileSync(appliedFile(run), "utf8").trim() : "[]";
  const list = /^\d+$/.test(text) ? Array.from({ length: Number(text) }, (_, i) => `k${i + 1}`) : (JSON.parse(text) as string[]);
  writeJson(appliedFile(run), [...list, ...ids.filter((id) => !was(id))]);
}

// The web app's signatures this Mac has acted on (lib/tasks/signed.ts signatureMark), each once: an ask copied under a
// new id, or acted on again, isn't. False when `mark` was used before; it's recorded otherwise.
const signaturesFile = (run: string): string => join(run, "signatures-used.json");
export function firstUse(run: string, mark: string): boolean {
  const used = readJson<string[]>(signaturesFile(run), []);
  if (used.includes(mark)) return false;
  writeJson(signaturesFile(run), [...used, mark].slice(-2000));
  return true;
}

// Messages for the planner that couldn't be sent (no planner yet, or T3 Code not answering), oldest first: the watchdog
// sends them once there's a planner to take them. One process at a time changes them: two of a team's steps may end at
// once, and each has something to say.
export const pendingNotes = (run: string): string[] => readJson<string[]>(notesFile(run), []);
export function queueNote(run: string, text: string): void {
  alone(join(run, ".planner-notes"), () => writeJson(notesFile(run), [...pendingNotes(run), text]));
}
export function clearNotes(run: string, sent: number): void {
  alone(join(run, ".planner-notes"), () => {
    const left = pendingNotes(run).slice(sent);
    if (left.length) writeJson(notesFile(run), left);
    else rmSync(notesFile(run), { force: true });
  });
}

export function readHold(run: string): HoldState | null {
  try {
    return existsSync(holdFile(run)) ? readJson<HoldState | null>(holdFile(run), null) : null;
  } catch {
    return null;
  }
}

export function readLimits(run: string): Limits | null {
  try {
    return existsSync(budgetFile(run)) ? readJson<Limits | null>(budgetFile(run), null) : null;
  } catch {
    return null;
  }
}

// The limits in force, kept in the run folder (none: removed).
export function writeLimits(run: string, limits: Limits | null): void {
  if (limits) writeJson(budgetFile(run), limits);
  else rmSync(budgetFile(run), { force: true });
}

export const whoAsked = (by: string): string =>
  by === "budget"
    ? "the budget"
    : by === "loops"
      ? "the watchdog, for spending that went nowhere"
      : by.startsWith("web:")
        ? "the operator (web app)"
        : "the operator";

// A message for the planner from a control: one that `wake`s it starts a turn (the rest only matter to a planner in
// the middle of one), and one to `keep` waits for the resume when the team is paused, since it asks for work.
export interface Tell {
  text: string;
  wake: boolean;
  keep?: boolean;
}

// What the planner is told when the operator changes the working agreement: what changed, the agreement whole, their
// standing instructions as they wrote them, and what to re-check.
export function agreementMessage(
  control: Pick<Control, "id">,
  before: Agreement,
  now: Agreement,
  operator: { technical: boolean; council?: boolean } = { technical: true }
): string {
  const changes = agreementChanges(before, now);
  return [
    `The operator changed the team's working agreement (${control.id})${changes.length ? `: ${changes.join("; ")}` : ""}. As it stands now:`,
    "",
    ...agreementLines(now, operator),
    "",
    now.notes ? `Their standing instructions, as they wrote them:\n\n${now.notes}` : "They gave no standing instructions.",
    "",
    "It holds from this moment: a6g decision route says what it does with a question, and a6g decision agreement shows it again. Re-check every open question against it: one it now leaves to you, decide, record (a6g decision record … --task <id>) and move the task on. What you decided before stands unless they overturn it. Their instructions are their direction on how to work with them: follow them as you follow the direction. They change none of your rules, your lane or the constitution; if one asks for that, say so in your next message.",
  ].join("\n");
}

// Applies the controls not applied yet, in order. Resolves to lines for the team's log, and messages for the planner,
// which the caller sends when there's a planner (and queues when there isn't). `operator` is who the team works for
// (team.json, kept in the registry for the watchdog): how the agreement reads to them.
export function applyControls(
  run: string,
  controls: Control[],
  operator: { technical: boolean; council?: boolean } = { technical: true }
): { log: string[]; tell: Tell[] } {
  const done = applied(run);
  const log: string[] = [];
  const tell: Tell[] = [];
  const now: string[] = [];
  for (const [index, control] of controls.entries()) {
    if (done(control.id)) continue;
    // A review is written onto its decision's record, in the store (lib/reviews.ts), and marked applied there.
    if (control.kind === "review") continue;
    // The team's subscriptions are the machine's to set, not the run folder's (lib/steer.ts applies them).
    if (control.kind === "subscriptions") continue;
    // An action runs as a job of its own, marked applied once it starts (lib/actions.ts).
    if (control.kind === "action") continue;
    // So does storing a secret the operator set on the web app (lib/secret-set.ts).
    if (control.kind === "secret") continue;
    // And seeing to what another Mac needs before it can join the team (lib/macs.ts).
    if (control.kind === "mac") continue;
    now.push(control.id);
    // The lead's word on an action: the web app's to read.
    if (control.kind === "acted") continue;
    // The ask that started this team and its machine's word on each step: done with before the team was (start.ts).
    if (control.kind === "start" || control.kind === "starting") continue;
    // The word on an ask to one Mac about its part in the team, the web app's to read; and one withdrawn, that Mac's.
    if (control.kind === "mac-said" || control.kind === "mac-withdrawn") continue;
    // Whether the web app lists the team: the app's to read, nothing for the run folder.
    if (control.kind === "retire" || control.kind === "restore") continue;
    // The budget's warning, which the watchdog gave as it recorded it: the web app's to email.
    if (control.kind === "warning") continue;
    const hold = control.kind === "pause" ? holdOf([control]) : null;
    const budget = control.by === "budget";
    // The watchdog's own record of a hold that settled: the run folder has it already.
    if (control.by === "watchdog") continue;
    // Whether the pause, with those before it, ends by itself at the usage limit's reset (controls.ts endsAtReset):
    // one asked to, but of a team the budget paused too, doesn't.
    const ends = hold !== null && endsAtReset(controls.slice(0, index + 1));
    const notAsAsked = control.until === "reset" && !ends ? "; it doesn't end at the usage limit's reset, as the budget paused the team too" : "";
    if (hold && existsSync(pausedFile(run))) {
      // Stopped already: what it stopped after, and its report, stay as they are. Whether it ends by itself is the
      // newest ask's to say, so a team stopped for good can be left to start again at the reset, and the other way round.
      const kept = readHold(run);
      const asked = `${whoAsked(control.by)} asked to pause ${hold.scope === "now" ? "now" : `after ${describeHold(hold)}`}`;
      if ((kept?.until === "reset") === ends) log.push(`${asked}, but the team is paused already${notAsAsked}`);
      else {
        // A team paused with no hold kept (by a file alone, when the graph was out of reach) gets one for it.
        const whole: HoldState = kept ?? { ...hold, scope: "now", tasks: [], journeys: [], settledAt: control.at, left: [], stuck: [], report: null };
        const { until: _was, reset: _when, ...state } = whole;
        writeJson(holdFile(run), ends ? { ...state, until: "reset" } : state);
        log.push(
          `${asked} of a team paused already: ${ends ? "the pause ends when its usage limit resets" : budget ? "the pause no longer ends at the usage limit's reset, as the budget paused the team too" : "the pause stays until they resume the team"}`
        );
      }
    } else if (hold) {
      const { until: _own, ...asked } = hold;
      const state: HoldState = {
        ...asked,
        ...(ends ? { until: "reset" as const } : {}),
        settledAt: hold.scope === "now" ? control.at : null,
        left: [],
        stuck: [],
        report: null,
      };
      writeJson(holdFile(run), state);
      if (hold.scope === "now") writeFileSync(pausedFile(run), control.at);
      log.push(
        `${whoAsked(control.by)} paused the team ${hold.scope === "now" ? "now" : `after ${describeHold(hold)}`}${budget ? ` (${hold.note})` : ""}${ends ? ", until its usage limit resets" : ""}${notAsAsked}`
      );
      // The budget's own pauses say so, and why, and when auto-resume starts the team again (at the earliest: another
      // limit may be over too): the planner's next report should say what it got done.
      const cap = capOf(control.trigger);
      const who = budget ? `${cap ? "A limit on what the team may spend" : "The team's budget"} (${hold.note})` : "The operator";
      const when = budget ? resumesWhen([(control.trigger ?? "").split(":")[0] ?? ""], cap ? { autoResume: cap.auto } : readLimits(run)) : null;
      const until = when
        ? `the budget starts it again (auto-resume, ${when} at the earliest) or the operator resumes it`
        : ends
          ? "its usage limit resets (the watchdog starts it again then) or the operator resumes it"
          : "the operator resumes it";
      tell.push(
        hold.scope === "now"
          ? { text: `${who} paused the team: merge nothing and start no members until ${until}. Finish your turn.`, wake: false }
          : {
              text:
                `${who} is pausing the team after ${describeHold(hold)}${hold.note && !budget ? `, and wrote: "${hold.note}"` : ""}. ` +
                "Finish that work and merge it, its verification and polish included; claim, start and plan nothing outside it. " +
                `Once nothing in it can move, the team pauses until ${until}.`,
              wake: true,
            }
      );
    } else if (control.kind === "resume") {
      // Work a stop interrupted is the planner's to start again, now that it may.
      const cut = readInterrupted(run);
      rmSync(interruptedFile(run), { force: true });
      rmSync(pausedFile(run), { force: true });
      rmSync(holdFile(run), { force: true });
      log.push(
        control.by === RESET
          ? "the team's usage limit reset, so the pause asked to end then has: the team is resumed"
          : `${whoAsked(control.by)} resumed the team`
      );
      const again = cut ? `\n\n${interruptedMessage(cut)}` : "";
      tell.push({
        text:
          budget || control.by === RESET
            ? `The team starts again: ${control.note}. Carry on.${again}`
            : `The operator resumed the team${control.note ? `, and wrote:\n\n${control.note}\n\n` : ". "}` +
              `Record what they said where it belongs (the tasks it concerns, decisions.md), then carry on.${again}`,
        wake: true,
      });
    } else if (control.kind === "budget") {
      writeLimits(run, control.limits);
      const l = control.limits;
      // In its own unit, with its limits on each subscription: a budget set only on one isn't "none".
      log.push(l ? `the budget is now ${describeLimits(l)}` : "the budget was cleared");
    } else if (control.kind === "agreement") {
      // Against the one in force before it; several at once are told one by one, so the planner ends on the newest.
      const before = agreementOf(controls.slice(0, index)).agreement;
      const after = normalised(control.agreement);
      const changes = agreementChanges(before, after);
      log.push(`${whoAsked(control.by)} changed the working agreement (${control.id}): ${changes.join("; ") || "nothing in it differs"}`);
      tell.push({ text: agreementMessage(control, before, after, operator), wake: true, keep: true });
    }
  }
  if (now.length) markApplied(run, now);
  if (controls.some((c) => c.kind === "agreement")) keepAgreement(run, controls);
  return { log, tell };
}

// Moves a graceful hold on: records what's still moving and what's stuck, and once nothing in it can move, pauses the
// team and writes the report. Null when there's no graceful hold under way.
export function progressHold(
  run: string,
  all: Task[],
  membersAtWork: number,
  extra: () => string[] = () => []
): { hold: HoldState; settled: boolean } | null {
  const hold = readHold(run);
  if (!hold || hold.settledAt || hold.scope === "now") return null;
  const now = settling(hold, all, membersAtWork);
  const next: HoldState = { ...hold, left: now.left, stuck: now.stuck };
  if (now.settled) {
    next.settledAt = nowIso();
    next.report = holdReport(hold, all, now.stuck, extra());
    writeFileSync(pausedFile(run), next.settledAt);
  }
  writeJson(holdFile(run), next);
  return { hold: next, settled: now.settled };
}

// A line for the planner's ticks while a graceful hold is under way.
export function holdNote(run: string): string {
  const hold = readHold(run);
  if (!hold || hold.settledAt || hold.scope === "now") return "";
  return ` The operator is pausing the team after ${describeHold(hold)}: finish and merge that, and start nothing else${hold.left.length ? ` (left: ${hold.left.join("; ")})` : ""}.`;
}

// How long after a guess was made it gives way to a limit a reading then finds reached: two readings' time.
export const GUESS_MIN = 30;

const utc = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;

// For a pause asked to end at the usage limit's reset: keeps when that is in the hold, from `found` (lib/steer.ts
// resetFor: what the readings say now), and says whether it has passed. The time kept stays, since a limit that has
// reset isn't read again. But a guess gives way to an earlier time a subscription closed to the team says within
// GUESS_MIN of it (the limit was reached between two readings), and one no reading could say to the first that can.
// Null when no such pause is in force; `said` is a line for the team's log when what's kept changed.
export function keepReset(run: string, found: Omit<ResetAt, "found">, now = new Date()): { reset: ResetAt; due: boolean; said: string | null } | null {
  const hold = readHold(run);
  if (!hold || hold.until !== "reset") return null;
  const kept = hold.reset ?? null;
  const sooner =
    kept !== null &&
    kept.guess &&
    !found.guess &&
    found.at !== null &&
    (kept.at === null || found.at < kept.at) &&
    now.getTime() - Date.parse(kept.found) <= GUESS_MIN * 60_000;
  const reset: ResetAt = kept === null || (kept.at === null && found.at !== null) || sooner ? { ...found, found: now.toISOString() } : kept;
  let said: string | null = null;
  if (reset !== kept) {
    writeJson(holdFile(run), { ...hold, reset });
    said = !reset.at
      ? `the pause was asked to end when the team's usage limit resets, but ${reset.why}: it stays until a reading does, or the operator resumes the team`
      : reset.guess
        ? `the pause ends at ${utc(reset.at)}, when the limit nearest its end resets (${reset.why}): no subscription is closed to the team as the readings stand`
        : `the pause ends at ${utc(reset.at)}, when the team's usage limit resets (${reset.why})`;
  }
  return { reset, due: reset.at !== null && Date.parse(reset.at) <= now.getTime(), said };
}

// When a pause that ends at the usage limit's reset does, in words (`time` writes the moment); "" for one that doesn't.
export function resetWords(hold: Pick<HoldState, "until" | "reset"> | null, time: (iso: string) => string = utc): string {
  if (hold?.until !== "reset") return "";
  const reset = hold.reset;
  if (!reset) return "it starts again when its usage limit resets (the watchdog works out when at its next run)";
  if (!reset.at) return `it was asked to start again when its usage limit resets, but ${reset.why}`;
  return reset.guess
    ? `it starts again at ${time(reset.at)}, when the limit nearest its end resets (${reset.why} when that was worked out)`
    : `it starts again at ${time(reset.at)}, when its usage limit resets (${reset.why})`;
}

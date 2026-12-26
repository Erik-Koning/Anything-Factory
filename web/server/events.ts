// What happened that someone may want to hear about, worked out from what's stored (never stored itself): from a
// team's graph's history, a question or a check for the operator, a call the team made in their place and flagged, work that's
// blocked, a merge, a journey done, a request taken up or turned down, the team stopping or finishing; from its
// controls, the budget warning, pausing it or starting it again, and a Mac that didn't do what was asked of its part in
// the team; an ask to start a project that stopped; and a linked Mac that stopped looking after its teams, and came back. Pure: the notifier (notifier.ts) reads it, and the unit
// tests prove it. Each event has an id of its own, made from what it is and when, so it's emailed to a person once
// however often it's read.
import { capOf, type Control, type StartState } from "../../lib/tasks/controls.ts";
import { type DecisionRecord, flagged } from "../../lib/tasks/decisions.ts";
import { type MacDoes, macOverAt, macsOf, macStepWords } from "../../lib/tasks/mac.ts";
import { MERGE, OPERATOR, type FeatureRequest, type Task } from "../../lib/tasks/model.ts";
import { SILENT_MINUTES, START_EXPIRES_HOURS, STEP_WORDS } from "../../lib/tasks/start.ts";
import type { TeamState } from "../../lib/tasks/teams.ts";
import { yourChecks } from "../../lib/tasks/your-checks.ts";
import type { Ability } from "./access.ts";
import { busyTeams, type Down, problemsOf, type Reported, span } from "./machine-health.ts";

export const EVENT_KINDS = ["question", "approval", "decided", "blocked", "journey", "team", "merged", "request", "machine", "start", "budget"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

// Who may hear of each kind: what they'd need to see it in the app.
export const AUDIENCE: Record<EventKind, Ability> = {
  question: "proposals:decide",
  // Where an organisation asks for two people, and then only those who may give the second yes, and whoever asked
  // (access.ts givesSecond).
  approval: "team:overview",
  // A call the team made in the operator's place and flagged: for those who review it.
  decided: "proposals:decide",
  blocked: "team:board",
  journey: "team:overview",
  team: "team:overview",
  merged: "team:board",
  // And only the request's sender (its stakeholder's account).
  request: "requests:send",
  // Those who may link a Mac, a team's members and admins (access.ts mayLinkMachines); and of each Mac, only those who
  // see it on the Machines page: its own person, and admins. What was asked of one for a team, only whoever asked it.
  machine: "team:board",
  // And only the admin who asked for it.
  start: "projects:start",
  // Those who set the budget, beside what the team has spent.
  budget: "team:control",
};

export interface TeamEvent {
  id: string;
  kind: EventKind;
  // The team it's about; "" for a Mac's, which names `machine` instead.
  team: string;
  at: string;
  // One line for a subject or a digest, and a few for the body: the team's own words, clipped.
  title: string;
  detail: string;
  // The app's page for it (a path).
  path: string;
  // A request's sender, or the admin who asked for a project or something of a Mac, by stakeholder id: only they hear of it.
  to?: string | null;
  // The Mac it's about, by name, and its id (for whose it is).
  machine?: string;
  machineId?: string;
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
// A move's reason, from its history line ("question → approved: why").
const reasonOf = (what: string): string => /^\S+ → \S+: (.+)$/s.exec(what)?.[1] ?? "";

// What an email says of something raised to the operator: the decision and its options, what the team recommends,
// then why it's theirs (the task's ask, or the move's reason from before asks) and the task, for whoever reads on.
function raisedDetail(t: Task, moved: string): string {
  const reason = t.ask?.reason.trim() || moved;
  const recommendation = t.ask?.recommendation.trim();
  const options = (t.ask?.options ?? []).map((o, i) => `(${String.fromCharCode(97 + i)}) ${o}`).join("\n");
  return [
    t.ask?.headline ? `Decide: ${t.ask.headline}` : "",
    options,
    recommendation ? `The team recommends: ${recommendation}` : "",
    reason ? `Why it's yours: ${reason}` : "",
    t.body,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// What an email says of a call the team made for the operator: what it chose, what that follows from, and how it's
// undone, a paragraph each, as its record on the Decided for you page has them.
const decidedDetail = (d: DecisionRecord): string =>
  [`The team decided: ${clip(d.decision, 320)}`, `Because: ${clip(d.because, 240)}`, d.undo ? `To undo it: ${clip(d.undo, 140)}` : ""]
    .filter(Boolean)
    .join("\n\n");

// The events in `tasks`, `requests` and `decisions` from `since` (ISO) on, oldest first.
export function eventsOf(team: string, tasks: Task[], requests: FeatureRequest[], since: string, decisions: DecisionRecord[] = []): TeamEvent[] {
  const base = `/t/${team}`;
  const events: TeamEvent[] = [];
  // Decided in the operator's place, and flagged for them: once, when it's recorded.
  for (const d of decisions) {
    if (d.at < since || !flagged(d)) continue;
    events.push({
      id: `decided:${d.id}:${Date.parse(d.at)}`,
      kind: "decided",
      team,
      at: d.at,
      title: clip(d.question, 160),
      detail: decidedDetail(d),
      path: `${base}/decided#${d.id}`,
    });
  }
  for (const t of tasks) {
    // A check of the team's own that's the operator's to give (lib/tasks/your-checks.ts): the work waits for their word.
    for (const c of yourChecks(t))
      if (c.at >= since)
        events.push({
          id: `check:${t.id}:${c.check}:${Date.parse(c.at)}`,
          kind: "question",
          team,
          at: c.at,
          title: `#${t.id} ${c.title}`,
          detail: clip(
            `"${t.title}" waits for your check before it ${c.before === "merging" ? "merges" : "is approved"}.${c.brief ? ` ${c.brief}` : ""}`,
            700
          ),
          path: `${base}/inbox#check-${team}-${t.id}-${c.check}`,
        });
    for (const e of t.history) {
      if (e.at < since || (!e.to && !e.what.startsWith("raised to the operator:"))) continue;
      const stamp = Date.parse(e.at);
      if (t.kind === "journey") {
        if (e.to === "done")
          events.push({ id: `journey:${t.id}:${stamp}`, kind: "journey", team, at: e.at, title: `Journey done: ${t.title}`, detail: "", path: base });
        continue;
      }
      // The operator's own moves aren't news to them.
      // Raised to the operator: a question, a block with the team's reason and recommendation, or an ask added later.
      // The operator's own moves aren't news to them.
      const raised =
        e.to === "question" || (e.to === "blocked" && t.status === "blocked" && Boolean(t.ask)) || e.what.startsWith("raised to the operator:");
      if (raised && e.by !== OPERATOR)
        events.push({
          id: `question:${t.id}:${stamp}`,
          kind: "question",
          team,
          at: e.at,
          title: `#${t.id} ${t.ask?.headline ?? t.title}`,
          detail: clip(raisedDetail(t, reasonOf(e.what) || e.what.replace(/^raised to the operator: /, "")), 700),
          path: `${base}/inbox#task-${t.id}`,
        });
      else if (e.to === "blocked" && e.by !== OPERATOR)
        events.push({
          id: `blocked:${t.id}:${stamp}`,
          kind: "blocked",
          team,
          at: e.at,
          title: `#${t.id} ${t.title}`,
          detail: clip(reasonOf(e.what) || "No reason given.", 400),
          path: `${base}/tasks/${t.id}`,
        });
      else if (e.to === "done" && e.by === MERGE)
        events.push({
          id: `merged:${t.id}:${stamp}`,
          kind: "merged",
          team,
          at: e.at,
          title: `#${t.id} ${t.title}`,
          detail: "",
          path: `${base}/tasks/${t.id}`,
        });
    }
  }
  for (const r of requests) {
    for (const e of r.history) {
      if (e.at < since || (e.to !== "promoted" && e.to !== "rejected")) continue;
      const rejected = e.to === "rejected";
      events.push({
        id: `request:${r.id}:${Date.parse(e.at)}`,
        kind: "request",
        team,
        at: e.at,
        title: `Your request "${clip(r.title, 120)}" was ${rejected ? "turned down" : "taken up"}`,
        detail: rejected ? clip(reasonOf(e.what), 400) : "The planner made it into work for the team; its page follows it until it's built.",
        path: `${base}/requests/${r.id}`,
        to: r.from,
      });
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

// The team stopping or finishing, from its reported state and the one the notifier saw last (null the first time,
// when nothing is news yet).
export function stateEvent(team: string, title: string, state: TeamState | null, last: string | null): TeamEvent | null {
  if (!state || last === null || state.state === last) return null;
  const said = state.state === "paused" ? "paused" : state.state === "complete" ? "reached its finish line" : null;
  if (!said) return null;
  return {
    id: `team:${team}:${state.state}:${Date.parse(state.at)}`,
    kind: "team",
    team,
    at: state.at,
    title: `${title} ${said}`,
    detail:
      state.state === "paused"
        ? state.hold?.report
          ? clip(state.hold.report, 600)
          : state.hold?.until === "reset"
            ? "Nothing starts or merges until its usage limit resets, or it's resumed."
            : "Nothing starts or merges until it's resumed."
        : "",
    path: `/t/${team}`,
  };
}

// --- The budget ----------------------------------------------------------------------------------------------------

const sentence = (text: string): string => {
  const said = text.trim().replace(/\s+/g, " ");
  return said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? "" : "."}` : "";
};
const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

// What the budget did from `since` on, from the controls its lead's watchdog recorded (lib/budget.ts decides, the
// watchdog records): each warning of a limit nearly spent, each pause it made, and each time it started the team again;
// and each pause for spending that went nowhere (lib/loops.ts), which says where to look. Controls oldest first, as the
// store lists them.
export function budgetEvents(team: string, title: string, controls: Control[], since: string): TeamEvent[] {
  const path = `/t/${team}/settings#budget`;
  const events: TeamEvent[] = [];
  for (const [index, c] of controls.entries()) {
    if ((c.by !== "budget" && c.by !== "loops") || c.at < since) continue;
    const base = { id: `budget:${team}:${c.id}`, kind: "budget" as const, team, at: c.at, path };
    if (c.by === "loops") {
      if (c.kind === "pause")
        events.push({
          ...base,
          path: `/t/${team}/spend`,
          title: `Spending that went nowhere: ${title} is paused now`,
          detail: `${sentence(c.note)} Where it went is on its page; it stays paused until you resume it.`,
        });
      continue;
    }
    if (c.kind === "warning") {
      // What comes at the limit: a limit on one subscription moves the team to its next one; the team's own pause it.
      const trigger = c.trigger ?? "";
      const then = trigger.startsWith("budget-unmeasured")
        ? ""
        : trigger.includes("@")
          ? "At that limit the team moves to its next subscription, and roles with none left wait."
          : "At a limit the team pauses once the work under way is merged, and a tenth past it, at once.";
      events.push({
        ...base,
        title: `Budget: ${lowerFirst(c.note.trim().replace(/\.$/, ""))}`,
        detail: [then, "Its budget and what it has spent are on its settings page."].filter(Boolean).join(" "),
      });
    } else if (c.kind === "pause") {
      const hard = (c.trigger ?? "").endsWith(":hard");
      const limit = (c.trigger ?? "").split(":")[0] ?? "";
      const limits = controls.slice(0, index).findLast((b) => b.kind === "budget")?.limits ?? null;
      const cap = capOf(c.trigger);
      const again =
        (cap ? cap.auto : limits?.autoResume) && (limit === "daily" || limit === "weekly")
          ? `With auto-resume, it starts again ${limit === "weekly" ? "on Monday" : "tomorrow"}, or when you resume it.`
          : cap
            ? "It stays paused until that limit is raised, or its period is over, and someone resumes it."
            : "It stays paused until you resume it, or change its budget.";
      events.push({
        ...base,
        title: `Budget: ${title} ${hard ? "is paused now" : "pauses once the work under way is merged"}`,
        detail: [sentence(c.note), again].filter(Boolean).join(" "),
      });
    } else if (c.kind === "resume") events.push({ ...base, title: `Budget: ${title} starts again`, detail: sentence(c.note) });
  }
  return events;
}

// --- Starting a project ----------------------------------------------------------------------------------------------

// An ask to start a project that ended without a team, from `since` on: it stopped, the Mac refused it, no Mac picked it
// up within a day, or the Mac at it went quiet. For the admin who asked (`to`, their stakeholder id on the new team's
// name). Null for any other, one whose Mac they unlinked themselves among them.
export function startEvent(team: string, start: StartState, since: string): TeamEvent | null {
  const { ask, step } = start;
  const quiet = start.lost === "silent";
  // Stopped by the one who asked for it, or at the Mac's own terminal: no news to them.
  if (start.calledOff === start.control.by || start.calledOff === "operator") return null;
  if (step !== "failed" && step !== "refused" && step !== "expired" && !quiet) return null;
  const after = (from: string, minutes: number): string => new Date(Date.parse(from) + minutes * 60_000).toISOString();
  const at = step === "expired" ? after(start.asked, START_EXPIRES_HOURS * 60) : quiet ? after(start.at, SILENT_MINUTES) : start.at;
  if (at < since) return null;
  const by = start.control.by;
  const mac = ask.machineName;
  const fix = [start.fix ? sentence(start.fix) : "", start.command ? `On ${mac}: ${start.command}` : ""].filter(Boolean).join(" ");
  return {
    id: `start:${team}:${start.control.id}:${quiet ? "quiet" : step}`,
    kind: "start",
    team,
    at,
    title:
      step === "expired"
        ? `${ask.title} wasn't started: ${mac} didn't pick it up`
        : quiet
          ? `${mac} went quiet while starting ${ask.title}`
          : step === "refused"
            ? `${mac} refused to start ${ask.title}`
            : start.calledOff
              ? `Another admin stopped the start of ${ask.title}`
              : `Couldn't start ${ask.title}`,
    detail:
      step === "expired"
        ? `${mac} didn't pick it up within a day, so it was dropped. Check that it's on and still starts projects: on it, a6g projects.`
        : quiet
          ? `Its last word, ${SILENT_MINUTES} minutes before this, was "${STEP_WORDS[step]}", and no step takes that long. Check that it's on and awake: if it's still at it, it goes on by itself. Otherwise, on it: a6g projects start ${team}. Or ask again from its card on the Teams page.`
          : [
              `${start.calledOff ? "" : `Error from ${mac}: `}${sentence(start.problem ?? "It stopped, and didn't say why.")}`,
              start.said ? `Details from ${mac}: ${clip(start.said, 400)}` : "",
              fix,
              "Ask again from its card on the Teams page: the form opens as you left it.",
            ]
              .filter(Boolean)
              .join("\n\n"),
    path: `/#start-${team}`,
    to: by.startsWith("web:") ? by.slice("web:".length) : null,
  };
}

// --- A Mac's part in a team --------------------------------------------------------------------------------------------

const DIDNT: Record<MacDoes, string> = { join: "didn't join", leave: "didn't leave", lead: "didn't take the lead of" };
const WHILE: Record<MacDoes, string> = { join: "joining", leave: "leaving", lead: "taking the lead of" };
const REFUSED: Record<MacDoes, string> = { join: "join", leave: "leave", lead: "lead" };
// The asks of one Mac to build for the team, leave it or lead it (lib/tasks/mac.ts) that ended without being done, from
// `since` on: for whoever asked, as a start's is. Controls oldest first, as the store lists them.
export function macEvents(team: string, title: string, controls: readonly Control[], since: string, now = Date.now()): TeamEvent[] {
  return macsOf(controls, now).flatMap((state): TeamEvent[] => {
    const at = macOverAt(state);
    if (at === null || at < since) return [];
    const { control, step, ask } = state;
    const { name, do: what } = ask;
    // Its own list there says what it was asked, and how far it got.
    const there = "Check that it's on. To see what it has to do, and how far it got, on it: a6g projects.";
    return [
      {
        id: `mac:${team}:${control.id}:${state.lost ? "quiet" : step}`,
        kind: "machine",
        team,
        at,
        title: state.lost
          ? `${name} went quiet while ${WHILE[what]} ${title}`
          : step === "refused"
            ? `${name} refused to ${REFUSED[what]} ${title}`
            : `${name} ${DIDNT[what]} ${title}`,
        detail:
          step === "expired"
            ? `It didn't pick that up within a day, so it was dropped. ${there}`
            : state.lost
              ? `Its last word was "${macStepWords(state)}", and no step takes that long. ${there}`
              : [
                  `Error from ${name}: ${sentence(state.problem ?? "It stopped, and didn't say why.")}`,
                  state.said ? `Details from ${name}: ${clip(state.said, 400)}` : "",
                  // A fix that ends in a colon goes on to its command, or to the list there when that one isn't the factory's.
                  state.fix ? `${state.fix.trim()} ${state.command ?? (state.fix.trim().endsWith(":") ? "a6g projects" : "")}`.trim() : "",
                ]
                  .filter(Boolean)
                  .join("\n\n"),
        path: `/t/${team}#macs`,
        to: control.by.startsWith("web:") ? control.by.slice("web:".length) : null,
      },
    ];
  });
}

// --- A Mac's health --------------------------------------------------------------------------------------------------

// What the notifier remembers of each linked Mac: since when it has been down (machine-health.ts downOf), and why,
// and whether that was said. Null the first time it sees the Mac, when nothing is news yet.
export interface MachineMark {
  since: string | null;
  why: Down["why"] | null;
  told: boolean;
}
export interface Mac extends Reported {
  id: string;
  name: string;
}

const when = (iso: string): string => `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// The news about a Mac, from where it stands now (`down`) and the mark the notifier kept: once per silence, when it has
// been down QUIET_MIN minutes, and once when it's back after that was said. With the mark to keep from now on.
export function machineNews(mac: Mac, down: Down | null, before: MachineMark | null, now = Date.now()): { event: TeamEvent | null; after: MachineMark } {
  const kept: MachineMark = { since: down?.since ?? null, why: down?.why ?? null, told: false };
  if (!before) return { event: null, after: kept };
  const base = { kind: "machine" as const, team: "", machine: mac.name, machineId: mac.id, path: `/machines#${mac.id}` };
  if (down) {
    if (down.since === before.since) return { event: null, after: before };
    const teams = busyTeams(mac).map((t) => t.title || t.name);
    const names = teams.length <= 1 ? (teams[0] ?? "") : `${teams.slice(0, -1).join(", ")} and ${teams.at(-1)}`;
    const lastSaid = problemsOf(mac, true)
      .filter((p) => p.key !== "t3-down")
      .map((p) => `- ${p.text}`);
    const detail =
      down.why === "quiet"
        ? [
            `${mac.name} hasn't reported since ${when(down.since)}, ${span(now - Date.parse(down.since))} ago, and it runs ${names}: nothing looks after ${teams.length === 1 ? "it" : "them"} until it's back.`,
            "It's asleep, off or offline, or its watchdog stopped. Once it's on, a6g doctor on it says which.",
            lastSaid.length ? ["At its last report:", ...lastSaid].join("\n") : "",
          ]
        : [
            `T3 Code hasn't answered the watchdog on ${mac.name} since ${when(down.since)}, so ${names} ${teams.length === 1 ? "doesn't" : "don't"} run.`,
            "The watchdog restarts it every quarter of an hour. If it won't start, run t3 service restart on it.",
          ];
    return {
      event: {
        ...base,
        id: `machine:${mac.id}:down:${Date.parse(down.since)}`,
        at: new Date(Math.max(now, Date.parse(down.since))).toISOString(),
        title: down.why === "quiet" ? `${mac.name} went quiet` : `${mac.name} can't run its teams: T3 Code isn't answering`,
        detail: detail.filter(Boolean).join("\n\n"),
      },
      after: { since: down.since, why: down.why, told: true },
    };
  }
  // Back once it has reported since: a report is what says so.
  if (!before.since || !mac.at || mac.at <= before.since) return { event: null, after: before.since ? before : kept };
  if (!before.told) return { event: null, after: kept };
  return {
    event: {
      ...base,
      id: `machine:${mac.id}:back:${Date.parse(before.since)}`,
      at: mac.at,
      title: `${mac.name} is back`,
      detail:
        before.why === "t3"
          ? `T3 Code answers again on ${mac.name}, after ${span(Date.parse(mac.at) - Date.parse(before.since))}: its teams run.`
          : `${mac.name} reported again at ${when(mac.at)}, after ${span(Date.parse(mac.at) - Date.parse(before.since))} quiet: its teams are looked after.`,
    },
    after: kept,
  };
}

// An ask that takes a second person's yes (approvals.ts), as the notifier reads it.
export interface TwoPeopleAsk {
  id: string;
  team: string;
  says: string;
  by: string;
  at: Date;
  expiresAt: Date;
  state: "waiting" | "given" | "refused" | "withdrawn";
  settledAt: Date | null;
}
// What's news of it since `since`: that it waits, for those who may answer; that it was refused, or that nobody answered
// in time, for whoever asked, since nothing else would tell them it wasn't done.
export function approvalEvent(ask: TwoPeopleAsk, asker: string, since: string, now = Date.now()): { event: TeamEvent; to: "holders" | "asker" } | null {
  const says = clip(ask.says, 160);
  const of = (what: string, at: Date, title: string, detail: string): TeamEvent | null =>
    at.toISOString() < since
      ? null
      : { id: `approval:${ask.id}:${what}`, kind: "approval", team: ask.team, at: at.toISOString(), title, detail, path: "/approvals" };
  const sent = (event: TeamEvent | null, to: "holders" | "asker") => (event ? { event, to } : null);
  if (ask.state === "refused")
    return sent(
      of(
        "refused",
        ask.settledAt ?? ask.at,
        `Refused: ${says}`,
        "You asked for this, and it took a second person's yes. They refused it, so it wasn't done."
      ),
      "asker"
    );
  if (ask.state !== "waiting") return null;
  if (ask.expiresAt.getTime() <= now)
    return sent(
      of(
        "lapsed",
        ask.expiresAt,
        `Ran out: ${says}`,
        "You asked for this, and nobody else agreed in time, so it wasn't done. Ask for it again if it's still wanted."
      ),
      "asker"
    );
  return sent(
    of(
      "waiting",
      ask.at,
      `Your yes is needed: ${says}`,
      `${asker} asked for this, and it takes a second person. It waits until ${when(ask.expiresAt.toISOString())}; after that it isn't done. The page shows all it would do.`
    ),
    "holders"
  );
}

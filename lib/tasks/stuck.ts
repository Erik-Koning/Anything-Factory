// Why a team's ready work starts nobody, as its lead says it in the team's state (lib/stuck.ts works it out), and what the
// operator can do about it. The state is in the task database, which every machine of the team writes, and what to do is
// read as commands to run. So the state says only which kind of thing holds the work, with a name or a number where the
// advice needs one, and the words are made here, for a terminal and the web app alike. Pure, for both.
import { plain } from "../untrusted.ts";
import { START_SUBSCRIPTION, START_TEAM } from "./start.ts";

// What holds a start, the worst first: what may last for hours, or never pass by itself, before what passes with the work
// that's under way.
export const STUCK_BY = [
  "outage",
  "subscription",
  "budget",
  "limit",
  "tries",
  "failed",
  "dispatcher",
  "drain",
  "restart",
  "load",
  "planner",
  "places",
] as const;
export type StuckBy = (typeof STUCK_BY)[number];
export interface Stuck {
  // In the machine's own words: to be read, and never run.
  why: string;
  since: string;
  by: StuckBy;
  // The first task it holds, by its number; null for a start that's about none.
  task?: string | null;
  // For a login that has ended: the subscription to sign in to again, or null for the machine's own login.
  signIn?: string | null;
}

export const signInAdvice = (subscription: string | null): string =>
  `Sign it in again: ${subscription === null ? "claude auth login" : `a6g subscriptions signin ${subscription}`}.`;

// What the operator can do about it, or null: it passes by itself, or the state names something that isn't what it should be.
export function stuckAdvice({ by, task, signIn }: Pick<Stuck, "by" | "task" | "signIn">, team: string): string | null {
  if (!START_TEAM.test(team)) return null;
  switch (by) {
    case "outage":
      return signIn === null || (typeof signIn === "string" && START_SUBSCRIPTION.test(signIn)) ? signInAdvice(signIn) : null;
    case "subscription":
      return `a6g subscriptions shows how much of each is used, and a6g subscriptions use ${team} <name>,<name> lets the team run on another when one closes.`;
    case "budget":
      return `Raise it with a6g budget ${team}, or on the team's Settings page.`;
    // The team's own limit on the Mac that leads it.
    case "limit":
      return `Raise that Mac's own limit from the team's Overview, or with a6g budget ${team} --machine <name>.`;
    case "tries":
      if (task === null) return "The planner has been told, and decides what becomes of it.";
      return typeof task === "string" && /^\d{1,9}$/.test(task)
        ? `See what came of it with a6g task show ${task}, then leave a note that helps the next one: a6g task note ${task} "…".`
        : null;
    case "failed":
      return "a6g doctor says what's wrong on this team's Mac.";
    case "dispatcher":
      return `a6g dispatch ${team} shows where it stands.`;
    case "drain":
      return "a6g drain off, from the team's checkout, lets members start again.";
    case "planner":
      return `Read its thread in T3 Code to see why, or give it a fresh one: a6g rotate ${team}.`;
    default:
      return null;
  }
}

// The state's own, as a page shows it: why as one plain line of no great length, and the advice made here. Null when it
// says nothing that can be read.
export interface StuckView {
  why: string;
  since: string;
  advice: string | null;
  // Nothing's amiss: all its members are at work.
  ordinary: boolean;
}
const WHY_MAX = 400;
export function stuckView(stuck: Stuck | null | undefined, team: string): StuckView | null {
  if (typeof stuck?.why !== "string" || typeof stuck.since !== "string" || Number.isNaN(Date.parse(stuck.since))) return null;
  const why = plain(stuck.why).replace(/\s+/g, " ").trim();
  if (!why) return null;
  return {
    why: why.length > WHY_MAX ? `${why.slice(0, WHY_MAX - 1)}…` : why,
    since: stuck.since,
    advice: stuckAdvice(stuck, team),
    ordinary: stuck.by === "places",
  };
}

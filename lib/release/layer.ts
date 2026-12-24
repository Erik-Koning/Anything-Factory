// What a team's release.json (and its list of flags) adds to its map of hand-offs (lib/handoffs.ts): the previews its rules unlock, what's read
// and rehearsed on a schedule, and what goes wrong in the live app. Generated from the file at every read, over the
// team's pack and under its own handoffs.json, which may change or take away any of it. A team without a release.json
// gets nothing from here, and its map is what it was.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Team } from "../config.ts";
import { FLAGS_FILE } from "../flags.ts";
import { allows } from "../policies.ts";
import { loadRelease, type ReleaseRules } from "./config.ts";
import { previewsUp } from "./previews.ts";

// A file that doesn't hold up brings nothing, and stops nothing else: a6g check and the dispatcher say what's wrong
// with it (releaseProblem).
export function releaseOf(home: string): ReleaseRules | null {
  try {
    return loadRelease(home);
  } catch {
    return null;
  }
}
export function releaseProblem(home: string): string | null {
  try {
    loadRelease(home);
    return null;
  } catch (error) {
    return ((error as { problems?: string[] }).problems ?? [(error as Error).message]).join("; ");
  }
}
// The rules a team's previews are made by, or null while it has none. With its members in containers it has none: making
// one runs a branch's code on this machine, with the network open, where it can read what the operator's other programs
// were started with (config.ts says so where both are on).
export const previewRules = (home: string, team: Pick<Team, "policies" | "sandbox">, rules = releaseOf(home)): ReleaseRules["preview"] =>
  allows(team, "previews") && !team.sandbox ? (rules?.preview ?? null) : null;

export function releaseLayer(home: string, team: Pick<Team, "policies" | "sandbox">): Record<string, unknown> | null {
  const rules = releaseOf(home);
  const previews = previewRules(home, team, rules);
  const handoffs: Record<string, unknown> = {};
  if (previews)
    handoffs["preview"] = {
      title: "Put a branch up to be looked at",
      from: "review",
      to: "review",
      on: "preview.wanted",
      do: ["make preview"],
      by: "code",
    };
  // One that's up is taken down whatever the rules say now.
  if (previews || previewsUp(home).length)
    handoffs["preview-over"] = { title: "Take a preview down", from: "done", to: "done", on: "preview.over", do: ["remove preview"], by: "code" };
  if (rules?.production || rules?.collect)
    handoffs["fault"] = {
      title: "Look into what went wrong live",
      from: "triage",
      to: "triage",
      on: "fault.new",
      do: ["start responder"],
      by: "code",
    };
  const schedules: Record<string, unknown> = {};
  const every = (id: string, title: string, turn: string | null | undefined, job: string): void => {
    if (turn) schedules[id] = { title, every: turn, do: [job], by: "code" };
  };
  every("collect", "Read what came back from the live app", rules?.collect?.every, "collect");
  every("rehearse-restore", "Restore a backup, for practice", rules?.rehearse.restore, "rehearse restore");
  every("rehearse-rollback", "Take a preview back a version, for practice", previews && rules?.rehearse.rollback, "rehearse rollback");
  // Once the operator has started the list (lib/flags.ts).
  every("flags", "File the flags that are past their day", existsSync(join(home, FLAGS_FILE)) ? "day" : null, "file flags");
  return Object.keys(handoffs).length || Object.keys(schedules).length ? { handoffs, schedules } : null;
}

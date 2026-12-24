// An audit trail's entry as a person reads it: what was done, by whom and to what. The trail holds ids and short names of
// the factory's own; whose an account is comes from the accounts, and one that's been erased is said as that.
import type { TrailEntry } from "../../lib/tasks/trail.ts";
import { ACTION_LABEL, isAuditAction } from "./audit.ts";

const DONE: Record<string, string> = {
  "task.added": "Task added",
  "task.moved": "Task moved",
  "task.changed": "Task changed",
  "request.added": "Request added",
  "request.moved": "Request moved",
  "request.changed": "Request changed",
  "decision.recorded": "Decision recorded",
  "decision.changed": "Decision changed",
  "cycle.closed": "Cycle closed",
  "cycle.changed": "Cycle changed",
  "member.started": "Member started",
  "verdict.review": "Review",
  "verdict.security": "Security review",
  "verdict.ux": "Page audit",
  "verdict.sweep": "Sweep of the app",
  "verdict.check": "The team's own check",
  "commit.allowed": "Commit allowed to check less",
  "merge.queued": "Merge queued",
  "merge.asked": "Merge asked for, and waited on",
  "release.promoted": "Release put live",
  "release.taken-back": "Release asked to be taken back",
  "release.watching": "Release deployed, and watched",
  "release.live": "Release live, and well",
  "release.rolling-back": "Release being taken back",
  "release.rolled-back": "Release taken back",
  "release.failed": "Release failed",
  "rules.kept": "Rules noted as they stand",
  "rules.changed": "Rules changed",
  "organisation.kept": "Organisation set up",
  "organisation.changed": "Organisation changed",
  "lead.taken": "Lead taken over",
  "lead.let-go": "Lead no longer handed over",
  "backup.restored": "Team restored from a backup",
  "factory.upgraded": "Factory upgraded",
  "factory.went-back": "Factory taken back to the release before",
  "factory.current": "Its Mac's own release changed",
  "trail.let-go": "Older entries let go",
  "trail.missed": "Entries that couldn't be written",
  "trail.accepted": "Trail taken as it stands",
};
const CONTROLS: Record<string, string> = {
  pause: "Pause asked for",
  resume: "Resumed",
  budget: "Budget set",
  agreement: "Working agreement changed",
  subscriptions: "Subscriptions chosen",
  review: "Decision reviewed",
  action: "Asked of its Mac",
  acted: "Its Mac's answer",
  secret: "Secret sealed for its Mac",
  warning: "Budget warning",
  start: "Start asked for",
  starting: "Start under way",
  retire: "Taken off the site",
  restore: "Put back on the site",
};
export function doneWords(does: string): string {
  if (Object.hasOwn(DONE, does)) return DONE[does] as string;
  if (isAuditAction(does)) return ACTION_LABEL[does];
  const [group, kind = ""] = does.split(".");
  if (group === "control" && Object.hasOwn(CONTROLS, kind)) return CONTROLS[kind] as string;
  if (group === "merge") return kind === "merged" ? "Merged" : `Merge: ${kind}`;
  return does;
}

const CODE: Record<string, string> = {
  watchdog: "The watchdog",
  "merge-queue": "The merge queue",
  dispatcher: "The dispatcher",
  release: "The release's job",
  budget: "The budget",
  takeover: "The takeover",
  upgrade: "The upgrade",
  site: "This site",
};
export function whoWords(who: string, emails: ReadonlyMap<string, string>): string {
  const [kind, ...rest] = who.split(":");
  const id = rest.join(":");
  if (kind === "person") return emails.get(id) ?? (id === "stakeholder" ? "A stakeholder" : id === "unknown" ? "Someone unknown" : "Someone since erased");
  if (kind === "role") return `The ${id}`;
  if (kind === "code") return Object.hasOwn(CODE, id) ? (CODE[id] as string) : id;
  if (kind === "machine") return `The Mac ${id}`;
  if (kind === "organisation") return "the organisation";
  return "The operator";
}
const PERSON = /person:[\w-]+/g;
// What an entry says of the change, with whoever it names as the page names them.
export const detailWords = (detail: string, emails: ReadonlyMap<string, string>): string => detail.replace(PERSON, (who) => whoWords(who, emails));
// The accounts an entry names, for looking their addresses up.
export const peopleIn = (entries: readonly TrailEntry[]): string[] => [
  ...new Set(entries.flatMap((e) => [e.who, e.for, e.target, e.detail].flatMap((said) => said?.match(PERSON) ?? [])).map((who) => who.slice(7))),
];
